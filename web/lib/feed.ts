import type { MarketEvent, Trade } from "./api-types";

export type FeedEvent = Extract<MarketEvent, { type: "trade" | "delisting" | "ipo" | "fleet" }>;

/** One row of the live feed: the newest snapshot of one record, and the time the row shows. */
export interface FeedItem {
  key: string;
  event: FeedEvent;
  time: string;
}

const FEED_TYPES = new Set<MarketEvent["type"]>(["trade", "delisting", "ipo", "fleet"]);
const PATH_RANK: Record<Trade["path"], number> = { auto: 0, held: 1, liquidation: 2 };

const isFeedEvent = (e: MarketEvent): e is FeedEvent => FEED_TYPES.has(e.type);
const fillKey = (t: Trade) => [t.agent, t.tx.hash, t.side, t.symbol, t.quantity, t.status].join("|");

/**
 * One trade per sale. The API can report a liquidation sale from two logs of one transaction, once as
 * `auto` and once as `liquidation`; the more specific record stays, in the list's own order.
 */
export function dedupeFills(trades: Trade[]): Trade[] {
  const kept = new Map<string, Trade>();
  for (const t of trades) {
    const had = kept.get(fillKey(t));
    if (!had || (PATH_RANK[t.path] ?? 0) > (PATH_RANK[had.path] ?? 0)) kept.set(fillKey(t), t);
  }
  return trades.filter((t) => kept.get(fillKey(t)) === t);
}

// Events that say the same thing about the same record. Every event carries its record's full current
// snapshot, so a trade arrives again on each status change and a delisting as it settles, as each holder
// redeems and when its name is removed. An IPO keeps a row per stage, so its opening and its ending stay two
// events, while the snapshots of one stage (bids moving the clearing price) are one.
function recordKey(e: FeedEvent): string {
  switch (e.type) {
    case "trade": return `trade:${e.data.id}`;
    case "delisting": return `delisting:${e.agent}:${e.data.triggeredAt}`;
    case "ipo": return `ipo:${e.data.agent}:${e.data.auction}:${e.data.status}`;
    case "fleet": return `fleet:${e.data.name}:${e.data.kind}`;
  }
}

/**
 * The live feed from /v1/events, newest first by event time. Each record shows once, at its newest snapshot
 * and time; a sale reported twice shows once; an agent listed by both its IPO and the fleet shows one
 * listing, at the earlier of the two times, since a re-index stamps the IPO's with the time it ran.
 */
export function feedItems(events: MarketEvent[], limit = 40): FeedItem[] {
  const latest = new Map<string, FeedEvent>();
  for (const e of events) {
    if (!isFeedEvent(e)) continue;
    const had = latest.get(recordKey(e));
    if (!had || e.seq > had.seq) latest.set(recordKey(e), e);
  }
  const sales = new Set(dedupeFills([...latest.values()].flatMap((e) => (e.type === "trade" ? [e.data] : []))));
  const rows = [...latest.values()].filter((e) => e.type !== "trade" || sales.has(e.data));

  const fleetListed = new Map<string, string>();
  const ipoListed = new Set<string>();
  for (const e of rows) {
    if (e.type === "fleet" && e.data.kind === "listed") fleetListed.set(e.data.name, e.time);
    if (e.type === "ipo" && e.data.status === "listed") ipoListed.add(e.data.agent);
  }
  return rows
    .filter((e) => !(e.type === "fleet" && e.data.kind === "listed" && ipoListed.has(e.data.name)))
    .map((e) => {
      const fleet = e.type === "ipo" && e.data.status === "listed" ? fleetListed.get(e.data.agent) : undefined;
      return { key: recordKey(e), event: e, time: fleet && Date.parse(fleet) < Date.parse(e.time) ? fleet : e.time };
    })
    .sort((a, b) => Date.parse(b.time) - Date.parse(a.time) || b.event.seq - a.event.seq)
    .slice(0, limit);
}
