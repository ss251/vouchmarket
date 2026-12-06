import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { History, HistoryPoint } from "@/lib/api-types";
import { PriceChart } from "./PriceChart";

const listedAt = Date.parse("2026-12-04T14:40:00Z");
const at = (minutes: number) => new Date(listedAt + minutes * 60_000).toISOString();
const point = (minutes: number, nav: number, price: number | null): HistoryPoint => ({
  time: at(minutes),
  navPerShareUsd: nav.toFixed(6),
  sharePriceUsd: price === null ? null : price.toFixed(6),
  spyIndex: (1.08 + Math.sin(minutes / 30) * 0.004).toFixed(6),
});
const history = (range: History["range"], points: HistoryPoint[]): History => ({ range, points });

// Shaped like momentum on production: 42 points of trading, then the NAV floor fires, the pool halts, and the API keeps
// returning the closed pool's NAV with no share price for another day and a half.
const trading = Array.from({ length: 42 }, (_, i) => point(i * 4, 1.0864 - i * 0.00005, 1.299999));
const delistedAt = at(41 * 4 + 2);
const afterHalt = Array.from({ length: 258 }, (_, i) => point(41 * 4 + 3 + i * 9, 1.08398, null));
const momentum = {
  histories: { all: history("all", [...trading, ...afterHalt]), "7d": history("7d", [...trading, ...afterHalt]), "1d": history("1d", afterHalt.slice(-160)) },
  ipoPrice: 1.086407,
  halted: true,
  tradingEndedAt: delistedAt,
  navFloor: 1.084234,
};
const live = Array.from({ length: 120 }, (_, i) => point(i * 10, 1.05 + i * 0.0002, 1.06 + i * 0.0003));

const render = (props: Parameters<typeof PriceChart>[0]) => renderToStaticMarkup(createElement(PriceChart, props));
const line = (html: string, stroke: RegExp) => {
  const d = [...html.matchAll(/<path d="([^"]*)"[^>]*stroke="([^"]+)"/g)].find((m) => stroke.test(m[2]))?.[1] ?? "";
  return [...d.matchAll(/[ML](-?[\d.]+),(-?[\d.]+)/g)].map((m) => Number(m[1]));
};
const priceXs = (html: string) => line(html, /^var\(--(up|down)\)$/);
const navXs = (html: string) => line(html, /^var\(--muted\)$/);
const tabs = (html: string) => [...html.matchAll(/role="tab"[^>]*>([^<]+)</g)].map((m) => m[1]);
const referenceLines = (html: string) => html.match(/<line x1="0" x2="720"/g)?.length ?? 0;

describe("PriceChart", () => {
  it("draws a delisted agent's trading history across the whole chart and ends it at the delisting", () => {
    const html = render(momentum);
    const price = priceXs(html);
    expect(price).toHaveLength(trading.length);
    expect(price[0]).toBe(0);
    expect(price.at(-1)).toBe(720);
    expect(navXs(html)).toHaveLength(trading.length);
    expect(navXs(html).at(-1)).toBe(720);
  });

  it("offers only the ranges in which the agent traded", () => {
    expect(tabs(render(momentum))).toEqual(["1W", "All"]);
  });

  it("marks the charter's NAV floor the agent fell through", () => {
    const html = render(momentum);
    expect(referenceLines(html)).toBe(2);
    expect(html).toContain("Charter NAV floor");
  });

  it("keeps the headline on what a share is worth now: the closed pool's NAV against listing NAV", () => {
    const html = render(momentum);
    expect(html.match(/text-\[40px\][^>]*>([^<]+)</)?.[1]).toBe("$1.0840");
    expect(html).toContain("−0.22%");
    expect(html).toContain("NAV since listing");
  });

  it("leaves a live agent's chart as it was: every point, no floor", () => {
    const html = render({ histories: { all: history("all", live), "1d": history("1d", live.slice(-60)) }, ipoPrice: 1.05, halted: false });
    expect(priceXs(html)).toHaveLength(live.length);
    expect(priceXs(html).at(-1)).toBe(720);
    expect(navXs(html)).toHaveLength(live.length);
    expect(tabs(html)).toEqual(["1D", "All"]);
    expect(referenceLines(html)).toBe(1);
    expect(html).not.toContain("Charter NAV floor");
  });
});
