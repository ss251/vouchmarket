import { createTransport, http, HttpRequestError, RpcRequestError, TimeoutError, type EIP1193RequestFn, type Transport } from "viem";

/** Is this a failure another endpoint, or the same one a little later, might not repeat: throttling, an outage, a timeout? */
export function isTransient(error: unknown): boolean {
  if (error instanceof HttpRequestError) return error.status === undefined || error.status === 408 || error.status === 429 || error.status >= 500;
  if (error instanceof TimeoutError) return true;
  if (error instanceof RpcRequestError) return error.code === 429 || error.code === -32005 || error.code === -32603 || /rate|limit exceeded|too many|capacity|unavailable|timeout/i.test(error.details ?? "");
  const e = error as { name?: string; status?: number } | null;
  return e?.name === "HttpRequestError" || e?.status === 429;
}

/** At most `perSecond` takes in any rolling second. */
export class RollingLimit {
  private readonly times: number[] = [];
  constructor(
    readonly perSecond: number,
    private readonly now: () => number = () => performance.now(),
  ) {}
  /** Takes a slot if one is free now. */
  take(): boolean {
    const t = this.now();
    while (this.times.length > 0 && t - this.times[0]! >= 1000) this.times.shift();
    if (this.times.length >= this.perSecond) return false;
    this.times.push(t);
    return true;
  }
  /** Milliseconds until a slot frees. */
  wait(): number {
    return this.times.length < this.perSecond ? 0 : Math.max(1, 1000 - (this.now() - this.times[0]!));
  }
}

export interface Endpoint {
  transport: Transport;
  limit: RollingLimit;
}

/**
 * Sends each request to the first endpoint, in order, that has a free slot under its rate limit and has not
 * failed it yet: Alchemy takes everything up to its cap, and only the overflow (a backfill) or a request
 * Alchemy throttled, failed or timed out spills to the public nodes. When every endpoint is at its cap the
 * request waits for the first free slot; when every endpoint failed it transiently, the whole list is tried
 * again after `delayMs`, doubling each time, at most `retries` times, so a 429 is never retried hot. Anything
 * else (a revert, a block range the endpoint refuses) goes straight back to Ponder, which handles it.
 */
export function spillover(endpoints: Endpoint[], o: { retries: number; delayMs: number; sleep?: (ms: number) => Promise<void> }): Transport {
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  return ({ chain, timeout }) => {
    const live = endpoints.map((e) => ({ limit: e.limit, request: e.transport({ chain, retryCount: 0, timeout }).request }));
    return createTransport({
      key: "spillover",
      name: "Spillover",
      type: "spillover",
      retryCount: 0,
      request: (async (args: Parameters<EIP1193RequestFn>[0]) => {
        let last: unknown;
        for (let attempt = 0; attempt <= o.retries; attempt++) {
          const failed = new Set<number>();
          while (failed.size < live.length) {
            const i = live.findIndex((e, n) => !failed.has(n) && e.limit.take());
            if (i < 0) {
              await sleep(Math.min(...live.filter((_, n) => !failed.has(n)).map((e) => e.limit.wait())));
              continue;
            }
            try {
              return await live[i]!.request(args);
            } catch (error) {
              if (!isTransient(error)) throw error;
              last = error;
              failed.add(i);
            }
          }
          if (attempt < o.retries) await sleep(o.delayMs * 2 ** attempt);
        }
        throw last;
      }) as EIP1193RequestFn,
    });
  };
}

/** An HTTP endpoint behind its own rate limit. */
export const endpoint = (url: string, perSecond: number): Endpoint => ({ transport: http(url, { retryCount: 0, timeout: 30_000 }), limit: new RollingLimit(perSecond) });
