import { describe, expect, test } from "bun:test";
import type { Decision, Market } from "@agentic-markets/agents/types";
import { agentRecords, toCharter, toOrder, toPortfolio } from "../src/observe.ts";

const NVDA = "0xb0F4F5afF6cDcc88Dd2607a9FD2B5bda1D0e7657" as const;
const ANT = "0xB72b1F341DB5d5A26abe640C8aC1c7E052741a3d" as const;
const UNKNOWN = "0x0000000000000000000000000000000000000001" as const;

const decision = (side: "buy" | "sell", notionalUsd: number): Decision => ({
  kind: "trade",
  side,
  symbol: "tNVDA",
  notionalUsd,
  reason: "NVDA is 1.8 % above its 1-hour average",
  rule: { id: "trend-entry", inputs: {} },
});

describe("toCharter", () => {
  test("converts the chain's units and keeps only assets it knows", () => {
    const c = toCharter(
      { expiry: 1_800_000_000n, maxTradeQuote: 1_000_000_000n, dailyLimitQuote: 5_000_000_000n, maxWeightBps: 6000, bandBpsOpen: 100, bandBpsClosed: 300, navFloorPerShare: 950_000n, assets: [NVDA, ANT, UNKNOWN] },
      { [NVDA]: "tNVDA", [ANT]: "tANT" },
      250_000_000n,
      10,
    );
    expect(c.assets).toEqual([{ symbol: "tNVDA", maxWeightPct: 60 }, { symbol: "tANT", maxWeightPct: 60 }]);
    expect([c.autoLimitUsd, c.dailyLimitUsd, c.spentTodayUsd, c.navFloorPerShareUsd, c.expiresAt]).toEqual([1000, 5000, 250, 0.95, 1_800_000_000]);
  });
});

describe("toOrder", () => {
  test("a buy spends quote and accepts the band below the expected amount", () => {
    const o = toOrder(decision("buy", 1000), 144.25, 300);
    expect(o).toEqual({ buy: true, amountIn: 1_000_000_000n, minAmountOut: (((1_000_000_000n * 10n ** 18n) / 144_250_000n) * 9700n) / 10_000n });
  });
  test("a sell spends the asset worth the notional", () => {
    const o = toOrder(decision("sell", 500), 125, 100);
    expect(o.buy).toBe(false);
    expect(o.amountIn).toBe(4n * 10n ** 18n);
    expect(o.minAmountOut).toBe(495_000_000n);
  });
});

describe("agentRecords", () => {
  test("writes nav, holdings as weights and the last trade", () => {
    const market: Market = { now: 0, marketOpen: false, signals: {}, quotes: { tNVDA: { symbol: "tNVDA", priceUsd: 100, stale: false, history: [] } } };
    const portfolio = toPortfolio(3_000_000_000n, { tNVDA: 10n * 10n ** 18n, tANT: 0n });
    const r = agentRecords({ market, portfolio, navUsd: 4000, navPerShareUsd: 1.0273151, block: 12_270_004n, lastTrade: decision("buy", 1000.4) });
    expect(r.nav).toBe('{"navPerShareUsd":"1.027315","navUsd":"4000.000000","block":12270004}');
    expect(r.holdings).toBe("tNVDA:25.00,USDC:75.00");
    expect(r["last-trade"]).toBe("buy tNVDA 1000 USDC: NVDA is 1.8 % above its 1-hour average");
  });
  test("leaves last-trade alone without a trade", () => {
    const market: Market = { now: 0, marketOpen: false, signals: {}, quotes: {} };
    expect(agentRecords({ market, portfolio: toPortfolio(0n, {}), navUsd: 0, navPerShareUsd: 0, block: 1n })["last-trade"]).toBeUndefined();
  });
});
