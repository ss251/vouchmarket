import type { Agent } from "@/lib/api-types";
import { fmtNum, fmtUsd } from "@/lib/format";
import { n } from "@/lib/num";
import { Change } from "./ui";

export function Holdings({ a }: { a: Agent }) {
  const nav = n(a.nav?.navUsd);
  const cash = n(a.nav?.cashUsd);
  const rows = [
    ...a.holdings.map((h) => ({ key: h.symbol, name: h.name.replace(" (test token)", ""), symbol: h.symbol, qty: n(h.quantity), price: n(h.priceUsd), value: n(h.valueUsd), weight: h.weightPct, cap: h.maxWeightPct, pnl: (n(h.pnlUsd) / n(h.costUsd)) * 100 })),
    { key: "USDC", name: "Cash", symbol: "USDC", qty: cash, price: 1, value: cash, weight: nav ? (cash / nav) * 100 : 0, cap: null as number | null, pnl: null as number | null },
  ];
  return (
    <ul className="divide-y divide-line">
      {rows.map((r) => (
        <li key={r.key} className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-2 py-3.5 sm:grid-cols-[minmax(0,1.3fr)_1fr_auto]">
          <div className="min-w-0">
            <div className="font-medium">{r.symbol}</div>
            <div className="num truncate text-[12px] text-muted">{r.symbol === "USDC" ? r.name : `${r.name} · ${fmtNum(r.qty, Number.isInteger(r.qty) ? 0 : 2)} at ${fmtUsd(r.price)}`}</div>
          </div>
          <div className="order-3 col-span-2 sm:order-none sm:col-span-1">
            <div className="flex justify-between text-[12px] text-muted"><span className="num">{r.weight.toFixed(1)}% of NAV</span>{r.cap ? <span className="num">cap {r.cap}%</span> : null}</div>
            <div className="relative mt-1 h-1.5 rounded-full bg-surface-2">
              <div className="h-full rounded-full bg-ink" style={{ width: `${Math.min(100, r.weight)}%` }} />
              {r.cap ? <div className="absolute -top-0.5 h-2.5 w-0.5 rounded bg-guard" style={{ left: `${r.cap}%` }} title={`Charter cap ${r.cap}%`} /> : null}
            </div>
          </div>
          <div className="text-right">
            <div className="num font-medium">{fmtUsd(r.value)}</div>
            {r.pnl !== null ? <Change value={r.pnl} className="text-[12px]" /> : <span className="text-[12px] text-muted"> </span>}
          </div>
        </li>
      ))}
    </ul>
  );
}
