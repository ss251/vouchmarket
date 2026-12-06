// Turns a round of price reports into the feed calls: fresh prices posted in one batch, stale ones
// marked stale in another, each with what the round read for its tokens. Pure, so the rules are tested
// without a chain.

import type { FeedReading } from "@agentic-markets/abis";
import { parseUnits, type Address } from "viem";

export type ReportLike = {
  symbol: string;
  priceUsd: string | null;
  stale: boolean;
  marketOpen: boolean;
  sources?: { robinhood: { priceUsd: string; kind: string; pool: string; time: string } | null; hyperliquid: { priceUsd: string; time: string } | null };
  divergenceBps?: number | null;
};

export type FeedPlan = {
  post: { tokens: Address[]; prices: bigint[]; symbols: string[]; readings: FeedReading[] } | null;
  markStale: { tokens: Address[]; symbols: string[]; readings: FeedReading[] } | null;
  marketOpen: boolean;
  skipped: string[];
};

/**
 * `tokens` maps each test symbol to its Sepolia token. A report with no token is skipped (the market
 * does not list that stock yet); a stale report or one without a price is marked stale; the rest are
 * posted as quote base units (6 decimals) per whole token. Each call carries the readings of its tokens, in
 * the same order.
 */
export function planFeed(reports: ReportLike[], tokens: Record<string, Address>, quoteDecimals = 6): FeedPlan {
  const post = { tokens: [] as Address[], prices: [] as bigint[], symbols: [] as string[], readings: [] as FeedReading[] };
  const stale = { tokens: [] as Address[], symbols: [] as string[], readings: [] as FeedReading[] };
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
      stale.readings.push(readingOf(r));
      continue;
    }
    const price = parseUnits(r.priceUsd, quoteDecimals);
    if (price <= 0n) {
      stale.tokens.push(token);
      stale.symbols.push(r.symbol);
      stale.readings.push(readingOf(r));
      continue;
    }
    post.tokens.push(token);
    post.prices.push(price);
    post.symbols.push(r.symbol);
    post.readings.push(readingOf(r));
  }
  return {
    post: post.tokens.length ? post : null,
    markStale: stale.tokens.length ? stale : null,
    marketOpen: reports.some((r) => r.marketOpen),
    skipped,
  };
}

/** What a report read, as its feed call publishes it: each source's price and where and when it came from, and their divergence. */
export function readingOf(r: ReportLike): FeedReading {
  const rh = r.sources?.robinhood ?? null;
  const hl = r.sources?.hyperliquid ?? null;
  return {
    robinhood: rh ? { priceUsd: rh.priceUsd, kind: rh.kind, pool: rh.pool, time: rh.time } : null,
    hyperliquid: hl ? { priceUsd: hl.priceUsd, time: hl.time } : null,
    divergenceBps: r.divergenceBps ?? null,
  };
}
