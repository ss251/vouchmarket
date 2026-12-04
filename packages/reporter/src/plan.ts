// Turns a round of price reports into the feed calls: fresh prices posted in one batch, stale ones
// marked stale in another. Pure, so the rules are tested without a chain.

import { parseUnits, type Address } from "viem";

export type ReportLike = { symbol: string; priceUsd: string | null; stale: boolean; marketOpen: boolean };

export type FeedPlan = {
  post: { tokens: Address[]; prices: bigint[]; symbols: string[] } | null;
  markStale: { tokens: Address[]; symbols: string[] } | null;
  marketOpen: boolean;
  skipped: string[];
};

/**
 * `tokens` maps each test symbol to its Sepolia token. A report with no token is skipped (the market
 * does not list that stock yet); a stale report or one without a price is marked stale; the rest are
 * posted as quote base units (6 decimals) per whole token.
 */
export function planFeed(reports: ReportLike[], tokens: Record<string, Address>, quoteDecimals = 6): FeedPlan {
  const post = { tokens: [] as Address[], prices: [] as bigint[], symbols: [] as string[] };
  const stale = { tokens: [] as Address[], symbols: [] as string[] };
  const skipped: string[] = [];
  for (const r of reports) {
    const token = tokens[r.symbol];
    if (!token) {
      skipped.push(r.symbol);
      continue;
    }
    if (r.stale || !r.priceUsd) {
      stale.tokens.push(token);
      stale.symbols.push(r.symbol);
      continue;
    }
    const price = parseUnits(r.priceUsd, quoteDecimals);
    if (price <= 0n) {
      stale.tokens.push(token);
      stale.symbols.push(r.symbol);
      continue;
    }
    post.tokens.push(token);
    post.prices.push(price);
    post.symbols.push(r.symbol);
  }
  return {
    post: post.tokens.length ? post : null,
    markStale: stale.tokens.length ? stale : null,
    marketOpen: reports.some((r) => r.marketOpen),
    skipped,
  };
}
