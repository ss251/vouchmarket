"use client";

import "@/app/vm-chart.css";
import { useCallback, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type KeyboardEvent, type PointerEvent, type Ref } from "react";
import type { History, HistoryPoint } from "@/lib/api-types";
import { changeLabel, changeSinceStart } from "@/lib/chart-change";
import { CHART, CHART_NARROW, RANGE_LABELS, chartGeometry, chartMarks, defaultRange, nearestIndex, offeredRanges, seriesOf, tradedWindows, type Layout, type Range } from "@/lib/chart-window";
import { fmtPrice, fmtStamp } from "@/lib/format";

// A change that rounds to 0.00% is neither a gain nor a loss: no sign, no colour.
const flat = (pct: number) => Math.abs(pct) < 0.005;
const signed = (pct: number) => `${flat(pct) ? "" : pct > 0 ? "+" : "−"}${Math.abs(pct).toFixed(2)}%`;
const day = (iso: string) => fmtStamp(iso).slice(0, -4);
const clock = (iso: string) => fmtStamp(iso).split(" ")[2];
const exact = (n: number) => n.toFixed(6).replace(/0{1,2}$/, "");
const tone = (pct: number) => (flat(pct) ? "vm-val-muted" : pct > 0 ? "vm-val-lime" : "vm-val-red");

const TAB_KEYS: Record<string, (i: number, count: number) => number> = {
  ArrowRight: (i, count) => (i + 1) % count,
  ArrowLeft: (i, count) => (i - 1 + count) % count,
  Home: () => 0,
  End: (_, count) => count - 1,
};

// Counts the headline up from zero, once, when the chart first appears. It reads its target from the element on every
// frame, so a re-render that changes the figure is followed, not overwritten. It must stay self-contained: its source is
// also inlined after the server-rendered headline, so the count starts with the first paint instead of resetting the
// figure when hydration arrives.
function countUp(el: HTMLElement & { vmCount?: number }) {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const run = (el.vmCount = (el.vmCount ?? 0) + 1);
  const start = performance.now();
  const tick = (now: number) => {
    if (!el.isConnected || el.vmCount !== run) return;
    const target = Number(el.dataset.value);
    const digits = target < 10 ? 4 : 2;
    const t = Math.min(1, Math.max(0, (now - start) / 520));
    el.textContent = `${(target * (1 - (1 - t) ** 3)).toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits })} USDC`;
    if (t < 1) requestAnimationFrame(tick);
  };
  tick(start);
}
const COUNT_UP_ON_FIRST_PAINT = `(${countUp})(document.currentScript.previousElementSibling)`;

const never = () => () => {};
const useHydrating = () => useSyncExternalStore(never, () => false, () => true);

type ReadoutHandle = { show: (index: number | null) => void };

// The readout is the only thing that re-renders while the pointer moves; the crosshair itself is moved by transform.
// Its two states share one grid cell, so the chart below never jumps when the pointer swaps one for the other.
function Readout({ ref, points, idle, caption }: { ref: Ref<ReadoutHandle>; points: HistoryPoint[]; idle: string; caption: string }) {
  const [index, setIndex] = useState<number | null>(null);
  useImperativeHandle(ref, () => ({ show: setIndex }), []);
  const hovered = index !== null && index < points.length;
  const p = points[hovered ? index : points.length - 1];
  const nav = Number(p.navPerShareUsd);
  const price = p.sharePriceUsd === null ? null : Number(p.sharePriceUsd);
  const premium = price === null || !(nav > 0) ? null : (price / nav - 1) * 100;
  return (
    <div className="vm-chart-readout" data-testid="chart-readout">
      <div className="vm-chart-readout-state" data-off={hovered ? "" : undefined} aria-hidden={hovered || undefined}>
        <span className="vm-hint-fine">{idle}</span>
        <span className="vm-hint-coarse">{idle.replace("Hover chart to inspect", "Touch the chart to inspect")}</span>
        <span>{caption}</span>
      </div>
      <div className="vm-chart-readout-state" data-testid="chart-readout-point" data-off={hovered ? undefined : ""} aria-hidden={!hovered || undefined}>
        <span>{fmtStamp(p.time)}</span>
        <span>
          SH <strong className="vm-chart-accent">{price === null ? "—" : fmtPrice(price)}</strong> · NAV <strong className="vm-chart-ink">{fmtPrice(nav)}</strong> · S&amp;P {fmtPrice(Number(p.spyIndex))}
          {premium === null ? null : <> · Prem <strong className={tone(premium)}>{signed(premium)}</strong></>}
        </span>
      </div>
    </div>
  );
}

// Both panels in one layout's units. The chart carries two of these, the frame's wide drawing and a narrow one whose
// labels a phone can read, and CSS shows the one that fits the chart's width: nothing is measured, so nothing moves when
// the page hydrates. Each follows the pointer by itself, and the hidden one never sees it.
function Drawing({ layout, g, pts, range, ipoPrice, navFloor, halted, tradingEndedAt, span, onHover }: { layout: Layout; g: ReturnType<typeof chartGeometry>; pts: HistoryPoint[]; range: Range; ipoPrice: number | null; navFloor: number | null; halted: boolean; tradingEndedAt: string | null; span: string; onHover: (index: number | null) => void }) {
  const crossTop = useRef<SVGGElement>(null);
  const crossBottom = useRef<SVGGElement>(null);
  const dotNav = useRef<SVGCircleElement>(null);
  const dotSpy = useRef<SVGCircleElement>(null);
  const dotPrice = useRef<SVGCircleElement>(null);
  const hover = useRef<{ left: number; width: number; x: number; frame: number; index: number | null } | null>(null);
  const narrow = layout === CHART_NARROW;
  // The narrow drawing's hooks carry a suffix, so "price-line" still names one line.
  const hook = (name: string) => (narrow ? `${name}-narrow` : name);
  // A scale label longer than the gutter is squeezed into it instead of running out of the panel.
  const fit = (label: string) => (label.length > 7 ? { textLength: layout.width - layout.right - 10, lengthAdjust: "spacingAndGlyphs" as const } : {});

  const leave = () => {
    if (hover.current) cancelAnimationFrame(hover.current.frame);
    hover.current = null;
    for (const cross of [crossTop.current, crossBottom.current]) if (cross) cross.style.opacity = "";
    onHover(null);
  };

  const draw = () => {
    const h = hover.current;
    if (!h) return;
    h.frame = 0;
    const i = nearestIndex(((h.x - h.left) / h.width) * layout.width, pts.length, layout);
    if (i === h.index) return;
    h.index = i;
    for (const cross of [crossTop.current, crossBottom.current]) {
      if (!cross) continue;
      cross.style.transform = `translateX(${g.x(i)}px)`;
      cross.style.opacity = "1";
    }
    const price = g.series.price[i];
    if (dotNav.current) dotNav.current.style.transform = `translateY(${g.performance.y(g.series.nav[i])}px)`;
    if (dotSpy.current) dotSpy.current.style.transform = `translateY(${g.performance.y(g.series.spy[i])}px)`;
    if (dotPrice.current) {
      dotPrice.current.style.transform = `translateY(${g.market.y(price)}px)`;
      dotPrice.current.style.opacity = Number.isFinite(price) ? "" : "0";
    }
    onHover(i);
  };

  const move = (e: PointerEvent<HTMLDivElement>) => {
    if (!hover.current) {
      const box = e.currentTarget.getBoundingClientRect();
      hover.current = { left: box.left, width: box.width, x: e.clientX, frame: 0, index: null };
    }
    hover.current.x = e.clientX;
    hover.current.frame ||= requestAnimationFrame(draw);
  };

  useLayoutEffect(leave, [range]);

  const end = pts.length - 1;
  const endX = g.x(end);
  const endNavY = g.performance.y(g.series.nav[end]);
  // A phone's plot is too narrow for the floor's figure beside its name; the scale and the legend both give it.
  const floorText = navFloor ? (narrow ? "CHARTER FLOOR" : `CHARTER FLOOR ${exact(navFloor)}`) : null;
  const marks = useMemo(() => chartMarks(g, layout, Boolean(tradingEndedAt), floorText), [g, layout, tradingEndedAt, floorText]);
  const haltX = g.market.end < 0 ? layout.right : g.x(g.market.end);
  const haltY = g.market.y(g.series.price[g.market.end]);
  const chipX = haltX - 126 < layout.left ? haltX + 8 : haltX - 126;
  const chipY = haltY - 28 < layout.market.top - 8 ? haltY + 8 : haltY - 28;
  const marketBottom = layout.market.top + layout.market.height;
  const gutter = layout.right + 8;

  return (
    <div className={`vm-chart-draw ${narrow ? "vm-chart-draw-narrow" : "vm-chart-draw-wide"}`} data-testid={hook("chart-drawing")} onPointerDown={move} onPointerMove={move} onPointerLeave={leave} onPointerCancel={leave}>
      <svg
        className="vm-chart-svg"
        viewBox={`0 0 ${layout.width} ${layout.split}`}
        role="img"
        aria-label={`NAV per share against the S&P 500 from the same start, ${span}. NAV per share ends at ${fmtPrice(g.series.nav[end])}, the S&P 500 at ${fmtPrice(g.series.spy[end])}.${ipoPrice ? ` IPO price ${fmtPrice(ipoPrice)}.` : ""}${navFloor ? ` Charter NAV floor ${exact(navFloor)}.` : ""}${tradingEndedAt ? ` Delisted ${fmtStamp(tradingEndedAt)}.` : ""}`}
      >
        {g.performance.ticks.map((t) => (
          <g key={t.y}>
            <line className="vm-chart-grid" x1={layout.left} x2={layout.right} y1={t.y} y2={t.y} />
            <text x={gutter} y={t.y + 4} {...fit(t.label)}>{t.label}</text>
          </g>
        ))}
        {g.performance.ipoY === null ? null : <line className="vm-chart-ipo" data-testid={hook("ipo-line")} x1={layout.left} x2={layout.right} y1={g.performance.ipoY} y2={g.performance.ipoY} />}
        {g.performance.floor && navFloor ? (
          <>
            <line className="vm-chart-floor" data-testid={hook("floor-line")} x1={layout.left} x2={layout.right} y1={g.performance.floor.y} y2={g.performance.floor.y} />
            {marks.floorLabel ? <text className="vm-chart-red vm-chart-small vm-chart-halo" data-testid={hook("floor-label")} x={marks.floorLabel.x} y={marks.floorLabel.y}>{floorText}</text> : null}
            <text className="vm-chart-red" x={gutter} y={g.performance.floor.y + 4} {...fit(g.performance.floor.label)}>{g.performance.floor.label}</text>
          </>
        ) : null}
        <g className="vm-chart-line-anim">
          <path className="vm-chart-spy" data-testid={hook("spy-line")} data-points={pts.length} d={g.performance.spy} />
          <path className="vm-chart-nav" data-testid={hook("nav-line")} data-points={pts.length} d={g.performance.nav} />
        </g>
        {tradingEndedAt && marks.flag ? (
          <g className="vm-delist-marker-group" data-testid={hook("delisted-marker")}>
            {marks.flag.pole ? <line className="vm-chart-pole" x1={marks.flag.pole.x} x2={marks.flag.pole.x} y1={marks.flag.pole.y1} y2={marks.flag.pole.y2} /> : null}
            <circle className="vm-delist-pulse-ring" cx={endX} cy={endNavY} r={5} />
            <circle className="vm-chart-delist-dot" cx={endX} cy={endNavY} r={4.5} />
            <rect className="vm-chart-chip" data-testid={hook("delisted-flag")} {...marks.flag.box} />
            <text className="vm-chart-red vm-chart-small" x={marks.flag.box.x + marks.flag.box.width / 2} y={marks.flag.box.y + 13} textAnchor="middle">Delisted {clock(tradingEndedAt)}</text>
          </g>
        ) : null}
        <g ref={crossTop} className="vm-chart-crosshair">
          <line x1={0} x2={0} y1={layout.performance.top} y2={layout.split} />
          <circle ref={dotNav} className="vm-chart-dot-nav" r={4} />
          <circle ref={dotSpy} className="vm-chart-dot-spy" r={3.5} />
        </g>
      </svg>

      <svg
        className="vm-chart-svg"
        viewBox={`0 ${layout.split} ${layout.width} ${layout.height - layout.split}`}
        role="img"
        aria-label={g.market.end < 0 ? `Share price, ${span}: the pool had no price.` : `Share price as a stepped line on its own scale, ${span}. It ends at ${fmtPrice(g.series.price[g.market.end])} USDC.${halted ? " The share pool is halted." : ""}`}
      >
        <line className="vm-chart-divider" x1={layout.left} x2={layout.right} y1={layout.divider} y2={layout.divider} />
        {g.market.ticks.map((t) => (
          <g key={t.y}>
            <line className="vm-chart-grid" x1={layout.left} x2={layout.right} y1={t.y} y2={t.y} />
            <text x={gutter} y={t.y + 4} {...fit(t.label)}>{t.label}</text>
          </g>
        ))}
        <g className="vm-chart-line-anim">
          <path className="vm-chart-price" data-testid={hook("price-line")} data-points={g.market.priced} d={g.market.price} />
        </g>
        {halted ? (
          <g data-testid={hook("halted-chip")}>
            <line className="vm-chart-halt" x1={haltX} x2={haltX} y1={layout.market.top + 8} y2={marketBottom - 8} />
            <rect className="vm-chart-chip" x={chipX} y={chipY} width={118} height={20} />
            <text className="vm-chart-red vm-chart-small" x={chipX + 59} y={chipY + 13} textAnchor="middle">Share pool halted</text>
          </g>
        ) : null}
        {g.axis.map((i) => (
          <text key={i} x={g.x(i)} y={layout.axis} textAnchor={i === 0 ? "start" : i === end ? "end" : "middle"}>{day(pts[i].time)}</text>
        ))}
        <g ref={crossBottom} className="vm-chart-crosshair">
          <line x1={0} x2={0} y1={layout.split} y2={marketBottom} />
          <circle ref={dotPrice} className="vm-chart-dot-price" r={4} />
        </g>
      </svg>
    </div>
  );
}

export function PriceChart({ histories, ipoPrice, halted, tradingEndedAt = null, navFloor = null, accent = "var(--lime)" }: { histories: Partial<Record<Range, History>>; ipoPrice: number | null; halted: boolean; tradingEndedAt?: string | null; navFloor?: number | null; accent?: string }) {
  const id = useId();
  const hydrating = useHydrating();
  const windows = useMemo(() => tradedWindows(histories, tradingEndedAt), [histories, tradingEndedAt]);
  const ranges = offeredRanges(windows);
  const [chosen, setRange] = useState(() => defaultRange(ranges));
  const range = chosen && ranges.includes(chosen) ? chosen : defaultRange(ranges);
  const pts = range ? windows[range] : [];
  const wide = useMemo(() => chartGeometry(pts, ipoPrice, navFloor, CHART), [pts, ipoPrice, navFloor]);
  const narrow = useMemo(() => chartGeometry(pts, ipoPrice, navFloor, CHART_NARROW), [pts, ipoPrice, navFloor]);
  // What a share is worth now is the last point of the whole history, past any halt: a delisted agent's headline is the
  // NAV it redeems at. The lines and the readout read the traded window. Merging the two brings SAI-886 back.
  const now = useMemo(() => seriesOf((range && histories[range]?.points) || []), [histories, range]);

  const headline = useRef<HTMLDivElement>(null);
  const tabs = useRef<HTMLDivElement>(null);
  const indicator = useRef<HTMLDivElement>(null);
  const readout = useRef<ReadoutHandle>(null);
  const showPoint = useCallback((index: number | null) => readout.current?.show(index), []);

  const placeIndicator = (slide: boolean) => {
    const bar = indicator.current;
    const tab = tabs.current?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!bar || !tab || !tabs.current) return;
    if (!slide) bar.style.transition = "none";
    bar.style.transform = `translateX(${tab.offsetLeft - 2}px) scaleX(${tab.offsetWidth / 40})`;
    if (!slide) {
      void bar.offsetWidth;
      bar.style.transition = "";
    }
    tabs.current.dataset.placed = "";
  };

  const onTabKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const next = TAB_KEYS[e.key];
    if (!next || !range) return;
    e.preventDefault();
    const to = ranges[next(ranges.indexOf(range), ranges.length)];
    setRange(to);
    document.getElementById(`${id}-${to}`)?.focus();
  };

  useLayoutEffect(() => {
    if (!hydrating && headline.current) countUp(headline.current);
  }, []);

  useLayoutEffect(() => {
    if (!tabs.current) return;
    const resized = new ResizeObserver(() => placeIndicator(false));
    resized.observe(tabs.current);
    return () => resized.disconnect();
  }, [!range]);

  useLayoutEffect(() => {
    placeIndicator(tabs.current ? "placed" in tabs.current.dataset : false);
  }, [range]);

  if (!range) {
    return (
      <section className="vm-panel vm-chart-panel" aria-label="Performance and share price chart">
        <div className="vm-chart-empty">The chart starts once the share pool opens.</div>
      </section>
    );
  }

  const last = now.nav.length - 1;
  const price = now.price[last];
  const nav = now.nav[last];
  const worth = Number.isFinite(price) ? price : nav;
  const change = changeSinceStart(now.price, now.nav, last);
  const pct = change?.pct ?? 0;
  const premium = Number.isFinite(price) && nav > 0 ? (price / nav - 1) * 100 : null;

  const end = pts.length - 1;
  const span = `${day(pts[0].time)} to ${fmtStamp(pts[end].time)}`;
  const drawing = { pts, range, ipoPrice, navFloor, halted, tradingEndedAt, span, onHover: showPoint };

  return (
    <section className="vm-panel vm-chart-panel" aria-label="Performance and share price chart" style={{ "--vm-chart-accent": accent } as CSSProperties}>
      <div className="vm-chart-top">
        <div>
          <div ref={headline} className="vm-headline-price vm-mono" data-testid="chart-headline" data-value={worth} suppressHydrationWarning>
            {`${fmtPrice(worth)} USDC`}
          </div>
          {hydrating ? <script dangerouslySetInnerHTML={{ __html: COUNT_UP_ON_FIRST_PAINT }} suppressHydrationWarning /> : null}
          <div className="vm-headline-sub vm-mono">
            <span className={tone(pct)} data-testid="chart-change">
              {signed(pct)} {changeLabel(change?.basis ?? "NAV", range, RANGE_LABELS[range])}
            </span>
            <span className="vm-val-muted">
              NAV <span className="vm-chart-ink">{fmtPrice(nav)}</span>
              {premium === null ? null : <> · <span className={tone(premium)}>{signed(premium)} {premium >= 0 ? "premium" : "discount"}</span></>}
            </span>
          </div>
        </div>

        <div ref={tabs} className="vm-range-tabs" role="tablist" aria-label="Chart range" onKeyDown={onTabKey}>
          <div ref={indicator} className="vm-range-indicator" aria-hidden="true" />
          {ranges.map((r) => (
            <button key={r} type="button" id={`${id}-${r}`} className={`vm-range-tab${r === range ? " vm-active" : ""}`} role="tab" aria-selected={r === range} aria-controls={`${id}-chart`} tabIndex={r === range ? 0 : -1} data-testid="chart-tab" onClick={() => setRange(r)}>
              {RANGE_LABELS[r]}
            </button>
          ))}
        </div>
      </div>

      <div className="vm-chart-legend">
        <span className="vm-legend-item"><span className="vm-swatch" style={{ background: "var(--vm-chart-accent)" }} />Share price</span>
        <span className="vm-legend-item"><span className="vm-swatch" style={{ background: "var(--ink-primary)" }} />NAV per share</span>
        <span className="vm-legend-item"><span className="vm-swatch" style={{ background: "var(--ink-muted)" }} />S&amp;P 500 same start</span>
        {ipoPrice ? <span className="vm-legend-item"><span className="vm-swatch-dashed" />IPO price ({fmtPrice(ipoPrice)})</span> : null}
        {navFloor ? <span className="vm-legend-item" data-testid="floor-legend"><span className="vm-swatch-dashed-red" />Charter NAV floor ({exact(navFloor)})</span> : null}
      </div>

      <Readout key={range} ref={readout} points={pts} idle={`${day(pts[0].time)} – ${fmtStamp(pts[end].time)} · Hover chart to inspect`} caption={`NAV vs S&P 500 (top) · ${tradingEndedAt ? "" : "Stepped "}Share Price (bottom)`} />

      <div id={`${id}-chart`} className="vm-chart-svg-wrap" role="tabpanel" aria-labelledby={`${id}-${range}`}>
        <Drawing layout={CHART} g={wide} {...drawing} />
        <Drawing layout={CHART_NARROW} g={narrow} {...drawing} />
      </div>
    </section>
  );
}
