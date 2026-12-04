import { capOf, positionValue, totalValue } from "./math.ts";
import type { Charter, Decision, Market, Portfolio } from "./types.ts";

/** The refusal codes of docs/api.md, section 2.6, that the agent can predict before it trades. */
export type RefusalCode =
  | "over_limit"
  | "daily_limit"
  | "asset_not_allowed"
  | "weight_cap"
  | "price_stale"
  | "charter_expired";

export type Routing = { path: "auto" } | { path: "held" } | { path: "refused"; code: RefusalCode; message: string };

/**
 * What the charter will do with a trade: settle it at once, hold it for the sponsor, or refuse it.
 * The settlement contract is the authority; this mirrors it so the runner sends what will pass and
 * can label a deliberate refusal before the chain proves it.
 */
export function route(d: Decision, market: Market, portfolio: Portfolio, charter: Charter): Routing {
  const refuse = (code: RefusalCode, message: string): Routing => ({ path: "refused", code, message });
  if (market.now >= charter.expiresAt) return refuse("charter_expired", "The charter has expired.");
  const cap = capOf(charter, d.symbol);
  if (cap === undefined) return refuse("asset_not_allowed", `The charter does not allow ${d.symbol}.`);
  const q = market.quotes[d.symbol];
  if (!q || q.stale) return refuse("price_stale", `The reporter's ${d.symbol} price is stale.`);
  if (charter.spentTodayUsd + d.notionalUsd > charter.dailyLimitUsd)
    return refuse("daily_limit", `This trade would take today's trading past the ${charter.dailyLimitUsd} USDC daily limit.`);
  if (d.side === "buy") {
    const total = totalValue(portfolio, market);
    const after = ((positionValue(portfolio, market, d.symbol) + d.notionalUsd) / total) * 100;
    if (after > cap + 0.01) return refuse("weight_cap", `${d.symbol} would be ${after.toFixed(1)} % of the portfolio, over its ${cap} % cap.`);
  }
  if (d.notionalUsd > charter.autoLimitUsd) return { path: "held" };
  return { path: "auto" };
}
