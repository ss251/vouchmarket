import type { History, HistoryPoint } from "@/lib/api-types";
import { fmtPrice } from "@/lib/format";

export type Range = History["range"];
export const RANGE_LABELS: Record<Range, string> = { "1h": "1H", "1d": "1D", "7d": "1W", all: "All" };
const RANGES = Object.keys(RANGE_LABELS) as Range[];

export type Layout = { width: number; height: number; left: number; right: number; performance: Panel; market: Panel; split: number; divider: number; axis: number; axisTicks: 2 | 3 };

// The Juice frame's drawing in viewBox units: two panels on one time axis, each with its scale in the right gutter.
export const CHART: Layout = {
  width: 760,
  height: 350,
  left: 8,
  right: 702,
  performance: { top: 14, height: 185 },
  market: { top: 228, height: 92 },
  split: 206,
  divider: 212,
  axis: 342,
  axisTicks: 3,
};

// The same two panels for a phone. The frame scaled the wide drawing down to fit, which left every label about four
// pixels tall. This one is laid out in fewer units and is taller in proportion, so its text is read at its own size,
// and it dates only the two ends of the axis.
export const CHART_NARROW: Layout = {
  width: 320,
  height: 300,
  left: 6,
  right: 268,
  performance: { top: 14, height: 150 },
  market: { top: 193, height: 76 },
  split: 171,
  divider: 177,
  axis: 291,
  axisTicks: 2,
};

// A scale label's box in viewBox units. A tick closer than this to the floor's own label would touch it, so it is dropped.
const LABEL_HEIGHT = 14;

export type Series = { price: number[]; nav: number[]; spy: number[] };
export type Tick = { value: number; y: number; label: string };
type Panel = { top: number; height: number };
type Scale = { min: number; max: number; flat: boolean };

// The history API keeps returning NAV-only points after a halt. Drawing them squeezed a delisted agent's whole trading
// life into the chart's left edge (SAI-886), so every range is cut at the moment trading ended.
export function tradedWindow(points: HistoryPoint[], tradingEndedAt: string | null): HistoryPoint[] {
  if (!tradingEndedAt) return points;
  const end = Date.parse(tradingEndedAt);
  return points.filter((p) => Date.parse(p.time) <= end);
}

export function tradedWindows(histories: Partial<Record<Range, History>>, tradingEndedAt: string | null): Record<Range, HistoryPoint[]> {
  return Object.fromEntries(RANGES.map((r) => [r, tradedWindow(histories[r]?.points ?? [], tradingEndedAt)])) as Record<Range, HistoryPoint[]>;
}

export function offeredRanges(windows: Record<Range, HistoryPoint[]>): Range[] {
  return RANGES.filter((r) => windows[r].length > 1);
}

export function defaultRange(ranges: Range[]): Range | undefined {
  return ranges.includes("all") ? "all" : ranges[0];
}

export function seriesOf(points: HistoryPoint[]): Series {
  return {
    price: points.map((p) => (p.sharePriceUsd === null ? Number.NaN : Number(p.sharePriceUsd))),
    nav: points.map((p) => Number(p.navPerShareUsd)),
    spy: points.map((p) => Number(p.spyIndex)),
  };
}

export function lastFinite(values: number[]): number {
  return values.findLastIndex(Number.isFinite);
}

// A panel is zoomed to its own values: `pad` of their spread on each side, and never less than `floor` of their level, so
// a flat series sits mid-panel and a move in the sixth decimal is not drawn as a cliff.
function scaleOf(values: number[], pad: number, floor: number): Scale | null {
  const finite = values.filter(Number.isFinite);
  if (finite.length === 0) return null;
  const lo = Math.min(...finite);
  const hi = Math.max(...finite);
  const margin = Math.max((hi - lo) * pad, (Math.abs(hi + lo) / 2) * floor, 1e-9);
  return { min: lo - margin, max: hi + margin, flat: hi === lo };
}

const yIn = (panel: Panel, scale: Scale | null) => (v: number) => (scale ? panel.top + (1 - (v - scale.min) / (scale.max - scale.min)) * panel.height : panel.top + panel.height / 2);
const at = (x: number, y: number) => `${x.toFixed(1)},${y.toFixed(1)}`;

// A line through the finite values. A gap (a halted pool has no share price) lifts the pen.
export function linePath(values: number[], x: (i: number) => number, y: (v: number) => number): string {
  let d = "";
  values.forEach((v, i) => {
    if (Number.isFinite(v)) d += `${i === 0 || !Number.isFinite(values[i - 1]) ? "M" : "L"}${at(x(i), y(v))}`;
  });
  return d;
}

// The share price holds until the next observation and then jumps, so it is drawn as steps, never as a slope.
export function steppedPath(values: number[], x: (i: number) => number, y: (v: number) => number): string {
  let d = "";
  values.forEach((v, i) => {
    if (!Number.isFinite(v)) return;
    const prev = values[i - 1];
    d += i === 0 || !Number.isFinite(prev) ? `M${at(x(i), y(v))}` : `L${at(x(i), y(prev))}L${at(x(i), y(v))}`;
  });
  return d;
}

export function xAt(i: number, count: number, layout: Layout = CHART): number {
  return layout.left + (i / Math.max(1, count - 1)) * (layout.right - layout.left);
}

export function nearestIndex(x: number, count: number, layout: Layout = CHART): number {
  const t = (Math.min(layout.right, Math.max(layout.left, x)) - layout.left) / (layout.right - layout.left);
  return Math.round(t * Math.max(0, count - 1));
}

export function chartGeometry(points: HistoryPoint[], ipoPrice: number | null, navFloor: number | null, layout: Layout = CHART) {
  const series = seriesOf(points);
  const x = (i: number) => xAt(i, points.length, layout);
  const last = points.length - 1;
  const tick = (y: (v: number) => number) => (value: number): Tick => ({ value, y: y(value), label: fmtPrice(value) });

  const perf = scaleOf([...series.nav, ...series.spy, ...(ipoPrice ? [ipoPrice] : []), ...(navFloor ? [navFloor] : [])], 0.08, 0.0002);
  const perfY = yIn(layout.performance, perf);
  const floor = navFloor ? tick(perfY)(navFloor) : null;
  const perfTicks = perf ? [perf.max, (perf.max + perf.min) / 2, perf.min].map(tick(perfY)).filter((t) => !floor || Math.abs(t.y - floor.y) >= LABEL_HEIGHT) : [];

  const market = scaleOf(series.price, 0.095, 0.005);
  const marketY = yIn(layout.market, market);
  const marketTicks = market ? (market.flat ? [(market.max + market.min) / 2] : [market.max, market.min]).map(tick(marketY)) : [];

  return {
    series,
    x,
    performance: { y: perfY, ticks: perfTicks, nav: linePath(series.nav, x, perfY), spy: linePath(series.spy, x, perfY), ipoY: ipoPrice ? perfY(ipoPrice) : null, floor },
    market: { y: marketY, ticks: marketTicks, price: steppedPath(series.price, x, marketY), priced: series.price.filter(Number.isFinite).length, end: lastFinite(series.price) },
    axis: [...new Set(layout.axisTicks === 2 ? [0, last] : [0, Math.floor(points.length / 2), last])],
  };
}
