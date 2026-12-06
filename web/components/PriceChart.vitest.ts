import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { afterHalt, history, live, livePoints, momentum, traded } from "@/lib/chart-fixtures";
import { CHART, CHART_NARROW } from "@/lib/chart-window";
import { PriceChart } from "./PriceChart";

const render = (props: Parameters<typeof PriceChart>[0]) => renderToStaticMarkup(createElement(PriceChart, props));

// Everything below is read through data-testid hooks, roles and labels: never through a class, a colour or a size.
const hooks = (html: string, id: string) => [...html.matchAll(new RegExp(`<[a-z]+\\b[^>]*data-testid="${id}"[^>]*>([^<]*)`, "g"))].map((m) => ({ tag: m[0], text: m[1] }));
const hook = (html: string, id: string) => {
  const found = hooks(html, id);
  expect(found, `one ${id}`).toHaveLength(1);
  return found[0];
};
const attr = (tag: string, name: string) => tag.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1];
const xs = (tag: string) => [...(attr(tag, "d") ?? "").matchAll(/[ML](-?[\d.]+),/g)].map((m) => Number(m[1]));
const tabs = (html: string) => hooks(html, "chart-tab").map((t) => t.text);
// The chart is drawn twice from the same functions, wide and narrow, and CSS shows the one that fits its width. Every
// block but the last reads the wide drawing, the frame's own.
const drawings = (html: string) => html.split(/<div[^>]*data-testid="chart-drawing(?:-narrow)?"/).slice(1);
const panels = (html: string, drawing = 0) => (drawings(html)[drawing] ?? "").split("<svg").slice(1);
const visibleText = (html: string) => html.replace(/<script[\s\S]*?<\/script>/g, "").replace(/<[^>]+>/g, " ");

describe("PriceChart, a delisted agent (momentum)", () => {
  const html = render(momentum);

  it("draws the trading history across the whole chart and ends every line at the delisting", () => {
    for (const id of ["price-line", "nav-line", "spy-line"]) {
      const { tag } = hook(html, id);
      expect(attr(tag, "data-points"), id).toBe(String(traded.length));
      expect(xs(tag)[0], id).toBe(CHART.left);
      expect(xs(tag).at(-1), id).toBe(CHART.right);
    }
    expect(xs(hook(html, "nav-line").tag)).toHaveLength(traded.length);
    expect(xs(hook(html, "price-line").tag)).toHaveLength(traded.length * 2 - 1);
  });

  it("offers only the ranges in which the agent traded, and opens on All", () => {
    expect(tabs(html)).toEqual(["1W", "All"]);
    expect(hooks(html, "chart-tab").map((t) => attr(t.tag, "aria-selected"))).toEqual(["false", "true"]);
  });

  it("marks the charter's NAV floor the agent fell through, on the chart and in the legend", () => {
    expect(hooks(html, "floor-line")).toHaveLength(1);
    expect(hook(html, "floor-legend").tag).toBeDefined();
    expect(visibleText(html)).toContain("Charter NAV floor (1.084234)");
    expect(visibleText(html)).toContain("CHARTER FLOOR 1.084234");
  });

  it("keeps the floor visibly apart from the IPO line instead of crushing them into one", () => {
    const floor = Number(attr(hook(html, "floor-line").tag, "y1"));
    const ipo = Number(attr(hook(html, "ipo-line").tag, "y1"));
    expect(floor - ipo).toBeGreaterThanOrEqual(CHART.performance.height * 0.2);
    expect(floor).toBeLessThanOrEqual(CHART.performance.top + CHART.performance.height);
  });

  it("keeps the headline on what a share is worth now: the closed pool's NAV against listing NAV", () => {
    expect(hook(html, "chart-headline").text).toBe("1.0840 USDC");
    expect(hook(html, "chart-change").text).toBe("−0.22% NAV since listing");
    expect(visibleText(html)).not.toContain("premium");
  });

  it("says the pool is halted and when the agent was delisted", () => {
    expect(html).toMatch(/data-testid="halted-chip"[\s\S]*?Share pool halted/);
    expect(html).toMatch(/data-testid="delisted-marker"[\s\S]*?Delisted 17:22/);
  });

  it("describes the traded window, not the days after it", () => {
    expect(visibleText(html)).toContain("4 Dec 14:40 – 4 Dec 17:21 UTC · Hover chart to inspect");
  });

  it("keeps the hovered point's readout out of sight and out of the screen reader until a point is hovered", () => {
    expect(hook(html, "chart-readout").tag).not.toContain("aria-live");
    const point = hook(html, "chart-readout-point").tag;
    expect(attr(point, "aria-hidden")).toBe("true");
    expect(html).toMatch(/data-testid="chart-readout-point"[^>]*>\s*<span>4 Dec 17:21 UTC<\/span>/);
  });
});

describe("PriceChart, a live agent (ai-bull)", () => {
  const html = render(live);

  it("draws every point, with no floor, no halt and no delisting", () => {
    for (const id of ["price-line", "nav-line", "spy-line"]) {
      const { tag } = hook(html, id);
      expect(attr(tag, "data-points"), id).toBe(String(livePoints.length));
      expect(xs(tag).at(-1), id).toBe(CHART.right);
    }
    expect(xs(hook(html, "nav-line").tag)).toHaveLength(livePoints.length);
    expect(tabs(html)).toEqual(["1D", "All"]);
    expect(hooks(html, "ipo-line")).toHaveLength(1);
    expect(hooks(html, "floor-line")).toHaveLength(0);
    expect(hooks(html, "floor-legend")).toHaveLength(0);
    expect(hooks(html, "halted-chip")).toHaveLength(0);
    expect(hooks(html, "delisted-marker")).toHaveLength(0);
    expect(visibleText(html)).not.toContain("Charter NAV floor");
  });

  it("heads the chart with the share price, its change since the first quote, NAV and the premium", () => {
    expect(hook(html, "chart-headline").text).toBe("1.3369 USDC");
    expect(hook(html, "chart-change").text).toBe("+13.45% share price since listing");
    expect(visibleText(html)).toMatch(/NAV\s+1\.\d{4}\s+·\s+\+\d+\.\d{2}% premium/);
    expect(visibleText(html)).toContain("IPO price (1.1250)");
  });

  it("writes no dollar sign: figures are bare or carry USDC, as the frame has them", () => {
    expect(visibleText(html)).not.toContain("$");
    expect(visibleText(render(momentum))).not.toContain("$");
  });

  it("draws two panels, each an image with its own label and its own scale", () => {
    const [performance, market] = panels(html);
    expect(panels(html)).toHaveLength(2);
    expect(attr(performance, "role")).toBe("img");
    expect(attr(performance, "aria-label")).toMatch(/^NAV per share against the S&amp;P 500 from the same start/);
    expect(performance).toContain('data-testid="nav-line"');
    expect(performance).not.toContain('data-testid="price-line"');
    expect(attr(market, "role")).toBe("img");
    expect(attr(market, "aria-label")).toMatch(/^Share price as a stepped line on its own scale.* It ends at 1\.3369 USDC\./);
    expect(market).toContain('data-testid="price-line"');
    const scale = (svg: string) => [...svg.matchAll(/<text[^>]*>(\d+\.\d{4})<\/text>/g)].map((m) => Number(m[1]));
    expect(scale(performance)).toHaveLength(3);
    expect(scale(market)).toHaveLength(2);
    expect(Math.min(...scale(market))).toBeGreaterThan(Math.max(...scale(performance)));
  });

  it("is a real tablist: one selected tab in the tab order, tied to the chart it switches", () => {
    expect(html).toMatch(/role="tablist" aria-label="Chart range"/);
    const all = hooks(html, "chart-tab");
    expect(all.map((t) => attr(t.tag, "role"))).toEqual(["tab", "tab"]);
    expect(all.map((t) => attr(t.tag, "tabindex"))).toEqual(["-1", "0"]);
    const panel = html.match(/<div[^>]*role="tabpanel"[^>]*>/)?.[0] ?? "";
    expect(attr(panel, "id")).toBe(attr(all[1].tag, "aria-controls"));
    expect(attr(panel, "aria-labelledby")).toBe(attr(all[1].tag, "id"));
  });

  it("is complete as served: final figures, no line waiting on a script", () => {
    expect(hook(html, "chart-headline").text).not.toMatch(/^0\./);
    expect(attr(hook(html, "price-line").tag, "style")).toBeUndefined();
    expect(attr(hook(html, "nav-line").tag, "style")).toBeUndefined();
  });

  it("takes the agent's colour as its accent, lime unless told otherwise", () => {
    expect(html).toMatch(/<section[^>]*style="--vm-chart-accent:var\(--lime\)"/);
    expect(render({ ...live, accent: "var(--red-refusal)" })).toMatch(/<section[^>]*style="--vm-chart-accent:var\(--red-refusal\)"/);
  });
});

describe("PriceChart, edge cases", () => {
  const empty = "The chart starts once the share pool opens.";

  it("says the chart has not started when there is nothing to draw", () => {
    for (const html of [render({ histories: {}, ipoPrice: null, halted: false }), render({ histories: { all: history("all", livePoints.slice(0, 1)) }, ipoPrice: 1.05, halted: false })]) {
      expect(html).toContain(empty);
      expect(html).not.toContain("<svg");
      expect(html).not.toContain('role="tablist"');
    }
  });

  it("says so too when a delisted agent has no range left after the cut-off", () => {
    expect(render({ ...momentum, histories: { "1d": momentum.histories["1d"] } })).toContain(empty);
  });

  it("breaks the share-price line where a halted pool has no price, and reads the headline from NAV", () => {
    const html = render({ histories: { all: history("all", [...traded, ...afterHalt.slice(0, 20)]) }, ipoPrice: 1.086407, halted: true });
    const { tag } = hook(html, "price-line");
    expect(attr(tag, "data-points")).toBe("42");
    expect(xs(tag).at(-1)).toBeLessThan(CHART.right);
    expect(xs(hook(html, "nav-line").tag)).toHaveLength(62);
    expect(hook(html, "chart-headline").text).toBe("1.0840 USDC");
    expect(hook(html, "chart-change").text).toBe("−0.22% NAV since listing");
    expect(hooks(html, "halted-chip")).toHaveLength(1);
    expect(hooks(html, "delisted-marker")).toHaveLength(0);
    expect(html).not.toMatch(/NaN|undefined|Infinity/);
  });

  it("shows no impossible figure for a zero NAV or a nine-digit price, and keeps long scale labels in the gutter", () => {
    const odd = livePoints.slice(0, 40).map((p, i) => ({ ...p, navPerShareUsd: i === 39 ? "0.000000" : p.navPerShareUsd, sharePriceUsd: "123456789.120000" }));
    const html = render({ histories: { all: history("all", odd) }, ipoPrice: 1.124999, halted: false });
    expect(hook(html, "chart-headline").text).toBe("123,456,789.12 USDC");
    expect(visibleText(html)).not.toMatch(/NaN|undefined|Infinity/);
    expect(visibleText(html)).not.toMatch(/premium|discount/);
    const [, market] = panels(html);
    expect(market).toMatch(/<text[^>]*textLength="48"[^>]*>123,456,789\.12<\/text>/);
  });

  it("draws no IPO line or legend entry for an agent without an IPO price", () => {
    const html = render({ ...live, ipoPrice: null });
    expect(hooks(html, "ipo-line")).toHaveLength(0);
    expect(visibleText(html)).not.toContain("IPO price");
  });
});

describe("PriceChart, the narrow drawing a phone is shown", () => {
  it.each([["the delisted agent", momentum], ["the live agent", live]] as const)("draws %s a second time in the narrow layout: the same points, edge to edge", (_, props) => {
    const html = render(props);
    expect(drawings(html)).toHaveLength(2);
    for (const id of ["price-line", "nav-line", "spy-line"]) {
      const wide = hook(html, id).tag;
      const narrow = hook(html, `${id}-narrow`).tag;
      expect(attr(narrow, "data-points"), id).toBe(attr(wide, "data-points"));
      expect(xs(narrow), id).toHaveLength(xs(wide).length);
      expect(xs(narrow)[0], id).toBe(CHART_NARROW.left);
      expect(xs(narrow).at(-1), id).toBe(CHART_NARROW.right);
    }
    const [performance, market] = panels(html, 1);
    expect(panels(html, 1)).toHaveLength(2);
    expect(attr(performance, "viewBox")).toBe(`0 0 ${CHART_NARROW.width} ${CHART_NARROW.split}`);
    expect(attr(market, "viewBox")).toBe(`0 ${CHART_NARROW.split} ${CHART_NARROW.width} ${CHART_NARROW.height - CHART_NARROW.split}`);
    expect(attr(performance, "aria-label")).toBe(attr(panels(html)[0], "aria-label"));
  });

  it("keeps every mark of the delisted agent, with its chips inside the narrow drawing", () => {
    const html = render(momentum);
    for (const id of ["floor-line-narrow", "ipo-line-narrow", "delisted-marker-narrow", "halted-chip-narrow"]) expect(hooks(html, id), id).toHaveLength(1);
    const chips = [...drawings(html)[1].matchAll(/<rect[^>]*>/g)].map((m) => ({ x: Number(attr(m[0], "x")), width: Number(attr(m[0], "width")) }));
    expect(chips).toHaveLength(2);
    for (const chip of chips) {
      expect(chip.x).toBeGreaterThanOrEqual(CHART_NARROW.left);
      expect(chip.x + chip.width).toBeLessThanOrEqual(CHART_NARROW.right);
    }
  });

  it("dates only the two ends of the narrow axis, where the wide one also dates the middle", () => {
    const dates = (svg: string) => [...svg.matchAll(/<text[^>]*text-anchor="(start|middle|end)"[^>]*>\d+ [A-Z][a-z]{2} \d\d:\d\d<\/text>/g)].map((m) => m[1]);
    const html = render(live);
    expect(dates(panels(html)[1])).toEqual(["start", "middle", "end"]);
    expect(dates(panels(html, 1)[1])).toEqual(["start", "end"]);
  });

  it("captions the lower panel as each frame does: stepped for a live agent, plain for a delisted one", () => {
    expect(visibleText(render(live))).toContain("NAV vs S&amp;P 500 (top) · Stepped Share Price (bottom)");
    expect(visibleText(render(momentum))).toContain("NAV vs S&amp;P 500 (top) · Share Price (bottom)");
  });
});
