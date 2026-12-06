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

export type Box = { x: number; y: number; width: number; height: number };
export type Point = [number, number];
export type Marks = { flag: { box: Box; pole: { x: number; y1: number; y2: number } | null } | null; floorLabel: { x: number; y: number } | null };

// The delisting flag's chip, a character of the small mono label and that label's box about its baseline, in viewBox
// units, and the air a mark keeps from a line.
const FLAG = { width: 98, height: 20 };
const CHAR = 6.3;
const LABEL = { rise: 9, drop: 3 };
const AIR = 3;
const DOT = 7;

const grown = (b: Box, by: number, across = by): Box => ({ x: b.x - across, y: b.y - by, width: b.width + 2 * across, height: b.height + 2 * by });
const overlap = (a: Box, b: Box) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

// Whether any stretch of a line lies inside a box. Touching an edge is not passing through.
export function passesThrough(line: Point[], box: Box): boolean {
  for (let i = 1; i < line.length; i++) {
    const [ax, ay] = line[i - 1];
    const dx = line[i][0] - ax;
    const dy = line[i][1] - ay;
    let enter = 0;
    let leave = 1;
    let outside = false;
    for (const [p, q] of [[-dx, ax - box.x], [dx, box.x + box.width - ax], [-dy, ay - box.y], [dy, box.y + box.height - ay]]) {
      if (p === 0) outside ||= q <= 0;
      else if (p < 0) enter = Math.max(enter, q / p);
      else leave = Math.min(leave, q / p);
    }
    if (!outside && enter < leave) return true;
  }
  return false;
}

// Where the delisting flag and the floor's label sit. The frame put the flag over the last stretch of the NAV line and
// the label in the plot's left corner, and on real data a line ran through each. Both keep the frame's place when it
// is clear; otherwise the flag goes up or down its own pole to the nearest clear height, and the label slides along
// the floor line to the first clear stretch, above it and then below it.
export function chartMarks(g: ReturnType<typeof chartGeometry>, layout: Layout, delisted: boolean, floorLabel: string | null): Marks {
  const end = g.series.nav.length - 1;
  if (end < 0) return { flag: null, floorLabel: null };
  const line = (values: number[]) => values.flatMap((v, i): Point[] => (Number.isFinite(v) ? [[g.x(i), g.performance.y(v)]] : []));
  const across = (y: number): Point[] => [[layout.left, y], [layout.right, y]];
  const nav = line(g.series.nav);
  const spy = line(g.series.spy);
  const ipo = g.performance.ipoY === null ? [] : across(g.performance.ipoY);
  const floor = g.performance.floor ? across(g.performance.floor.y) : [];
  const endX = g.x(end);
  const endY = g.performance.y(g.series.nav[end]);

  let flag: Marks["flag"] = null;
  if (delisted) {
    const bottom = layout.performance.top + layout.performance.height;
    const at = (y: number): NonNullable<Marks["flag"]> => {
      const gap = y < endY ? endY - (y + FLAG.height) : y - endY;
      const pole = gap <= 12 ? null : { x: endX, y1: y < endY ? y + FLAG.height : endY + DOT, y2: y < endY ? endY - DOT : y };
      return { box: { x: endX - FLAG.width - (pole ? 0 : 4), y, ...FLAG }, pole };
    };
    const places: NonNullable<Marks["flag"]>[] = [];
    for (let y = endY - 30; y >= 1; y -= 1) places.push(at(y));
    for (let y = endY + 10; y + FLAG.height <= bottom - 1; y += 1) places.push(at(y));
    let least = Number.POSITIVE_INFINITY;
    for (const place of places) {
      const box = grown(place.box, AIR);
      const pole: Box | null = place.pole && { x: place.pole.x - 1, y: place.pole.y1, width: 2, height: place.pole.y2 - place.pole.y1 };
      const cost =
        (passesThrough(nav, box) || (pole && passesThrough(nav, pole)) ? 100 : 0) +
        (passesThrough(spy, box) || (pole && passesThrough(spy, pole)) ? 30 : 0) +
        (passesThrough(floor, box) ? 10 : 0) +
        (passesThrough(ipo, box) ? 3 : 0) +
        Math.abs(place.box.y + FLAG.height / 2 - endY) / 1000;
      if (cost < least) [least, flag] = [cost, place];
    }
  }

  let label: Marks["floorLabel"] = null;
  if (g.performance.floor && floorLabel) {
    const width = floorLabel.length * CHAR;
    const dot: Box | null = delisted ? { x: endX - DOT, y: endY - DOT, width: 2 * DOT, height: 2 * DOT } : null;
    const pole: Box | null = flag?.pole ? { x: flag.pole.x - 1, y: flag.pole.y1, width: 2, height: flag.pole.y2 - flag.pole.y1 } : null;
    let least = Number.POSITIVE_INFINITY;
    for (const y of [g.performance.floor.y - 6, g.performance.floor.y + 14]) {
      for (let x = layout.left + 4; x === layout.left + 4 || x + width <= layout.right - 4; x += 6) {
        const box = grown({ x, y: y - LABEL.rise, width, height: LABEL.rise + LABEL.drop }, AIR, 3 * AIR);
        const cost =
          (passesThrough(nav, box) ? 100 : 0) +
          (passesThrough(spy, box) ? 100 : 0) +
          (passesThrough(ipo, box) ? 30 : 0) +
          ([flag?.box, dot, pole].some((b) => b && overlap(box, b)) ? 100 : 0);
        if (cost < least) [least, label] = [cost, { x, y }];
      }
    }
  }
  return { flag, floorLabel: label };
}
