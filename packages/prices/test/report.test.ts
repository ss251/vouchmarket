import { beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { poolsConfig, readAll, type PriceReport } from "../src/index.ts";
import { replayClient, replayFetch, type Capture } from "./replay.ts";

let capture: Capture;
let now: Date;

beforeAll(async () => {
  capture = (await Bun.file(join(import.meta.dir, "fixtures", "capture.json")).json()) as Capture;
  now = new Date(capture.capturedAt);
});

const bySymbol = (reports: PriceReport[], symbol: string) => reports.find((r) => r.symbol === symbol) as PriceReport;

describe("recorded Robinhood Chain and Hyperliquid responses", () => {
  test("every symbol is priced from its pool; the expected figures were derived from the raw reads with exact decimal arithmetic", async () => {
    const reports = await readAll({ client: replayClient(capture), fetch: replayFetch(capture), now });
    expect(reports.map((r) => [r.symbol, r.priceUsd, r.sources.robinhood?.kind])).toEqual([
      ["tNVDA", "143.775670", "twap-5m"],
      ["tANT", "116.427037", "twap-5m"],
      ["tSPCX", "135.850779", "twap-5m"],
      ["tCOIN", "95.887391", "twap-5m"],
      ["tSPY", "732.304565", "spot"],
    ]);
    expect(reports.every((r) => !r.stale)).toBe(true);
  });

  test("the raw inputs travel with the price", async () => {
    const nvda = bySymbol(await readAll({ client: replayClient(capture), fetch: replayFetch(capture), now }), "tNVDA");
    expect(nvda.inputs.robinhood).toMatchObject({ stockIsToken0: false, windowSeconds: 300, meanTick: 226639, tickCumulatives: ["2618045735498", "2618113727291"] });
    expect(nvda.inputs.hyperliquid).toMatchObject({ coin: "xyz:NVDA", bestBid: "143.67", bestAsk: "143.68", scale: "1" });
    expect(nvda.sources.robinhood?.pool).toBe("0xd4eb21209c4d6093f80b5b84f5c45cc093ea14a3");
  });

  test("divergence is the gap between the sources in basis points of the reported price", async () => {
    const reports = await readAll({ client: replayClient(capture), fetch: replayFetch(capture), now });
    const nvda = bySymbol(reports, "tNVDA");
    expect(nvda.sources.hyperliquid?.priceUsd).toBe("143.675000");
    expect(nvda.divergenceBps).toBe(7);
    expect(bySymbol(reports, "tSPY").sources.hyperliquid?.priceUsd).toBe("732.135000");
    expect(bySymbol(reports, "tSPY").flags.join(" ")).toContain("one tenth of the index");
  });

  test("the v4 pool says plainly that its price is spot", async () => {
    const spy = bySymbol(await readAll({ client: replayClient(capture), fetch: replayFetch(capture), now }), "tSPY");
    expect(spy.flags.some((f) => f.startsWith("v4-spot-only"))).toBe(true);
    expect(spy.inputs.robinhood).toMatchObject({ tick: -210359, sqrtPriceX96: "2144003324891203053703951" });
  });

  test("an oracle too short for the window falls back to spot and flags it", async () => {
    const nvdaOnly = { ...poolsConfig, pools: poolsConfig.pools.filter((p) => p.testSymbol === "tNVDA") };
    const [nvda] = await readAll({ client: replayClient(capture), fetch: replayFetch(capture), now, pools: nvdaOnly, settings: { twapWindowSeconds: capture.longWindowSeconds } });
    expect(nvda?.sources.robinhood?.kind).toBe("spot");
    expect(nvda?.priceUsd).toBe("143.951111");
    expect(nvda?.flags[0]).toStartWith("twap-unavailable");
    expect(nvda?.stale).toBe(false);
  });

  test("the market flag and band follow the clock: the capture was taken at 01:16 on a Friday morning New York time", async () => {
    const reports = await readAll({ client: replayClient(capture), fetch: replayFetch(capture), now });
    expect(reports.every((r) => !r.marketOpen && r.bandBps === 200)).toBe(true);
    const open = await readAll({ client: replayClient(capture), fetch: replayFetch(capture), now: new Date("2026-12-02T15:00:00Z"), settings: { maxAgeSeconds: { robinhood: 1e9, hyperliquid: 1e9 } } });
    expect(open.every((r) => r.marketOpen && r.bandBps === 50)).toBe(true);
  });
});

describe("staleness", () => {
  const widen = (factor: number) => (coin: string) => {
    const call = capture.hyperliquid.find((c) => c.request.coin === coin)!;
    const book = structuredClone(call.body) as { levels: { px: string }[][] };
    for (const side of book.levels) for (const level of side) level.px = String(Number(level.px) * factor);
    return book;
  };

  test("sources more than the margin apart make the price stale, and the reason says by how much", async () => {
    const reports = await readAll({ client: replayClient(capture), fetch: replayFetch(capture, widen(1.02)), now });
    const nvda = bySymbol(reports, "tNVDA");
    expect(nvda.stale).toBe(true);
    expect(nvda.divergenceBps).toBeGreaterThan(150);
    expect(nvda.staleReasons[0]).toStartWith("sources-diverge");
    expect(nvda.priceUsd).toBe("143.775670");
  });

  test("a gap inside the margin is not stale", async () => {
    const reports = await readAll({ client: replayClient(capture), fetch: replayFetch(capture, widen(1.01)), now });
    expect(bySymbol(reports, "tNVDA").stale).toBe(false);
  });

  test("the margin is configurable", async () => {
    const reports = await readAll({ client: replayClient(capture), fetch: replayFetch(capture, widen(1.01)), now, settings: { marginBps: 50 } });
    expect(bySymbol(reports, "tNVDA").stale).toBe(true);
  });

  test("a Hyperliquid book older than the maximum age is stale", async () => {
    const later = new Date(now.getTime() + 90_000);
    const reports = await readAll({ client: replayClient(capture), fetch: replayFetch(capture), now: later });
    const nvda = bySymbol(reports, "tNVDA");
    expect(nvda.stale).toBe(true);
    expect(nvda.staleReasons.some((r) => r.startsWith("hyperliquid-too-old"))).toBe(true);
    expect(nvda.staleReasons.some((r) => r.startsWith("robinhood-too-old"))).toBe(false);
  });

  test("a Robinhood read older than its maximum age is stale", async () => {
    const later = new Date(now.getTime() + 600_000);
    const nvda = bySymbol(await readAll({ client: replayClient(capture), fetch: replayFetch(capture), now: later }), "tNVDA");
    expect(nvda.staleReasons.some((r) => r.startsWith("robinhood-too-old"))).toBe(true);
  });

  test("a failed Robinhood read leaves no price and marks the symbol stale; other symbols are unaffected", async () => {
    const broken = { ...capture, rpc: capture.rpc.filter((c) => !JSON.stringify(c.params).includes("0xc61284332117c3FB23A2A56cceFFD07F7aF60029")) };
    const reports = await readAll({ client: replayClient(broken), fetch: replayFetch(capture), now });
    const spcx = bySymbol(reports, "tSPCX");
    expect(spcx.priceUsd).toBeNull();
    expect(spcx.sources.robinhood).toBeNull();
    expect(spcx.divergenceBps).toBeNull();
    expect(spcx.stale).toBe(true);
    expect(spcx.staleReasons[0]).toStartWith("robinhood-read-failed");
    expect(bySymbol(reports, "tNVDA").stale).toBe(false);
  });

  test("a failed Hyperliquid read cannot confirm the price, so the symbol is stale but still priced", async () => {
    const noHl = { ...capture, hyperliquid: capture.hyperliquid.filter((c) => c.request.coin !== "xyz:ANT") };
    const ant = bySymbol(await readAll({ client: replayClient(capture), fetch: replayFetch(noHl), now }), "tANT");
    expect(ant.priceUsd).toBe("116.427037");
    expect(ant.sources.hyperliquid).toBeNull();
    expect(ant.stale).toBe(true);
    expect(ant.staleReasons[0]).toStartWith("hyperliquid-read-failed");
  });

  test("a symbol with no Hyperliquid market is cross-checked by nothing, says so, and is not stale for it", async () => {
    const pools = { ...poolsConfig, pools: poolsConfig.pools.map((p) => (p.testSymbol === "tCOIN" ? { ...p, hyperliquid: null } : p)) };
    const coin = bySymbol(await readAll({ client: replayClient(capture), fetch: replayFetch(capture), now, pools }), "tCOIN");
    expect(coin.crossCheck).toBe("none");
    expect(coin.sources.hyperliquid).toBeNull();
    expect(coin.divergenceBps).toBeNull();
    expect(coin.flags.some((f) => f.startsWith("no-hyperliquid-market"))).toBe(true);
    expect(coin.stale).toBe(false);
  });
});
