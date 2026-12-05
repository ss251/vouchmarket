import { createTransport, http, HttpRequestError, RpcRequestError, TimeoutError, type EIP1193RequestFn, type Transport } from "viem";

/** JSON-RPC error codes for throttling (429, -32005 "limit exceeded") and a node's internal failure (-32603). */
const TRANSIENT_CODES = new Set([429, -32005, -32603]);

/**
 * Is this a failure another endpoint, or the same one a little later, might not repeat: throttling, an outage, a
 * timeout? viem wraps a provider's error (a JSON-RPC -32005 becomes LimitExceededRpcError over RpcRequestError),
 * so every error in the cause chain is checked.
 */
export function isTransient(error: unknown): boolean {
  for (let e = error as { cause?: unknown } | null | undefined, depth = 0; e && depth < 8; e = e.cause as typeof e, depth++) {
    if (e instanceof HttpRequestError) return e.status === undefined || e.status === 408 || e.status === 429 || e.status >= 500;
    if (e instanceof TimeoutError) return true;
    const { code, status, name, details } = e as { code?: unknown; status?: unknown; name?: unknown; details?: unknown };
    if (typeof code === "number" && TRANSIENT_CODES.has(code)) return true;
    if (status === 429 || name === "HttpRequestError") return true;
    if (e instanceof RpcRequestError && /rate|limit exceeded|too many|capacity|unavailable|timeout/i.test(String(details ?? ""))) return true;
  }
  return false;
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
  /** The endpoint's URL, hidden from every error the transport throws: a provider key can sit in its path. */
  url?: string;
}

/** An endpoint URL as errors may show it: its origin, with the path and query that can carry a key hidden. */
export const shownUrl = (url: string): string => {
  try {
    const u = new URL(url);
    return u.pathname === "/" && !u.search ? u.origin : `${u.origin}/[hidden]`;
  } catch {
    return "[hidden]";
  }
};

/**
 * Replaces each URL in an error and its causes with `shownUrl`, in place, so the error keeps its class, code and
 * revert data. viem writes the request URL into an error's message ("URL: ..."), and Ponder logs that message.
 */
export function hideUrls<T>(error: T, urls: readonly string[]): T {
  if (urls.length === 0) return error;
  const hide = (text: string) => urls.reduce((t, u) => t.split(u).join(shownUrl(u)), text);
  /** A field a frozen object (viem's errors can be) refuses to take keeps its text: the error still reads, and nothing throws mid-request. */
  const put = (o: Record<string, unknown>, key: string, value: unknown) => {
    try {
      o[key] = value;
    } catch {
      /* readonly */
    }
  };
  for (let e = error as Record<string, unknown> | null | undefined, depth = 0; e && typeof e === "object" && depth < 8; e = e["cause"] as typeof e, depth++) {
    for (const key of ["message", "shortMessage", "details", "url", "stack"]) if (typeof e[key] === "string") put(e, key, hide(e[key] as string));
    if (Array.isArray(e["metaMessages"])) put(e, "metaMessages", (e["metaMessages"] as unknown[]).map((m) => (typeof m === "string" ? hide(m) : m)));
  }
  return error;
}

/**
 * Sends each request to the first endpoint, in order, that has a free slot under its rate limit and has not
 * failed it yet: Alchemy takes everything up to its cap, and only the overflow (a backfill) or a request
 * Alchemy throttled, failed or timed out spills to the public nodes. When every endpoint is at its cap the
 * request waits for the first free slot; when every endpoint failed it transiently, the whole list is tried
 * again after `delayMs`, doubling each time, at most `retries` times, so a 429 is never retried hot. An
 * eth_getLogs an endpoint refuses (a span over its cap) moves on to the next endpoint, and goes back to Ponder,
 * which splits the span, only when no endpoint accepted it. Any other error (a revert) goes straight back.
 */
export function spillover(endpoints: Endpoint[], o: { retries: number; delayMs: number; sleep?: (ms: number) => Promise<void> }): Transport {
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const urls = endpoints.flatMap((e) => (e.url ? [e.url] : []));
  return ({ chain, timeout }) => {
    const live = endpoints.map((e) => ({ limit: e.limit, request: e.transport({ chain, retryCount: 0, timeout }).request }));
    return createTransport({
      key: "spillover",
      name: "Spillover",
      type: "spillover",
      retryCount: 0,
      request: (async (args: Parameters<EIP1193RequestFn>[0]) => {
        let last: unknown;
        let refused: unknown;
        const refusedBy = new Set<number>();
        for (let attempt = 0; attempt <= o.retries && refusedBy.size < live.length; attempt++) {
          const failed = new Set<number>(refusedBy);
          while (failed.size < live.length) {
            const i = live.findIndex((e, n) => !failed.has(n) && e.limit.take());
            if (i < 0) {
              await sleep(Math.min(...live.filter((_, n) => !failed.has(n)).map((e) => e.limit.wait())));
              continue;
            }
            try {
              return await live[i]!.request(args);
            } catch (error) {
              hideUrls(error, urls);
              if (isTransient(error)) last = error;
              else if (args.method === "eth_getLogs") (refused = error), refusedBy.add(i);
              else throw error;
              failed.add(i);
            }
          }
          if (attempt < o.retries && refusedBy.size < live.length) await sleep(o.delayMs * 2 ** attempt);
        }
        throw refused ?? last;
      }) as EIP1193RequestFn,
    });
  };
}

/** An HTTP endpoint behind its own rate limit. */
export const endpoint = (url: string, perSecond: number): Endpoint => ({ transport: http(url, { retryCount: 0, timeout: 30_000 }), limit: new RollingLimit(perSecond), url });
