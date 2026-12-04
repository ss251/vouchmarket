import { createPublicClient, custom, RpcRequestError } from "viem";
import { robinhoodChain } from "../src/chain.ts";
import type { FetchLike } from "../src/hyperliquid.ts";

export type RpcCall = { method: string; params?: unknown; result?: unknown; error?: { code: number; message: string; data?: unknown } };
export type HyperliquidCall = { request: { type: string; coin: string }; status: number; body: unknown };
export type Capture = { capturedAt: string; longWindowSeconds: number; rpc: RpcCall[]; hyperliquid: HyperliquidCall[] };

const key = (method: string, params: unknown) => method + JSON.stringify(params ?? []);

export function replayClient(capture: Capture) {
  const byKey = new Map<string, RpcCall>();
  for (const call of capture.rpc) if (!byKey.has(key(call.method, call.params))) byKey.set(key(call.method, call.params), call);
  return createPublicClient({
    chain: robinhoodChain,
    transport: custom({
      async request({ method, params }) {
        const call = byKey.get(key(method, params));
        if (!call) throw new Error(`no recorded response for ${method} ${JSON.stringify(params)}`);
        if (call.error) throw new RpcRequestError({ body: { method, params }, error: call.error, url: "replay" });
        return call.result as never;
      },
    }),
  });
}

export function replayFetch(capture: Capture, override?: (coin: string) => unknown): FetchLike {
  return async (_url, init) => {
    const { coin } = JSON.parse(init.body) as { coin: string };
    const call = capture.hyperliquid.find((c) => c.request.coin === coin);
    if (!call) throw new Error(`no recorded Hyperliquid response for ${coin}`);
    const body = override ? override(coin) : call.body;
    return { ok: call.status === 200, status: call.status, json: async () => body };
  };
}
