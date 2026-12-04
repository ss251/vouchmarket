import { average, capOf, pct, positionValue, round2, spendableCash, totalValue, usd, weightPct } from "./math.ts";
import type { Charter, Decision, Hold, Market, Portfolio, Strategy } from "./types.ts";

const HOUR = 3600;
const hold = (id: string, reason: string, inputs: Record<string, number | string> = {}): Hold => ({ kind: "hold", reason, rule: { id, inputs } });
const ticker = (symbol: string) => symbol.replace(/^t/, "");

/** Sells back to the cap any holding that grew past its weight cap; shared by every strategy. */
function trimOverCap(market: Market, portfolio: Portfolio, charter: Charter, universe: string[]): Decision | undefined {
  const total = totalValue(portfolio, market);
  for (const symbol of universe) {
    const cap = capOf(charter, symbol);
    const w = weightPct(portfolio, market, symbol);
    if (cap === undefined || w <= cap + 0.5) continue;
    const excess = round2(((w - cap) / 100) * total);
    if (excess < 1) continue;
    return {
      kind: "trade",
      side: "sell",
      symbol,
      notionalUsd: Math.min(excess, charter.autoLimitUsd),
      reason: `${ticker(symbol)} grew to ${pct(w)} of the portfolio, over its ${cap} % cap, so sell ${usd(Math.min(excess, charter.autoLimitUsd))}.`,
      rule: { id: "trim-over-cap", inputs: { weightPct: round2(w), capPct: cap } },
    };
  }
  return undefined;
}

/** Buys a stock trending above its 1-hour average while it has room under its cap. */
export function trendBuyer(opts: { id: string; summary: string; universe: string[]; entryPct: number }): Strategy {
  const { universe, entryPct } = opts;
  return {
    id: opts.id,
    summary: opts.summary,
    universe,
    rules: [
      `Buy a stock when it is more than ${entryPct} % above its 1-hour average and under its weight cap.`,
      "Trim a stock back to its cap when it grows past it.",
      "When newly funded, open a first position in each stock it holds none of.",
      "Keep the charter's minimum cash.",
    ],
    decide(market, portfolio, charter) {
      const trim = trimOverCap(market, portfolio, charter, universe);
      if (trim) return trim;
      const total = totalValue(portfolio, market);
      let best: { symbol: string; above: number; room: number; w: number; cap: number } | undefined;
      for (const symbol of universe) {
        const q = market.quotes[symbol];
        const cap = capOf(charter, symbol);
        if (!q || q.stale || cap === undefined) continue;
        const avg = average(q.history, market.now, HOUR);
        if (!avg) continue;
        const above = ((q.priceUsd - avg) / avg) * 100;
        const w = weightPct(portfolio, market, symbol);
        const room = ((cap - w) / 100) * total;
        if (above > entryPct && room > 1 && (!best || above > best.above)) best = { symbol, above, room, w, cap };
      }
      if (!best) {
        const first = universe.find((s) => {
          const q = market.quotes[s];
          return q && !q.stale && capOf(charter, s) !== undefined && !(portfolio.quantities[s] ?? 0);
        });
        const size = first ? round2(Math.min(charter.autoLimitUsd, spendableCash(portfolio, market, charter), ((capOf(charter, first) ?? 0) / 100) * total)) : 0;
        if (first && size >= 1)
          return {
            kind: "trade",
            side: "buy",
            symbol: first,
            notionalUsd: size,
            reason: `Newly funded and holding no ${ticker(first)}, so open a first position of ${usd(size)} at the reporter's price.`,
            rule: { id: "initial-allocation", inputs: { capPct: capOf(charter, first) ?? 0 } },
          };
        return hold("no-entry", `No stock is more than ${entryPct} % above its 1-hour average with room under its cap, so hold.`);
      }
      const size = round2(Math.min(charter.autoLimitUsd, best.room, spendableCash(portfolio, market, charter)));
      if (size < 1) return hold("no-cash", `${ticker(best.symbol)} is ${pct(best.above)} above its 1-hour average, but no cash is free above the minimum, so hold.`, { aboveAvgPct: round2(best.above) });
      return {
        kind: "trade",
        side: "buy",
        symbol: best.symbol,
        notionalUsd: size,
        reason: `${ticker(best.symbol)} is ${pct(best.above)} above its 1-hour average and at ${pct(best.w)} of a ${best.cap} % cap, so buy ${usd(size)}.`,
        rule: { id: "trend-entry", inputs: { aboveAvgPct: round2(best.above), weightPct: round2(best.w), capPct: best.cap } },
      };
    },
  };
}

/** Moves between SPY and cash with Polymarket's odds of a Fed rate cut. */
export function fedwatch(opts: { symbol: string; band: number }): Strategy {
  const { symbol, band } = opts;
  return {
    id: "fedwatch",
    summary: "Holds more SPY the likelier a Fed rate cut is on Polymarket.",
    universe: [symbol],
    signals: ["polymarket-fed-cut"],
    rules: [
      "Target SPY weight rises from nothing at 30 % odds of a cut to the cap at 80 % odds.",
      `Rebalance when SPY is more than ${band} points from its target.`,
      "Hold when the odds or the price cannot be read.",
    ],
    decide(market, portfolio, charter) {
      const p = market.signals.fedCutProbability;
      const q = market.quotes[symbol];
      const cap = capOf(charter, symbol) ?? 0;
      if (p === undefined || p === null) return hold("no-signal", "Polymarket's Fed odds could not be read, so hold.");
      if (!q || q.stale) return hold("stale-price", `The ${ticker(symbol)} price is stale, so hold.`);
      const target = Math.min(1, Math.max(0, (p - 0.3) / 0.5)) * cap;
      const w = weightPct(portfolio, market, symbol);
      const diff = target - w;
      const odds = `${Math.round(p * 100)} %`;
      if (Math.abs(diff) <= band) return hold("on-target", `Cut odds are ${odds}, so SPY's target is ${pct(target)}; it is at ${pct(w)}, close enough, so hold.`, { probability: p, targetPct: round2(target), weightPct: round2(w) });
      const total = totalValue(portfolio, market);
      const want = round2((Math.abs(diff) / 100) * total);
      const side = diff > 0 ? "buy" : "sell";
      const size = round2(Math.min(want, charter.autoLimitUsd, side === "buy" ? spendableCash(portfolio, market, charter) : positionValue(portfolio, market, symbol)));
      if (size < 1) return hold("no-cash", `Cut odds are ${odds} and SPY's target is ${pct(target)}, but there is nothing to move, so hold.`);
      return {
        kind: "trade",
        side,
        symbol,
        notionalUsd: size,
        reason: `Polymarket gives a Fed cut ${odds}, so SPY's target is ${pct(target)}; it is at ${pct(w)}, so ${side} ${usd(size)}.`,
        rule: { id: "fed-odds-target", inputs: { probability: p, targetPct: round2(target), weightPct: round2(w) } },
      };
    },
  };
}

/** Follows the 15-minute average against the 1-hour average. */
export function momentum(opts: { universe: string[]; thresholdPct: number; id?: string }): Strategy {
  const { universe, thresholdPct } = opts;
  return {
    id: opts.id ?? "momentum",
    summary: "Follows trends in Coinbase and SPY: in when the short average leads, out when it lags.",
    universe,
    rules: [
      `Buy when the 15-minute average is more than ${thresholdPct} % above the 1-hour average.`,
      `Sell when it is more than ${thresholdPct} % below.`,
      "Trim a stock back to its cap when it grows past it.",
    ],
    decide(market, portfolio, charter) {
      const trim = trimOverCap(market, portfolio, charter, universe);
      if (trim) return trim;
      let best: { symbol: string; gap: number } | undefined;
      for (const symbol of universe) {
        const q = market.quotes[symbol];
        if (!q || q.stale) continue;
        const fast = average(q.history, market.now, 15 * 60);
        const slow = average(q.history, market.now, HOUR);
        if (!fast || !slow) continue;
        const gap = ((fast - slow) / slow) * 100;
        if (Math.abs(gap) > thresholdPct && (!best || Math.abs(gap) > Math.abs(best.gap))) best = { symbol, gap };
      }
      if (!best) return hold("no-trend", `No trend is stronger than ${thresholdPct} % between the 15-minute and 1-hour averages, so hold.`);
      const cap = capOf(charter, best.symbol) ?? 0;
      const total = totalValue(portfolio, market);
      const w = weightPct(portfolio, market, best.symbol);
      const side = best.gap > 0 ? "buy" : "sell";
      const room = side === "buy" ? Math.min(((cap - w) / 100) * total, spendableCash(portfolio, market, charter)) : positionValue(portfolio, market, best.symbol);
      const size = round2(Math.min(charter.autoLimitUsd, room));
      const dir = best.gap > 0 ? "above" : "below";
      if (size < 1) return hold("no-room", `${ticker(best.symbol)}'s 15-minute average is ${pct(Math.abs(best.gap))} ${dir} its 1-hour average, but there is nothing to ${side}, so hold.`, { gapPct: round2(best.gap) });
      return {
        kind: "trade",
        side,
        symbol: best.symbol,
        notionalUsd: size,
        reason: `${ticker(best.symbol)}'s 15-minute average is ${pct(Math.abs(best.gap))} ${dir} its 1-hour average, so ${side} ${usd(size)}.`,
        rule: { id: side === "buy" ? "trend-up" : "trend-down", inputs: { gapPct: round2(best.gap), weightPct: round2(w), capPct: cap } },
      };
    },
  };
}

/** The fleet's agents, by ENS label. momentum-v2 lists after momentum is delisted and trades only on stronger trends. */
export const LAUNCH_STRATEGIES: Record<string, Strategy> = {
  "ai-bull": trendBuyer({ id: "ai-bull", summary: "Holds AI and space companies: NVIDIA, Anthropic and SpaceX.", universe: ["tNVDA", "tANT", "tSPCX"], entryPct: 1.5 }),
  fedwatch: fedwatch({ symbol: "tSPY", band: 5 }),
  momentum: momentum({ universe: ["tCOIN", "tSPY"], thresholdPct: 0.4 }),
  "momentum-v2": momentum({ id: "momentum-v2", universe: ["tCOIN", "tSPY"], thresholdPct: 0.8 }),
};
