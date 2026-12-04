// Shapes the strategies and the charter check share. Money is in USD as plain numbers inside a
// decision; the runner converts to token units (bigint) only when it builds a transaction.

export type Side = "buy" | "sell";

export type CharterAsset = { symbol: string; maxWeightPct: number };

/** The rules the treasury enforces on-chain, as the agent reads them back (docs/api.md, section 2.4). */
export type Charter = {
  assets: CharterAsset[];
  autoLimitUsd: number;
  dailyLimitUsd: number;
  spentTodayUsd: number;
  bandOpenBps: number;
  bandClosedBps: number;
  navFloorPerShareUsd: number;
  expiresAt: number;
  minCashPct: number;
};

export type PricePoint = { t: number; priceUsd: number };

export type Quote = { symbol: string; priceUsd: number; stale: boolean; history: PricePoint[] };

export type Portfolio = { cashUsd: number; quantities: Record<string, number> };

export type Signals = { fedCutProbability?: number | null };

export type Market = { now: number; marketOpen: boolean; quotes: Record<string, Quote>; signals: Signals };

/** One trade the strategy wants, with the rule that fired and the numbers behind it. */
export type Decision = {
  kind: "trade";
  side: Side;
  symbol: string;
  notionalUsd: number;
  reason: string;
  rule: { id: string; inputs: Record<string, number | string> };
};

export type Hold = { kind: "hold"; reason: string; rule: { id: string; inputs: Record<string, number | string> } };

export type Strategy = {
  id: string;
  summary: string;
  rules: string[];
  universe: string[];
  /** Ids of the outside signals the strategy reads (docs/api.md, section 3.8). */
  signals?: string[];
  decide(market: Market, portfolio: Portfolio, charter: Charter): Decision | Hold;
};
