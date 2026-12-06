import type { Price } from "@/lib/api-types";
import { fmtUsd } from "@/lib/format";
import { n } from "@/lib/num";
import { Card, Pill } from "./ui";

export function PricesCard({ prices }: { prices: Price[] }) {
  return (
    <Card className="p-4">
      <div className="mb-1 flex items-center justify-between">
        <h2 className="text-[15px] font-semibold">Reporter prices</h2>
        <span className="text-[12px] text-muted">{prices[0]?.marketOpen ? "US market open, ±0.5% band" : `US market closed, ±${((prices[0]?.bandBps ?? 200) / 100).toFixed(0)}% band`}</span>
      </div>
      <p className="mb-2 text-[12px] text-muted">5-minute average from Robinhood Chain&apos;s Uniswap pools, checked against Hyperliquid. A stale price stops every trade in it.</p>
      <ul className="divide-y divide-line">
        {prices.map((p) => (
          <li key={p.symbol} className="flex items-center justify-between gap-3 py-2.5 text-[14px]">
            <div className="min-w-0">
              <div className="font-medium">{p.symbol}</div>
              <div className="truncate text-[12px] text-muted">{p.name.replace(" (test token)", "")}</div>
            </div>
            <div className="text-right">
              <div className="num font-medium">{fmtUsd(n(p.priceUsd))}</div>
              {p.stale ? (
                <Pill tone="guard" className="mt-0.5">{p.divergenceBps === null ? "Stale" : `Stale · ${(p.divergenceBps / 100).toFixed(2)}% apart`}</Pill>
              ) : (
                <div className="num text-[12px] text-muted">{p.sources.hyperliquid?.priceUsd ? `HL ${fmtUsd(n(p.sources.hyperliquid.priceUsd))}${p.divergenceBps === null ? "" : ` · ${p.divergenceBps} bps`}` : "No Hyperliquid check"}</div>
              )}
            </div>
          </li>
        ))}
      </ul>
    </Card>
  );
}
