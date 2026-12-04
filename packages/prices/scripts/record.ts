// Records live responses from Robinhood Chain and Hyperliquid into test/fixtures/capture.json, which the tests replay.
// Read only. Re-run it to refresh the fixtures; the tests assert against numbers derived from the recorded raw inputs.
//
//   bun packages/prices/scripts/record.ts

import { join } from "node:path";
import { createPublicClient, custom } from "viem";
import { client, robinhoodChain } from "../src/chain.ts";
import { poolsConfig } from "../src/config.ts";
import { readAll } from "../src/index.ts";
import type { FetchLike } from "../src/hyperliquid.ts";
import type { RpcCall, HyperliquidCall, Capture } from "../test/replay.ts";

const live = client();
const rpc: RpcCall[] = [];
const hyperliquid: HyperliquidCall[] = [];

const recording = createPublicClient({
  chain: robinhoodChain,
  transport: custom({
    async request(args) {
      const { method, params } = args as { method: string; params?: unknown };
      try {
        const result = await live.request(args as never);
        rpc.push({ method, params, result });
        return result;
      } catch (err) {
        const e = err as { code?: number; message?: string; data?: unknown; details?: string };
        rpc.push({ method, params, error: { code: e.code ?? -32000, message: e.details ?? e.message ?? "error", data: e.data } });
        throw err;
      }
    },
  }),
});

const recordingFetch: FetchLike = async (url, init) => {
  const res = await fetch(url, init);
  const body = await res.json();
  hyperliquid.push({ request: JSON.parse(init.body), status: res.status, body });
  return { ok: res.ok, status: res.status, json: async () => body };
};

const now = new Date();
const reports = await readAll({ client: recording, fetch: recordingFetch, now });

// A window longer than the pool's recorded history makes its oracle revert, which is the path where the reader falls back to spot.
const nvda = { ...poolsConfig, pools: poolsConfig.pools.filter((p) => p.testSymbol === "tNVDA") };
const longWindow = 31 * 24 * 3600;
const fallbackReports = await readAll({ client: recording, fetch: recordingFetch, now, pools: nvda, settings: { twapWindowSeconds: longWindow } });

const capture: Capture = { capturedAt: now.toISOString(), longWindowSeconds: longWindow, rpc, hyperliquid };
await Bun.write(join(import.meta.dir, "..", "test", "fixtures", "capture.json"), JSON.stringify(capture, null, 1) + "\n");
console.log(JSON.stringify({ capturedAt: capture.capturedAt, calls: rpc.length, hyperliquid: hyperliquid.length, reports: reports.map((r) => [r.symbol, r.priceUsd, r.sources.robinhood?.kind]), fallback: fallbackReports.map((r) => [r.symbol, r.priceUsd, r.sources.robinhood?.kind, r.flags]) }, null, 1));
