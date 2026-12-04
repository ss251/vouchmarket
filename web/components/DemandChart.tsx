import type { Bid } from "@/lib/api-types";
import { fmtSharePrice, fmtUsd } from "@/lib/format";
import { n } from "@/lib/num";

export function DemandChart({ bids, clearing, floor }: { bids: Bid[]; clearing: number; floor: number }) {
  const byPrice = new Map<number, number>();
  for (const b of bids) byPrice.set(n(b.maxPriceUsd), (byPrice.get(n(b.maxPriceUsd)) ?? 0) + n(b.budgetUsd));
  const levels = [...byPrice.entries()].sort((a, b) => a[0] - b[0]);
  if (levels.length === 0) return <p className="text-[14px] text-muted">No bids yet.</p>;
  const max = Math.max(...levels.map(([, v]) => v));
  const inMoney = levels.filter(([p]) => p >= clearing).reduce((s, [, v]) => s + v, 0);
  return (
    <div>
      <div className="flex h-44 items-end gap-1.5" role="img" aria-label={`Bids by maximum price. ${fmtUsd(inMoney, 0)} bid at or above the ${fmtSharePrice(clearing)} clearing price.`}>
        {levels.map(([p, v]) => {
          const filled = p >= clearing;
          return (
            <div key={p} className="flex h-full min-w-0 flex-1 flex-col justify-end">
              <div className="num mb-1 text-center text-[11px] text-muted">{fmtUsd(v, 0)}</div>
              <div className={`relative rounded-t-md ${filled ? "bg-ink" : "bg-surface-2"}`} style={{ height: `${Math.max(4, (v / max) * 100)}%` }}>
                {Math.abs(p - clearing) < 1e-9 ? <span className="absolute -top-px left-0 right-0 h-0.5 bg-up" /> : null}
              </div>
            </div>
          );
        })}
      </div>
      <div className="mt-1.5 flex gap-1.5 border-t border-line pt-1.5">
        {levels.map(([p]) => (
          <div key={p} className={`num min-w-0 flex-1 text-center text-[11px] ${Math.abs(p - clearing) < 1e-9 ? "font-semibold text-up" : "text-muted"}`}>{p.toFixed(2)}</div>
        ))}
      </div>
      <p className="mt-3 text-[13px] text-muted">
        Bids by the most each bidder will pay a share. Dark bars are at or above the clearing price and filling; light bars are below it and stop filling. Floor {fmtSharePrice(floor)}.
      </p>
    </div>
  );
}
