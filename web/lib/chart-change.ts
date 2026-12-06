export type ChangeBasis = "share price" | "NAV";

// The change beside an agent's chart, measured within one series: the share price against its first quote, or NAV
// against its first value when the pool has no price at that point (a halted or closed pool).
export function changeSinceStart(price: number[], nav: number[], i: number): { pct: number; basis: ChangeBasis } | null {
  const basis: ChangeBasis = Number.isFinite(price[i]) ? "share price" : "NAV";
  const series = basis === "share price" ? price : nav;
  const start = series.find((v) => Number.isFinite(v) && v > 0);
  const end = series[i];
  if (start === undefined || !Number.isFinite(end)) return null;
  return { pct: (end / start - 1) * 100, basis };
}

export function changeLabel(basis: ChangeBasis, range: "1h" | "1d" | "7d" | "all", rangeLabel: string): string {
  return range === "all" ? `${basis} since listing` : `${basis}, past ${rangeLabel}`;
}
