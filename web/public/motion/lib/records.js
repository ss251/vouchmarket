// One trade per sale. The API can report a liquidation sale from two logs of one transaction, once as
// "auto" and once as "liquidation"; the more specific record stays, in the list's own order. The same rule
// as the dashboard's web/lib/feed.ts.
const RANK = { auto: 0, held: 1, liquidation: 2 };
const fillKey = (t) => [t.agent, t.tx?.hash ?? t.id, t.side, t.symbol, t.quantity, t.status].join("|");

export function dedupeFills(trades) {
  const kept = new Map();
  for (const t of trades) {
    const had = kept.get(fillKey(t));
    if (!had || (RANK[t.path] ?? 0) > (RANK[had.path] ?? 0)) kept.set(fillKey(t), t);
  }
  return trades.filter((t) => kept.get(fillKey(t)) === t);
}
