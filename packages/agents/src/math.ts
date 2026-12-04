import type { Charter, Market, Portfolio, PricePoint } from "./types.ts";

/** Mean price over the window ending at `now`; undefined when the window holds no point. */
export function average(history: PricePoint[], now: number, windowSec: number): number | undefined {
  const pts = history.filter((p) => p.t <= now && p.t > now - windowSec);
  if (!pts.length) return undefined;
  return pts.reduce((s, p) => s + p.priceUsd, 0) / pts.length;
}

export function positionValue(portfolio: Portfolio, market: Market, symbol: string): number {
  const q = portfolio.quantities[symbol] ?? 0;
  const p = market.quotes[symbol]?.priceUsd ?? 0;
  return q * p;
}

export function totalValue(portfolio: Portfolio, market: Market): number {
  return Object.keys(portfolio.quantities).reduce((s, sym) => s + positionValue(portfolio, market, sym), portfolio.cashUsd);
}

export function weightPct(portfolio: Portfolio, market: Market, symbol: string): number {
  const total = totalValue(portfolio, market);
  return total > 0 ? (positionValue(portfolio, market, symbol) / total) * 100 : 0;
}

export function capOf(charter: Charter, symbol: string): number | undefined {
  return charter.assets.find((a) => a.symbol === symbol)?.maxWeightPct;
}

/** Cash the agent may spend while keeping the charter's minimum cash. */
export function spendableCash(portfolio: Portfolio, market: Market, charter: Charter): number {
  return Math.max(0, portfolio.cashUsd - (totalValue(portfolio, market) * charter.minCashPct) / 100);
}

export const round2 = (x: number) => Math.floor(x * 100) / 100;
export const pct = (x: number) => `${x.toFixed(1)} %`;
export const usd = (x: number) => `${Math.round(x).toLocaleString("en-US")} USDC`;
