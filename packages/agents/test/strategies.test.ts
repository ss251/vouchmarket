import { describe, expect, test } from "bun:test";
import { route } from "../src/charter.ts";
import { fedwatch, LAUNCH_STRATEGIES, momentum, trendBuyer } from "../src/strategies.ts";
import type { Charter, Market, Portfolio, PricePoint } from "../src/types.ts";

const NOW = 1_796_400_000;
const series = (start: number, end: number, minutes = 60): PricePoint[] =>
  Array.from({ length: minutes }, (_, i) => ({ t: NOW - (minutes - 1 - i) * 60, priceUsd: start + ((end - start) * i) / (minutes - 1) }));
const flat = (p: number) => series(p, p);

const charter = (over: Partial<Charter> = {}): Charter => ({
  assets: [
    { symbol: "tNVDA", maxWeightPct: 40 },
    { symbol: "tANT", maxWeightPct: 40 },
    { symbol: "tSPCX", maxWeightPct: 30 },
    { symbol: "tSPY", maxWeightPct: 60 },
    { symbol: "tCOIN", maxWeightPct: 40 },
  ],
  autoLimitUsd: 2500,
  dailyLimitUsd: 10000,
  spentTodayUsd: 0,
  bandOpenBps: 50,
  bandClosedBps: 200,
  navFloorPerShareUsd: 0.85,
  expiresAt: NOW + 86400,
  minCashPct: 10,
  ...over,
});

const market = (quotes: Record<string, PricePoint[]>, signals: Market["signals"] = {}): Market => ({
  now: NOW,
  marketOpen: false,
  signals,
  quotes: Object.fromEntries(Object.entries(quotes).map(([s, h]) => [s, { symbol: s, priceUsd: h.at(-1)!.priceUsd, stale: false, history: h }])),
});

const cash = (usd: number, quantities: Record<string, number> = {}): Portfolio => ({ cashUsd: usd, quantities });

describe("ai-bull", () => {
  const s = LAUNCH_STRATEGIES["ai-bull"]!;
  test("buys the stock furthest above its hour average, capped by the automatic limit", () => {
    const m = market({ tNVDA: series(100, 104), tANT: series(50, 51), tSPCX: flat(200) });
    const d = s.decide(m, cash(40000), charter());
    expect(d.kind).toBe("trade");
    if (d.kind !== "trade") return;
    expect(d.symbol).toBe("tNVDA");
    expect(d.side).toBe("buy");
    expect(d.notionalUsd).toBe(2500);
    expect(d.reason).toContain("NVDA is");
    expect(d.reason).toContain("buy 2,500 USDC");
  });
  test("opens a first position when newly funded and nothing trends", () => {
    const d = s.decide(market({ tNVDA: flat(100), tANT: flat(50), tSPCX: flat(200) }), cash(40000), charter());
    expect(d).toMatchObject({ kind: "trade", side: "buy", symbol: "tNVDA", notionalUsd: 2500, rule: { id: "initial-allocation" } });
  });
  test("holds when nothing trends and every stock is held", () => {
    const d = s.decide(market({ tNVDA: flat(100), tANT: flat(50), tSPCX: flat(200) }), cash(40000, { tNVDA: 1, tANT: 1, tSPCX: 1 }), charter());
    expect(d.kind).toBe("hold");
  });
  test("trims a holding that grew past its cap", () => {
    const m = market({ tNVDA: flat(100), tANT: flat(50), tSPCX: flat(200) });
    const d = s.decide(m, cash(5000, { tNVDA: 50 }), charter());
    expect(d).toMatchObject({ kind: "trade", side: "sell", symbol: "tNVDA", rule: { id: "trim-over-cap" } });
  });
  test("ignores a stale price", () => {
    const m = market({ tNVDA: series(100, 104), tANT: flat(50), tSPCX: flat(200) });
    m.quotes.tNVDA!.stale = true;
    expect(s.decide(m, cash(40000, { tANT: 1, tSPCX: 1 }), charter()).kind).toBe("hold");
  });
  test("keeps the minimum cash", () => {
    const m = market({ tNVDA: series(100, 104), tANT: flat(50), tSPCX: flat(200) });
    const d = s.decide(m, cash(900, { tANT: 60, tSPCX: 15, tNVDA: 31 }), charter());
    expect(d).toMatchObject({ kind: "hold", rule: { id: "no-cash" } });
  });
});

describe("fedwatch", () => {
  const s = fedwatch({ symbol: "tSPY", band: 5 });
  test("buys SPY toward a high-odds target", () => {
    const d = s.decide(market({ tSPY: flat(600) }, { fedCutProbability: 0.8 }), cash(20000), charter());
    expect(d).toMatchObject({ kind: "trade", side: "buy", symbol: "tSPY", notionalUsd: 2500 });
    if (d.kind === "trade") expect(d.reason).toContain("80 %");
  });
  test("sells SPY when the odds fall", () => {
    const d = s.decide(market({ tSPY: flat(600) }, { fedCutProbability: 0.2 }), cash(10000, { tSPY: 15 }), charter());
    expect(d).toMatchObject({ kind: "trade", side: "sell", symbol: "tSPY" });
  });
  test("holds without the signal", () => {
    expect(s.decide(market({ tSPY: flat(600) }, { fedCutProbability: null }), cash(20000), charter()).kind).toBe("hold");
  });
});

describe("momentum", () => {
  const s = momentum({ universe: ["tCOIN", "tSPY"], thresholdPct: 0.4 });
  test("buys an uptrend", () => {
    const d = s.decide(market({ tCOIN: series(300, 312), tSPY: flat(600) }), cash(20000), charter());
    expect(d).toMatchObject({ kind: "trade", side: "buy", symbol: "tCOIN" });
  });
  test("sells a downtrend it holds", () => {
    const d = s.decide(market({ tCOIN: series(312, 300), tSPY: flat(600) }), cash(15000, { tCOIN: 10 }), charter());
    expect(d).toMatchObject({ kind: "trade", side: "sell", symbol: "tCOIN" });
  });
});

describe("charter routing", () => {
  const m = market({ tNVDA: flat(100), tANT: flat(50), tSPCX: flat(200), tSPY: flat(600), tCOIN: flat(300) });
  const buy = (symbol: string, notionalUsd: number) => ({ kind: "trade" as const, side: "buy" as const, symbol, notionalUsd, reason: "", rule: { id: "x", inputs: {} } });
  test("inside the automatic limit settles at once", () => expect(route(buy("tNVDA", 2000), m, cash(40000), charter())).toEqual({ path: "auto" }));
  test("over the automatic limit is held", () => expect(route(buy("tNVDA", 6000), m, cash(40000), charter())).toEqual({ path: "held" }));
  test("an asset outside the charter is refused", () =>
    expect(route(buy("tTSLA", 100), m, cash(40000), charter())).toMatchObject({ path: "refused", code: "asset_not_allowed" }));
  test("the daily limit refuses", () =>
    expect(route(buy("tNVDA", 2000), m, cash(40000), charter({ spentTodayUsd: 9000 }))).toMatchObject({ path: "refused", code: "daily_limit" }));
  test("the weight cap refuses", () =>
    expect(route(buy("tSPCX", 2500), m, cash(10000, { tSPCX: 10 }), charter())).toMatchObject({ path: "refused", code: "weight_cap" }));
  test("a stale price refuses", () => {
    const s = market({ tNVDA: flat(100) });
    s.quotes.tNVDA!.stale = true;
    expect(route(buy("tNVDA", 100), s, cash(40000), charter())).toMatchObject({ path: "refused", code: "price_stale" });
  });
  test("an expired charter refuses", () =>
    expect(route(buy("tNVDA", 100), m, cash(40000), charter({ expiresAt: NOW }))).toMatchObject({ path: "refused", code: "charter_expired" }));
  test("trendBuyer is reusable for variants", () => expect(trendBuyer({ id: "v2", summary: "", universe: ["tNVDA"], entryPct: 1 }).rules[0]).toContain("1 %"));
});
