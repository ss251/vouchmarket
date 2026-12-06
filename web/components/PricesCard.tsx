import type { Price } from "@/lib/api-types";
import { fmtNum } from "@/lib/format";
import { n } from "@/lib/num";

// The reporter's price for each test stock, with the Hyperliquid check beside it.
export function PricesCard({ prices }: { prices: Price[] }) {
  return (
    <>
      <div className="vm-section-head">
        <h2 id="reporter" className="vm-section-h2">Reporter prices</h2>
        <span className="vm-section-meta">{prices[0]?.marketOpen ? "US market open, ±0.5% band" : `US market closed, ±${((prices[0]?.bandBps ?? 200) / 100).toFixed(0)}% band`}</span>
      </div>
      <ul className="vm-reporter-grid">
        {prices.map((p) => (
          <li key={p.symbol} className="vm-reporter-cell">
            <span className="vm-reporter-sym" title={p.name}>{p.symbol} · {p.name.replace(" (test token)", "").replace(/^VouchMarket Test /, "")}</span>
            <span className="vm-reporter-price">{fmtNum(n(p.priceUsd), 2)}</span>
            {p.stale ? (
              <span className="vm-reporter-check vm-is-stale">{p.divergenceBps === null ? "Stale" : `Stale · ${(p.divergenceBps / 100).toFixed(2)}% apart`}</span>
            ) : (
              <span className="vm-reporter-check">{p.sources.hyperliquid?.priceUsd ? `HL ${fmtNum(n(p.sources.hyperliquid.priceUsd), 2)}${p.divergenceBps === null ? "" : ` · ${p.divergenceBps} bps`}` : "No Hyperliquid check"}</span>
            )}
          </li>
        ))}
      </ul>
      <p className="vm-reporter-note">5-minute average from Robinhood Chain&apos;s Uniswap pools, checked against Hyperliquid whenever it has a price. A stale price stops every trade in it.</p>
    </>
  );
}
