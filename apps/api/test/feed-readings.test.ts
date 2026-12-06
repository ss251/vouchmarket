import { afterEach, describe, expect, test } from "bun:test";
import { vouchPriceFeedAbi } from "@agentic-markets/abis";
import { concatHex, encodeFunctionData, getAddress, stringToHex, type Address, type Hex } from "viem";
import type { Chain, ChainLog } from "../src/chain.ts";
import { parseDeployments } from "../src/deployments.ts";
import { RingEventBus } from "../src/events.ts";
import { Indexer } from "../src/indexer.ts";
import { MemoryMarketStore } from "../src/store.ts";
import { ManualClock, startTestServer, type TestServer } from "./harness.ts";

const MARKET = getAddress("0x00000000000000000000000000000000000000e5");
const FEED = getAddress("0x00000000000000000000000000000000000000e7");
const USDC = getAddress("0x00000000000000000000000000000000000000f6");
const NVDA = getAddress("0x00000000000000000000000000000000000000f7");
const REPORTER = getAddress("0x2704e0313B6bF95b9a2C4e349f18786F5a9C1505");
const T0 = 1_796_000_000;
const HEAD = 110n;
const hash = (block: bigint) => `0x${block.toString(16).padStart(64, "0")}` as Hex;

/** The tail the reporter appends after a feed call's arguments, written out byte by byte so the format is pinned here: "VMR1", then UTF-8 JSON. */
const withTail = (call: Hex, json: string): Hex => concatHex([call, "0x564d5231", stringToHex(json)]);
const post = (price: bigint, block: bigint) => encodeFunctionData({ abi: vouchPriceFeedAbi, functionName: "post", args: [[NVDA], [price], BigInt(T0 + Number(block)), true] });
const markStale = () => encodeFunctionData({ abi: vouchPriceFeedAbi, functionName: "markStale", args: [[NVDA]] });

/** One round as the reporter read it: Robinhood Chain's pool TWAP and Hyperliquid's mid, 4 bps apart. */
const BOTH = {
  robinhood: { priceUsd: "150.090000", kind: "twap-5m", pool: "0xd4eb21209c4d6093f80b5b84f5c45cc093ea14a3", time: "2026-12-04T11:40:00.000Z" },
  hyperliquid: { priceUsd: "150.150000", time: "2026-12-04T11:40:05.000Z" },
  divergenceBps: 4,
};
/** A later round whose Robinhood Chain read failed, so the reporter marked the price stale. */
const HYPERLIQUID_ONLY = { robinhood: null, hyperliquid: { priceUsd: "151.900000", time: "2026-12-04T11:41:05.000Z" }, divergenceBps: null };

type FeedTx = { block: bigint; input: Hex; price?: bigint };

const servers: TestServer[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.stop();
});

/** Indexes the feed transactions in one pass, the way the API reads Sepolia, and serves what it built. */
async function serve(txs: FeedTx[], live: { price: bigint; stale: boolean }) {
  const logs: ChainLog[] = txs.map((t) => ({
    address: FEED,
    blockNumber: t.block,
    logIndex: 0,
    transactionHash: hash(t.block),
    eventName: t.price === undefined ? "PriceMarkedStale" : "PricePosted",
    args: t.price === undefined ? { token: NVDA } : { token: NVDA, price: t.price, observedAt: BigInt(T0 + Number(t.block)), marketOpen: true },
  }));
  const chain = {
    blockNumber: async () => HEAD,
    time: async (n: bigint) => T0 + Number(n),
    block: async (n: bigint) => ({ number: n, timestamp: T0 + Number(n), transactions: [] }),
    logs: async (q: { addresses: Address[]; events: Array<{ name: string }> }) =>
      logs.filter((l) => q.addresses.some((a) => a.toLowerCase() === l.address.toLowerCase()) && q.events.some((e) => e.name === l.eventName)),
    read: async (call: { functionName: string }) => {
      if (call.functionName === "decimals") return 18;
      if (call.functionName === "symbol") return "tNVDA";
      if (call.functionName === "name") return "NVIDIA (test token)";
      if (call.functionName === "priceOf") return { price: live.price, updatedAt: BigInt(T0 + 103), marketOpen: true, stale: live.stale };
      throw new Error("not readable in this test");
    },
    receipt: async () => ({ status: "success" as const, blockNumber: HEAD, logs: [] }),
    transaction: async (h: Hex) => {
      const tx = txs.find((t) => hash(t.block) === h);
      if (!tx) throw new Error(`no transaction ${h} in this test`);
      return { from: REPORTER, to: FEED, input: tx.input, blockNumber: tx.block };
    },
    replay: async () => null,
    records: async () => {
      throw new Error("no ENS in this test");
    },
  } as unknown as Chain;
  const deployments = parseDeployments({
    market: { VouchMarket: MARKET, CharterSettlement: MARKET, VouchPriceFeed: FEED, PoolManager: MARKET, tUSDC: USDC, tNVDA: NVDA },
    ens: { contracts: {}, names: {}, transactions: [{ block: "100" }] },
  });
  const store = new MemoryMarketStore();
  const bus = new RingEventBus();
  await new Indexer({ chain, deployments, store, bus, clock: new ManualClock() }).tick().catch(() => undefined);
  const server = startTestServer({ seed: false, store, bus });
  servers.push(server);
  const read = async (path: string) => (await (await server.get(path)).json()).data;
  const events = (await read("/v1/events?after=0&types=price&limit=200")).events as Array<{ type: string; data: Record<string, unknown> }>;
  return { events, price: await read("/v1/prices/tNVDA"), history: (await read("/v1/prices/tNVDA/history?range=all")).points as Array<Record<string, unknown>> };
}

const readingsOf = (p: Record<string, unknown>) => ({ sources: p["sources"], divergenceBps: p["divergenceBps"], stale: p["stale"] });

describe("/v1/events reports what the price reporter read", () => {
  test("a price event carries both sources and their divergence from the round behind the newest post", async () => {
    const { events, price, history } = await serve(
      [
        { block: 101n, price: 149_500_000n, input: post(149_500_000n, 101n) },
        { block: 103n, price: 150_120_000n, input: withTail(post(150_120_000n, 103n), JSON.stringify([BOTH])) },
      ],
      { price: 150_120_000n, stale: false },
    );
    const seen = {
      sources: {
        robinhood: { priceUsd: "150.090000", kind: "twap-5m", pool: "0xd4EB21209C4D6093f80B5b84f5C45cc093EA14a3", time: "2026-12-04T11:40:00Z" },
        hyperliquid: { priceUsd: "150.150000", time: "2026-12-04T11:40:05Z" },
      },
      divergenceBps: 4,
      stale: false,
    };
    expect(events.map((e) => e.type)).toEqual(["price"]);
    expect(readingsOf(events[0]!.data)).toEqual(seen);
    expect(readingsOf(price)).toEqual(seen);
    expect(history.map((p) => [p["priceUsd"], p["robinhoodUsd"], p["hyperliquidUsd"]])).toEqual([
      ["149.500000", null, null],
      ["150.120000", "150.090000", "150.150000"],
    ]);
  });

  test("a stale mark carries the round that made the price stale, which replaces the post's", async () => {
    const { events } = await serve(
      [
        { block: 103n, price: 150_120_000n, input: withTail(post(150_120_000n, 103n), JSON.stringify([BOTH])) },
        { block: 105n, input: withTail(markStale(), JSON.stringify([HYPERLIQUID_ONLY])) },
      ],
      { price: 150_120_000n, stale: true },
    );
    expect(readingsOf(events.at(-1)!.data)).toEqual({ sources: { robinhood: null, hyperliquid: { priceUsd: "151.900000", time: "2026-12-04T11:41:05Z" } }, divergenceBps: null, stale: true });
  });

  test("a call that carries no readings, or a tail that does not hold one reading per token, reports neither source nor a divergence", async () => {
    for (const input of [post(150_120_000n, 103n), withTail(post(150_120_000n, 103n), "not json"), withTail(post(150_120_000n, 103n), JSON.stringify([BOTH, BOTH])), withTail(post(150_120_000n, 103n), JSON.stringify([{ robinhood: 150 }]))]) {
      const { events } = await serve([{ block: 103n, price: 150_120_000n, input }], { price: 150_120_000n, stale: false });
      expect(readingsOf(events[0]!.data)).toEqual({ sources: { robinhood: null, hyperliquid: null }, divergenceBps: null, stale: false });
    }
  });
});
