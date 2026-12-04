// The runner's view of one agent, built from what the chain reports: its charter as the strategies
// read it, its portfolio, the order a decision becomes, and the ENS records the agent writes itself.

import type { Address } from "viem";
import type { Charter, Decision, Market, Portfolio } from "@agentic-markets/agents/types";
import { totalValue } from "@agentic-markets/agents/math";

export type ChainCharter = {
  expiry: bigint;
  maxTradeQuote: bigint;
  dailyLimitQuote: bigint;
  maxWeightBps: number;
  bandBpsOpen: number;
  bandBpsClosed: number;
  navFloorPerShare: bigint;
  assets: readonly Address[];
};

const QUOTE = 1e6;
const SHARE = 10n ** 18n;

export function toCharter(c: ChainCharter, symbolOf: Record<Address, string>, spentToday: bigint, minCashPct: number): Charter {
  return {
    assets: c.assets.flatMap((a) => (symbolOf[a] ? [{ symbol: symbolOf[a]!, maxWeightPct: c.maxWeightBps / 100 }] : [])),
    autoLimitUsd: Number(c.maxTradeQuote) / QUOTE,
    dailyLimitUsd: Number(c.dailyLimitQuote) / QUOTE,
    spentTodayUsd: Number(spentToday) / QUOTE,
    bandOpenBps: c.bandBpsOpen,
    bandClosedBps: c.bandBpsClosed,
    navFloorPerShareUsd: Number(c.navFloorPerShare) / QUOTE,
    expiresAt: Number(c.expiry),
    minCashPct,
  };
}

export function toPortfolio(cash: bigint, balances: Record<string, bigint>): Portfolio {
  const quantities: Record<string, number> = {};
  for (const [s, b] of Object.entries(balances)) if (b > 0n) quantities[s] = Number(b) / 1e18;
  return { cashUsd: Number(cash) / QUOTE, quantities };
}

/** The settlement call for a decision: a buy spends quote, a sell spends the asset. The minimum out
 *  allows the charter's band around the reporter's price, so the settlement's own band check decides. */
export function toOrder(d: Decision, priceUsd: number, bandBps: number) {
  const priceQ = BigInt(Math.round(priceUsd * QUOTE));
  const notionalQ = BigInt(Math.round(d.notionalUsd * QUOTE));
  const keep = BigInt(10_000 - bandBps);
  if (d.side === "buy") {
    const expected = (notionalQ * SHARE) / priceQ;
    return { buy: true, amountIn: notionalQ, minAmountOut: (expected * keep) / 10_000n };
  }
  const amountIn = (notionalQ * SHARE) / priceQ;
  return { buy: false, amountIn, minAmountOut: (notionalQ * keep) / 10_000n };
}

/** nav, holdings and last-trade in the formats docs/api.md section 2.3 gives. */
export function agentRecords(a: { market: Market; portfolio: Portfolio; navUsd: number; navPerShareUsd: number; block: bigint; lastTrade?: Decision }) {
  const total = totalValue(a.portfolio, a.market);
  const weight = (v: number) => (total > 0 ? ((v / total) * 100).toFixed(2) : "0.00");
  const holdings = Object.entries(a.portfolio.quantities)
    .map(([s, q]) => `${s}:${weight(q * (a.market.quotes[s]?.priceUsd ?? 0))}`)
    .concat(`USDC:${weight(a.portfolio.cashUsd)}`)
    .join(",");
  const records: { nav: string; holdings: string; "last-trade"?: string } = {
    nav: JSON.stringify({ navPerShareUsd: a.navPerShareUsd.toFixed(6), navUsd: a.navUsd.toFixed(6), block: Number(a.block) }),
    holdings,
  };
  if (a.lastTrade) records["last-trade"] = `${a.lastTrade.side} ${a.lastTrade.symbol} ${Math.round(a.lastTrade.notionalUsd)} USDC: ${a.lastTrade.reason}`;
  return records;
}
