import "@/app/vm-agent.css";
import type { Bid } from "@/lib/api-types";
import { fmtNum, fmtPrice, fmtUsdc } from "@/lib/format";
import { n } from "@/lib/num";

const COMPACT = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });

export function DemandChart({ bids, clearing, floor }: { bids: Bid[]; clearing: number; floor: number }) {
  const byPrice = new Map<number, number>();
  for (const b of bids) byPrice.set(n(b.maxPriceUsd), (byPrice.get(n(b.maxPriceUsd)) ?? 0) + n(b.budgetUsd));
  const levels = [...byPrice.entries()].sort((a, b) => a[0] - b[0]);
  if (levels.length === 0) return <div className="vm-empty-holdings">No bids yet.</div>;
  const max = Math.max(...levels.map(([, v]) => v));
  const inMoney = levels.filter(([p]) => p >= clearing).reduce((s, [, v]) => s + v, 0);
  return (
    <div className="vm-rules-body">
      <div className="vm-demand-bars" role="img" aria-label={`Bids by maximum price. ${fmtUsdc(inMoney, 0)} bid at or above the ${fmtPrice(clearing)} USDC clearing price.`}>
        {levels.map(([p, v]) => (
          <div key={p} className="vm-demand-col">
            <div className="vm-demand-val">{v < 10_000 ? fmtNum(v) : COMPACT.format(v)}</div>
            <div className={`vm-demand-bar${p >= clearing ? " vm-filling" : ""}`} style={{ height: `${Math.max(4, (v / max) * 100)}%` }} />
          </div>
        ))}
      </div>
      <div className="vm-demand-axis" aria-hidden="true">
        {levels.map(([p]) => (
          <div key={p} className={`vm-demand-tick${Math.abs(p - clearing) < 1e-9 ? " vm-clearing" : ""}`}>{p.toFixed(2)}</div>
        ))}
      </div>
      <p className="vm-demand-note">
        Budgets in USDC by the most each bidder will pay a share. Lime bars are at or above the clearing price and filling; dim bars are below it and stop filling. Floor {fmtPrice(floor)} USDC.
      </p>
    </div>
  );
}
