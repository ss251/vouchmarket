import Link from "next/link";
import type { AgentSummary } from "@/lib/api-types";
import { fmtPrice, fmtUsdc } from "@/lib/format";
import { n } from "@/lib/num";

const short = (name: string) => name.replace(/\.vouchmarket\.eth$/, "");
export const fmtDay = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

// Each delisted agent as the frame's payout box: what fired, what the sale raised and what holders were paid.
export function DelistedShelf({ agents }: { agents: AgentSummary[] }) {
  return (
    <ul className="vm-payout-list">
      {agents.map((a) => {
        const d = a.delisting!;
        const r = d.redemption;
        const ipo = n(a.ipoPriceUsd);
        const back = r && ipo > 0 ? (n(r.payoutPerShareUsd) / ipo) * 100 : null;
        const sold = d.liquidation.status === "settled" ? `the guardian's sale raised ${fmtUsdc(n(d.liquidation.proceedsUsd))}` : "the guardian's sale is not settled yet";
        const next = d.replacement ? short(d.replacement) : null;
        return (
          <li key={a.name} className="vm-payout-box">
            <div>
              <Link href={`/agents/${a.label}`} className="vm-payout-name">{a.name}</Link>
              <p className="vm-payout-copy">
                “{d.message}” on {fmtDay(d.triggeredAt)}. Its pool halted, {sold}
                {r ? (
                  <>, and its {r.holdersPaid} {r.holdersPaid === 1 ? "holder was" : "holders were"} paid {fmtUsdc(n(r.paidUsd))} at {fmtPrice(n(r.payoutPerShareUsd))} a share{back !== null ? <>, {back.toFixed(1)}% of the IPO price</> : null}.</>
                ) : (
                  <>. Liquidating; redemption opens when the guardian approves the sale.</>
                )}
                {d.nameRemovedAt ? <> Its ENS name was removed{next ? <> and {next} replaced it</> : null}.</> : next ? <> {next} replaces it.</> : null}
              </p>
              <Link href={`/agents/${next ?? a.label}`} className="vm-payout-link">View {next ?? a.label} →</Link>
            </div>
            <dl className="vm-payout-kv vm-mono">
              {a.ipoPriceUsd ? (
                <div className="vm-payout-kv-row">
                  <dt className="vm-val-muted">IPO price</dt>
                  <dd>{fmtPrice(ipo)} USDC</dd>
                </div>
              ) : null}
              {r ? (
                <div className="vm-payout-kv-row">
                  <dt className="vm-val-muted">Payout / share</dt>
                  <dd>{fmtPrice(n(r.payoutPerShareUsd))} USDC</dd>
                </div>
              ) : null}
              <div className="vm-payout-kv-row">
                <dt className="vm-val-muted">Sale raised</dt>
                <dd>{d.liquidation.status === "settled" ? fmtUsdc(n(d.liquidation.proceedsUsd)) : "Not settled"}</dd>
              </div>
              <div className="vm-payout-kv-row">
                <dt className="vm-val-muted">{r ? `Paid to ${r.holdersPaid} ${r.holdersPaid === 1 ? "holder" : "holders"}` : "Paid to holders"}</dt>
                <dd className={r ? "vm-val-lime" : undefined}>{r ? fmtUsdc(n(r.paidUsd)) : "Not open yet"}</dd>
              </div>
            </dl>
          </li>
        );
      })}
    </ul>
  );
}
