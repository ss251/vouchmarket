import type { PoolConfig, Settings } from "./config.ts";
import type { HyperliquidReading } from "./hyperliquid.ts";
import { bpsBetween, usd6 } from "./math.ts";
import type { MarketState } from "./calendar.ts";
import type { RobinhoodReading } from "./robinhood.ts";

export type Outcome<T> = { ok: true; value: T } | { ok: false; error: string };

export type PriceReport = {
  symbol: string;
  name: string;
  priceUsd: string | null;
  sources: {
    robinhood: { priceUsd: string; kind: "twap-5m" | "spot"; pool: string; time: string } | null;
    hyperliquid: { priceUsd: string; time: string } | null;
  };
  divergenceBps: number | null;
  stale: boolean;
  staleReasons: string[];
  crossCheck: "hyperliquid" | "none";
  flags: string[];
  marketOpen: boolean;
  bandBps: number;
  inputs: {
    robinhood: RobinhoodReading["inputs"] | { error: string };
    hyperliquid: (HyperliquidReading["inputs"] & { coin: string }) | { error: string } | null;
  };
};

export type CombineInput = {
  pool: PoolConfig;
  robinhood: Outcome<RobinhoodReading>;
  hyperliquid: Outcome<HyperliquidReading | null>;
  market: MarketState;
  settings: Settings;
  now: Date;
};

const ageSeconds = (iso: string, now: Date) => (now.getTime() - new Date(iso).getTime()) / 1000;

// The reported price is the Robinhood Chain price. It is stale when that read failed, when either source is older than its
// maximum age, when Hyperliquid could not be read for a symbol that has a market there, or when the two differ by more than the margin.
export function combine({ pool, robinhood, hyperliquid, market, settings, now }: CombineInput): PriceReport {
  const staleReasons: string[] = [];
  const flags: string[] = [];
  const rh = robinhood.ok ? robinhood.value : null;
  const hl = hyperliquid.ok ? hyperliquid.value : null;

  if (!robinhood.ok) staleReasons.push(`robinhood-read-failed: ${robinhood.error}`);
  if (rh) {
    flags.push(...rh.flags);
    const age = ageSeconds(rh.time, now);
    if (age > settings.maxAgeSeconds.robinhood) staleReasons.push(`robinhood-too-old: ${Math.round(age)}s`);
  }
  if (!hyperliquid.ok) staleReasons.push(`hyperliquid-read-failed: ${hyperliquid.error}`);
  if (hl) {
    const age = ageSeconds(hl.time, now);
    if (age > settings.maxAgeSeconds.hyperliquid) staleReasons.push(`hyperliquid-too-old: ${Math.round(age)}s`);
    if (pool.hyperliquid?.note) flags.push(pool.hyperliquid.note);
  }
  if (!pool.hyperliquid) flags.push("no-hyperliquid-market: no Hyperliquid market lists this symbol, so nothing cross-checks the Robinhood Chain price");

  let divergence: number | null = null;
  if (rh && hl) {
    divergence = bpsBetween(Number(rh.priceUsd), Number(hl.priceUsd));
    if (divergence > settings.marginBps) staleReasons.push(`sources-diverge: ${divergence.toFixed(1)} bps over the ${settings.marginBps} bps margin`);
  }

  return {
    symbol: pool.testSymbol,
    name: pool.name,
    priceUsd: rh ? usd6(Number(rh.priceUsd)) : null,
    sources: {
      robinhood: rh ? { priceUsd: rh.priceUsd, kind: rh.kind, pool: rh.pool, time: rh.time } : null,
      hyperliquid: hl ? { priceUsd: hl.priceUsd, time: hl.time } : null,
    },
    divergenceBps: divergence === null ? null : Math.round(divergence),
    stale: staleReasons.length > 0,
    staleReasons,
    crossCheck: pool.hyperliquid ? "hyperliquid" : "none",
    flags,
    marketOpen: market.open,
    bandBps: market.bandBps,
    inputs: {
      robinhood: rh ? rh.inputs : { error: robinhood.ok ? "" : robinhood.error },
      hyperliquid: hl ? { ...hl.inputs, coin: hl.coin } : hyperliquid.ok ? null : { error: hyperliquid.error },
    },
  };
}
