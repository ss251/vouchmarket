import { describe, expect, it } from "vitest";
import { DELISTED_AT, IPO_PRICE, NAV_FLOOR, afterHalt, livePoints, momentum, traded } from "./chart-fixtures";
import { CHART, CHART_NARROW, chartGeometry, chartMarks, defaultRange, lastFinite, linePath, nearestIndex, offeredRanges, passesThrough, seriesOf, steppedPath, tradedWindow, tradedWindows, xAt, type Box, type Layout, type Point } from "./chart-window";

const vertices = (d: string) => [...d.matchAll(/([ML])(-?[\d.]+),(-?[\d.]+)/g)].map((m) => ({ cmd: m[1], x: Number(m[2]), y: Number(m[3]) }));
const all = momentum.histories.all.points;

describe("tradedWindow", () => {
  it("keeps only the points at or before the moment trading ended", () => {
    const window = tradedWindow(all, DELISTED_AT);
    expect(all).toHaveLength(300);
    expect(window).toHaveLength(42);
    expect(window.every((p) => p.sharePriceUsd !== null)).toBe(true);
    expect(window.at(-1)).toBe(traded.at(-1));
  });

  it("keeps a point stamped at the very moment trading ended", () => {
    expect(tradedWindow(all, traded[41].time)).toHaveLength(42);
    expect(tradedWindow(all, traded[40].time)).toHaveLength(41);
  });

  it("returns every point of an agent that is still trading", () => {
    expect(tradedWindow(livePoints, null)).toBe(livePoints);
  });
});

describe("offeredRanges", () => {
  it("offers a delisted agent only the ranges in which it traded, and opens on All", () => {
    const ranges = offeredRanges(tradedWindows(momentum.histories, DELISTED_AT));
    expect(ranges).toEqual(["7d", "all"]);
    expect(defaultRange(ranges)).toBe("all");
  });

  it("does not offer a range with a single point left", () => {
    const windows = tradedWindows({ "1d": { range: "1d", points: [...traded.slice(-1), ...afterHalt] }, "7d": momentum.histories["7d"] }, DELISTED_AT);
    expect(windows["1d"]).toHaveLength(1);
    expect(offeredRanges(windows)).toEqual(["7d"]);
    expect(defaultRange(offeredRanges(windows))).toBe("7d");
  });

  it("offers nothing before the share pool opens", () => {
    expect(offeredRanges(tradedWindows({}, null))).toEqual([]);
    expect(defaultRange([])).toBeUndefined();
  });
});

describe("chartGeometry: the performance panel", () => {
  const g = chartGeometry(tradedWindow(all, DELISTED_AT), IPO_PRICE, NAV_FLOOR);
  const { top, height } = CHART.performance;

  it("zooms to its own values, so the charter floor is not crushed into the IPO line", () => {
    expect(g.performance.floor!.y - g.performance.ipoY!).toBeGreaterThan(height * 0.2);
  });

  it("keeps every drawn value inside the panel", () => {
    const ys = [...vertices(g.performance.nav), ...vertices(g.performance.spy)].map((v) => v.y);
    expect(Math.min(...ys, g.performance.ipoY!)).toBeGreaterThanOrEqual(top);
    expect(Math.max(...ys, g.performance.floor!.y)).toBeLessThanOrEqual(top + height);
  });

  it("labels its scale at the top, middle and bottom, and gives the floor its own label", () => {
    const live = chartGeometry(livePoints, 1.124999, null);
    expect(live.performance.ticks.map((t) => Number(t.y.toFixed(3)))).toEqual([top, top + height / 2, top + height]);
    expect(live.performance.ticks.every((t) => /^\d\.\d{4}$/.test(t.label))).toBe(true);
    expect(live.performance.floor).toBeNull();
    expect(g.performance.floor!.label).toBe("1.0842");
    expect(g.performance.ticks.every((t) => Math.abs(t.y - g.performance.floor!.y) >= 12)).toBe(true);
  });

  it("is scaled by the traded window alone, not by what the closed pool did afterwards", () => {
    const uncut = chartGeometry(all, IPO_PRICE, NAV_FLOOR);
    expect(uncut.performance.floor!.y - uncut.performance.ipoY!).toBeLessThan(g.performance.floor!.y - g.performance.ipoY!);
  });

  it("draws NAV and the S&P 500 through every point, ending at the right edge", () => {
    for (const d of [g.performance.nav, g.performance.spy]) {
      expect(vertices(d)).toHaveLength(42);
      expect(vertices(d)[0].x).toBe(CHART.left);
      expect(vertices(d).at(-1)!.x).toBe(CHART.right);
    }
  });
});

describe("chartGeometry: the market panel", () => {
  const { top, height } = CHART.market;

  it("puts a share price that never moved mid-panel with a single label", () => {
    const g = chartGeometry(tradedWindow(all, DELISTED_AT), IPO_PRICE, NAV_FLOOR);
    expect(g.market.ticks).toHaveLength(1);
    expect(g.market.ticks[0].label).toBe("1.3000");
    expect(g.market.ticks[0].y).toBeCloseTo(top + height / 2, 6);
    expect(new Set(vertices(g.market.price).map((v) => v.y))).toEqual(new Set([top + height / 2]));
    expect(g.market.priced).toBe(42);
    expect(g.market.end).toBe(41);
  });

  it("scales a moving share price on its own, apart from NAV, and labels both ends", () => {
    const g = chartGeometry(livePoints, 1.124999, null);
    expect(g.market.ticks.map((t) => t.y)).toEqual([top, top + height]);
    expect(Number(g.market.ticks[0].label)).toBeGreaterThan(1.33693);
    expect(Number(g.market.ticks[1].label)).toBeLessThan(1.17839);
    const ys = vertices(g.market.price).map((v) => v.y);
    expect(Math.min(...ys)).toBeGreaterThan(top);
    expect(Math.max(...ys)).toBeLessThan(top + height);
    expect(g.market.priced).toBe(300);
  });

  it("draws nothing, and does not break, when the window has no share price at all", () => {
    const g = chartGeometry(afterHalt.slice(0, 5), IPO_PRICE, null);
    expect(g.market.price).toBe("");
    expect(g.market.ticks).toEqual([]);
    expect(g.market.priced).toBe(0);
    expect(g.market.end).toBe(-1);
    expect(g.market.y(1.3)).toBe(top + height / 2);
  });

  it("marks the time axis at its start, middle and end, once each", () => {
    expect(chartGeometry(livePoints, null, null).axis).toEqual([0, 150, 299]);
    expect(chartGeometry(livePoints.slice(0, 2), null, null).axis).toEqual([0, 1]);
  });
});

describe("steppedPath", () => {
  const x = (i: number) => i * 10;
  const y = (v: number) => 100 - v;

  it("holds each price until the next observation, then jumps", () => {
    expect(steppedPath([10, 10, 30], x, y)).toBe("M0.0,90.0L10.0,90.0L10.0,90.0L20.0,90.0L20.0,70.0");
  });

  it("lifts the pen where the pool had no price", () => {
    const d = steppedPath([10, Number.NaN, Number.NaN, 30, 40], x, y);
    expect(d).toBe("M0.0,90.0M30.0,70.0L40.0,70.0L40.0,60.0");
    expect(vertices(d).filter((v) => v.cmd === "M")).toHaveLength(2);
  });

  it("starts at the first quote when the series opens before the pool does", () => {
    expect(steppedPath([Number.NaN, 10, 20], x, y)).toBe("M10.0,90.0L20.0,90.0L20.0,80.0");
  });
});

describe("linePath", () => {
  const x = (i: number) => i * 10;
  const y = (v: number) => 100 - v;

  it("joins neighbouring values and breaks at a gap", () => {
    expect(linePath([10, 20, Number.NaN, 40, 50], x, y)).toBe("M0.0,90.0L10.0,80.0M30.0,60.0L40.0,50.0");
  });

  it("is empty for a series with no values", () => {
    expect(linePath([Number.NaN, Number.NaN], x, y)).toBe("");
  });
});

describe("nearestIndex", () => {
  it("maps a pointer x to the nearest point", () => {
    expect(nearestIndex(xAt(0, 300), 300)).toBe(0);
    expect(nearestIndex(xAt(137, 300), 300)).toBe(137);
    expect(nearestIndex(xAt(137, 300) + 1, 300)).toBe(137);
    expect(nearestIndex(xAt(137, 300) + 1.3, 300)).toBe(138);
    expect(nearestIndex(xAt(299, 300), 300)).toBe(299);
  });

  it("clamps a pointer over the scale gutter or left of the plot", () => {
    expect(nearestIndex(CHART.width, 42)).toBe(41);
    expect(nearestIndex(0, 42)).toBe(0);
    expect(nearestIndex(-50, 42)).toBe(0);
  });

  it("has one answer for a single point", () => {
    expect(nearestIndex(400, 1)).toBe(0);
    expect(xAt(0, 1)).toBe(CHART.left);
  });
});

describe("seriesOf", () => {
  it("reads a missing share price as a gap, never as zero", () => {
    const s = seriesOf([traded[41], afterHalt[0]]);
    expect(s.price[0]).toBe(1.299999);
    expect(Number.isNaN(s.price[1])).toBe(true);
    expect(s.nav).toEqual([1.084228, 1.08398]);
    expect(lastFinite(s.price)).toBe(0);
    expect(lastFinite([Number.NaN])).toBe(-1);
  });
});

describe("the narrow layout", () => {
  const narrow = chartGeometry(traded, IPO_PRICE, NAV_FLOOR, CHART_NARROW);

  it("spans its own width and keeps every mark inside its own panels", () => {
    expect(narrow.x(0)).toBe(CHART_NARROW.left);
    expect(narrow.x(traded.length - 1)).toBe(CHART_NARROW.right);
    const { top, height } = CHART_NARROW.performance;
    for (const { y } of [...vertices(narrow.performance.nav), ...vertices(narrow.performance.spy), ...narrow.performance.ticks, narrow.performance.floor!]) {
      expect(y).toBeGreaterThanOrEqual(top);
      expect(y).toBeLessThanOrEqual(top + height);
    }
    for (const { y } of vertices(narrow.market.price)) {
      expect(y).toBeGreaterThanOrEqual(CHART_NARROW.market.top);
      expect(y).toBeLessThanOrEqual(CHART_NARROW.market.top + CHART_NARROW.market.height);
    }
  });

  it("dates the two ends of its axis, where the wide layout also dates the middle", () => {
    expect(narrow.axis).toEqual([0, traded.length - 1]);
    expect(chartGeometry(traded, IPO_PRICE, NAV_FLOOR).axis).toEqual([0, 21, traded.length - 1]);
  });

  it("finds the point under a pointer in its own units", () => {
    expect(nearestIndex(CHART_NARROW.left, 42, CHART_NARROW)).toBe(0);
    expect(nearestIndex(CHART_NARROW.right, 42, CHART_NARROW)).toBe(41);
    expect(nearestIndex(CHART_NARROW.width, 42, CHART_NARROW)).toBe(41);
    expect(nearestIndex((CHART_NARROW.left + CHART_NARROW.right) / 2, 41, CHART_NARROW)).toBe(20);
    expect(xAt(41, 42, CHART_NARROW)).toBe(CHART_NARROW.right);
  });

  it("drops a tick whose label would touch the floor's own label, and keeps one that clears it", () => {
    // NAV and the index run from 1.00 to 1.10, so the scale is 0.992 to 1.108 and the middle tick sits at y 89 of the
    // narrow panel. A floor 13 units under it would print over it; one 15 units under it has room.
    const run = [{ ...traded[0], navPerShareUsd: "1", spyIndex: "1" }, { ...traded[1], navPerShareUsd: "1.1", spyIndex: "1.1" }];
    const touching = chartGeometry(run, null, 1.039947, CHART_NARROW).performance;
    expect(touching.floor!.y).toBeCloseTo(102, 1);
    expect(touching.ticks.map((t) => t.label)).toEqual(["1.1080", "0.9920"]);
    const clear = chartGeometry(run, null, 1.0384, CHART_NARROW).performance;
    expect(clear.floor!.y).toBeCloseTo(104, 1);
    expect(clear.ticks.map((t) => t.label)).toEqual(["1.1080", "1.0500", "0.9920"]);
  });

  it("leaves the wide layout as the default", () => {
    expect(chartGeometry(traded, IPO_PRICE, NAV_FLOOR).x(traded.length - 1)).toBe(CHART.right);
  });
});

describe("passesThrough", () => {
  const box: Box = { x: 10, y: 10, width: 20, height: 10 };

  it("sees a line that crosses a box, ends inside it or lies within it", () => {
    expect(passesThrough([[0, 15], [40, 15]], box)).toBe(true);
    expect(passesThrough([[0, 0], [20, 15]], box)).toBe(true);
    expect(passesThrough([[12, 12], [14, 18]], box)).toBe(true);
    expect(passesThrough([[0, 0], [5, 5], [40, 25]], box)).toBe(true);
  });

  it("does not count a line that misses the box, stops short of it or only runs along its edge", () => {
    expect(passesThrough([[0, 0], [40, 5]], box)).toBe(false);
    expect(passesThrough([[0, 15], [9, 15]], box)).toBe(false);
    expect(passesThrough([[0, 10], [40, 10]], box)).toBe(false);
    expect(passesThrough([[30, 0], [30, 40]], box)).toBe(false);
    expect(passesThrough([[15, 15]], box)).toBe(false);
  });
});

describe("chartMarks", () => {
  const lines = (g: ReturnType<typeof chartGeometry>): Point[][] => [g.series.nav, g.series.spy].map((s) => s.map((v, i): Point => [g.x(i), g.performance.y(v)]));
  const labelBox = (at: { x: number; y: number }, text: string): Box => ({ x: at.x, y: at.y - 9, width: text.length * 6.3, height: 12 });
  const cases: [string, Layout, string][] = [["wide", CHART, "CHARTER FLOOR 1.084234"], ["narrow", CHART_NARROW, "CHARTER FLOOR"]];
  const run = (nav: number[], spy: number[]) => nav.map((v, i) => ({ ...traded[i], navPerShareUsd: String(v), spyIndex: String(spy[i]) }));

  it.each(cases)("puts the delisting flag where neither line runs behind it, inside the %s panel", (_, layout, text) => {
    const g = chartGeometry(traded, IPO_PRICE, NAV_FLOOR, layout);
    const { flag } = chartMarks(g, layout, true, text);
    expect(flag).not.toBeNull();
    for (const line of lines(g)) expect(passesThrough(line, flag!.box)).toBe(false);
    expect(flag!.box.y).toBeGreaterThanOrEqual(0);
    expect(flag!.box.y + flag!.box.height).toBeLessThanOrEqual(layout.performance.top + layout.performance.height);
    expect(flag!.box.x + flag!.box.width).toBeLessThanOrEqual(layout.right);
  });

  it.each(cases)("gives the floor's label a stretch of the floor line that no line crosses, in the %s plot", (_, layout, text) => {
    const g = chartGeometry(traded, IPO_PRICE, NAV_FLOOR, layout);
    const { flag, floorLabel } = chartMarks(g, layout, true, text);
    expect(floorLabel).not.toBeNull();
    const box = labelBox(floorLabel!, text);
    for (const line of lines(g)) expect(passesThrough(line, box)).toBe(false);
    expect(box.x).toBeGreaterThanOrEqual(layout.left);
    expect(box.x + box.width).toBeLessThanOrEqual(layout.right);
    expect(box.x + box.width < flag!.box.x || box.y + box.height < flag!.box.y || box.y > flag!.box.y + flag!.box.height).toBe(true);
  });

  it("keeps the frame's places when nothing runs through them", () => {
    // NAV ends on a gentle rise in the middle of the panel, the index far below it and the floor between the two.
    const g = chartGeometry(run([1, 1, 1, 1, 1, 1, 1, 1, 1.001, 1.002, 1.003, 1.004], Array(12).fill(0.9)), 1.1, 0.95);
    const end = { x: g.x(11), y: g.performance.y(1.004) };
    const { flag, floorLabel } = chartMarks(g, CHART, true, "CHARTER FLOOR 0.95");
    expect(flag).toEqual({ box: { x: end.x - 102, y: end.y - 30, width: 98, height: 20 }, pole: null });
    expect(floorLabel).toEqual({ x: CHART.left + 4, y: g.performance.floor!.y - 6 });
  });

  it("raises the flag clear of a NAV line that falls to the dot, and joins the two by a pole", () => {
    // NAV holds the IPO price and slides to the floor over the last third; the index runs just under the floor, so
    // there is no room below the dot either.
    const g = chartGeometry(run([1.0864, 1.0864, 1.0864, 1.0864, 1.0864, 1.0864, 1.0864, 1.0864, 1.086, 1.0855, 1.085, 1.0842], Array(12).fill(1.0839)), 1.0864, 1.0842);
    const end = { x: g.x(11), y: g.performance.y(1.0842) };
    const { flag } = chartMarks(g, CHART, true, "CHARTER FLOOR 1.0842");
    expect(flag!.box.y + flag!.box.height).toBeLessThan(end.y - 30);
    expect(flag!.box.x + flag!.box.width).toBe(end.x);
    expect(flag!.pole).toEqual({ x: end.x, y1: flag!.box.y + flag!.box.height, y2: end.y - 7 });
    for (const line of lines(g)) expect(passesThrough(line, flag!.box)).toBe(false);
  });

  it("lifts the flag over the IPO line when the fall comes at the very end", () => {
    // Production's shape on 4 Dec: NAV still near the IPO price one point before the delisting.
    const g = chartGeometry(run([1.0864, 1.0864, 1.0864, 1.0864, 1.0864, 1.0864, 1.0864, 1.0864, 1.0864, 1.0864, 1.0862, 1.0842], Array(12).fill(1.0839)), 1.0864, 1.0842);
    const { flag } = chartMarks(g, CHART, true, "CHARTER FLOOR 1.0842");
    expect(flag!.box.y + flag!.box.height).toBeLessThan(g.performance.ipoY!);
    expect(flag!.box.y).toBeGreaterThan(0);
    expect(flag!.pole).not.toBeNull();
    for (const line of lines(g)) expect(passesThrough(line, flag!.box)).toBe(false);
  });

  it("marks nothing on an agent that is still trading and has no floor", () => {
    expect(chartMarks(chartGeometry(livePoints, 1.124999, null), CHART, false, null)).toEqual({ flag: null, floorLabel: null });
    expect(chartMarks(chartGeometry([], null, null), CHART, true, "CHARTER FLOOR")).toEqual({ flag: null, floorLabel: null });
  });
});
