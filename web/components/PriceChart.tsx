"use client";

import { useMemo, useState } from "react";
import type { History } from "@/lib/api-types";
import { fmtSharePrice } from "@/lib/format";

type Range = History["range"];
const LABELS: Record<Range, string> = { "1h": "1H", "1d": "1D", "7d": "1W", all: "All" };

export function PriceChart({ histories, ipoPrice, halted }: { histories: Partial<Record<Range, History>>; ipoPrice: number | null; halted: boolean }) {
  const ranges = (Object.keys(LABELS) as Range[]).filter((r) => (histories[r]?.points.length ?? 0) > 1);
  const [range, setRange] = useState<Range>(ranges.includes("all") ? "all" : ranges[0]);
  const [hover, setHover] = useState<number | null>(null);
  const pts = histories[range]?.points ?? [];
  const W = 720;
  const H = 260;

  const geom = useMemo(() => {
    const price = pts.map((p) => (p.sharePriceUsd === null ? NaN : Number(p.sharePriceUsd)));
    const nav = pts.map((p) => Number(p.navPerShareUsd));
    const spy = pts.map((p) => Number(p.spyIndex));
    const all = [...price, ...nav, ...spy, ...(ipoPrice ? [ipoPrice] : [])].filter(Number.isFinite);
    const min = Math.min(...all);
    const max = Math.max(...all);
    const pad = (max - min) * 0.12 || 0.01;
    const lo = min - pad;
    const hi = max + pad;
    const x = (i: number) => (i / Math.max(1, pts.length - 1)) * W;
    const y = (v: number) => H - ((v - lo) / (hi - lo)) * H;
    const line = (vals: number[]) => vals.map((v, i) => (Number.isFinite(v) ? `${i === 0 || !Number.isFinite(vals[i - 1]) ? "M" : "L"}${x(i).toFixed(1)},${y(v).toFixed(1)}` : "")).join("");
    return { price, nav, spy, x, y, line, lo, hi };
  }, [pts, ipoPrice]);

  if (pts.length < 2) return <div className="flex h-[260px] items-center justify-center text-[14px] text-muted">The chart starts once the share pool opens.</div>;

  const i = hover ?? pts.length - 1;
  const px = geom.price[i];
  const nv = geom.nav[i];
  const first = Number.isFinite(geom.price[0]) ? geom.price[0] : geom.nav[0];
  const shown = Number.isFinite(px) ? px : nv;
  const ch = ((shown / first) - 1) * 100;
  const prem = Number.isFinite(px) ? (px / nv - 1) * 100 : null;
  const up = ch >= 0;

  return (
    <div>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <div className="num text-[40px] font-semibold leading-none tracking-tight">{fmtSharePrice(shown)}</div>
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[14px]">
            <span className={`num font-medium ${up ? "text-up" : "text-down"}`}>{up ? "+" : "−"}{Math.abs(ch).toFixed(2)}% <span className="font-normal text-muted">{hover === null ? (range === "all" ? (Number.isFinite(px) ? "share price since listing" : "NAV since listing") : `past ${LABELS[range]}`) : new Date(pts[i].time).toUTCString().slice(5, 22) + " UTC"}</span></span>
            <span className="text-muted">NAV <span className="num text-ink">{fmtSharePrice(nv)}</span>{prem !== null ? <> · <span className="num">{prem >= 0 ? "+" : "−"}{Math.abs(prem).toFixed(2)}%</span> {prem >= 0 ? "premium" : "discount"}</> : null}</span>
          </div>
        </div>
        {halted ? <span className="rounded-full bg-surface-2 px-2.5 py-1 text-[12px] font-medium text-muted">Share pool halted</span> : null}
      </div>

      <div className="relative mt-5">
        <svg
          viewBox={`0 0 ${W} ${H}`}
          preserveAspectRatio="none"
          className="h-[220px] w-full touch-none sm:h-[260px]"
          role="img"
          aria-label="Share price against NAV per share and the S&P 500"
          onPointerMove={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            setHover(Math.max(0, Math.min(pts.length - 1, Math.round(((e.clientX - r.left) / r.width) * (pts.length - 1)))));
          }}
          onPointerLeave={() => setHover(null)}
        >
          {ipoPrice ? <line x1={0} x2={W} y1={geom.y(ipoPrice)} y2={geom.y(ipoPrice)} stroke="var(--line)" strokeDasharray="2 4" vectorEffect="non-scaling-stroke" /> : null}
          <path d={geom.line(geom.spy)} fill="none" stroke="var(--faint)" strokeWidth={1.25} strokeDasharray="1 3" vectorEffect="non-scaling-stroke" />
          <path d={geom.line(geom.nav)} fill="none" stroke="var(--muted)" strokeWidth={1.5} strokeDasharray="5 4" vectorEffect="non-scaling-stroke" />
          <path d={geom.line(geom.price)} fill="none" stroke={up ? "var(--up)" : "var(--down)"} strokeWidth={2.25} strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
          {hover !== null ? <line x1={geom.x(i)} x2={geom.x(i)} y1={0} y2={H} stroke="var(--faint)" vectorEffect="non-scaling-stroke" /> : null}
        </svg>
      </div>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-muted">
          <span className="inline-flex items-center gap-1.5"><span className={`h-0.5 w-4 rounded ${up ? "bg-up" : "bg-down"}`} />Share price</span>
          <span className="inline-flex items-center gap-1.5"><span className="h-0 w-4 border-t-2 border-dashed border-muted" />NAV per share</span>
          <span className="inline-flex items-center gap-1.5"><span className="h-0 w-4 border-t-2 border-dotted border-faint" />S&amp;P 500, same start</span>
        </div>
        <div className="flex gap-1" role="tablist" aria-label="Range">
          {ranges.map((r) => (
            <button key={r} role="tab" aria-selected={r === range} onClick={() => setRange(r)} className={`rounded-full px-3 py-1 text-[13px] font-medium ${r === range ? "bg-surface-2 text-ink" : "text-muted hover:text-ink"}`}>
              {LABELS[r]}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
