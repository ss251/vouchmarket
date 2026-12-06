import "@/app/vm-agent.css";
import type { Agent } from "@/lib/api-types";
import { fmtPrice, fmtUsdc } from "@/lib/format";
import { n } from "@/lib/num";
import { Change } from "./ui";

const QTY = new Intl.NumberFormat("en-US", { maximumFractionDigits: 4 });
const pct = (x: number) => `${x.toFixed(2)}%`;

type Row = { key: string; symbol: string; name: string; position: string | null; value: number; weight: number | null; cap: number | null; pnl: number | null };

function rowsOf(a: Agent): Row[] {
  const nav = n(a.nav?.navUsd);
  const cash = n(a.nav?.cashUsd);
  const rows: Row[] = a.holdings.map((h) => {
    const pnl = (n(h.pnlUsd) / n(h.costUsd)) * 100;
    return { key: h.symbol, symbol: h.symbol, name: h.name.replace(" (test token)", ""), position: `${QTY.format(n(h.quantity))} at ${fmtPrice(n(h.priceUsd))}`, value: n(h.valueUsd), weight: h.weightPct, cap: h.maxWeightPct, pnl: Number.isFinite(pnl) ? pnl : null };
  });
  if (rows.length > 0 || cash > 0) rows.push({ key: "USDC", symbol: "Cash", name: "Test USDC", position: null, value: cash, weight: nav > 0 ? (cash / nav) * 100 : null, cap: null, pnl: null });
  return rows;
}

// The charter's cap when every stock shares one; null when they differ or there is no stock.
export function sharedCap(a: Agent): number | null {
  const caps = new Set(a.holdings.map((h) => h.maxWeightPct));
  return caps.size === 1 ? [...caps][0] : null;
}

export function Holdings({ a }: { a: Agent }) {
  const rows = rowsOf(a);
  if (rows.length === 0) return <div className="vm-empty-holdings">{a.delisting?.liquidation.status === "settled" ? "No holdings: everything was sold." : "No holdings yet."}</div>;
  const cap = sharedCap(a);
  return (
    <table className="vm-holdings-table">
      <thead>
        <tr>
          <th scope="col">Asset</th>
          <th scope="col">Position</th>
          <th scope="col">Value</th>
          <th scope="col">Weight{cap !== null ? ` (${cap}% cap)` : ""}</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.key}>
            <td>
              <div className="vm-asset-sym vm-mono">{r.symbol}</div>
              <div className="vm-asset-name">{r.name}</div>
            </td>
            <td className={`vm-mono${r.position ? "" : " vm-val-muted"}`} data-label="Position">{r.position ?? "—"}</td>
            <td className="vm-mono" data-label="Value">
              <div className="vm-value-cell">
                <div>{fmtUsdc(r.value)}</div>
                {r.pnl !== null ? <div className="vm-asset-name" title="Return on cost"><Change value={r.pnl} /></div> : null}
              </div>
            </td>
            {r.weight === null ? (
              <td className="vm-mono vm-val-muted" data-label="Weight">—</td>
            ) : (
              <td className="vm-mono" data-label="Weight">
                <div className="vm-weight-cell">
                  <span>{pct(r.weight)}{r.cap !== null && cap === null ? <span className="vm-weight-of"> of {r.cap}% cap</span> : null}</span>
                  <div className="vm-weight-track" title={r.cap !== null ? `${pct(r.weight)} of ${r.cap}% cap` : `${pct(r.weight)} of NAV`}>
                    <div className="vm-weight-fill" style={{ width: `${Math.max(0, Math.min(100, r.weight))}%` }} />
                    {r.cap !== null ? <div className="vm-weight-cap" style={{ left: `${Math.max(0, Math.min(100, r.cap))}%` }} title={`${r.cap}% cap`} /> : null}
                  </div>
                </div>
              </td>
            )}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
