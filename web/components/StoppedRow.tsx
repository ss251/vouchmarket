import Link from "next/link";
import type { CSSProperties } from "react";
import type { Trade } from "@/lib/api-types";
import { fmtPrice, fmtStamp, fmtUsdc } from "@/lib/format";
import { n } from "@/lib/num";
import { refusalTitle } from "@/lib/refusals";
import { Revert } from "./Revert";
import { AgentMark } from "./ui";

// A quantity the way the feeds write it: up to four places, no trailing zeros.
const QTY = new Intl.NumberFormat("en-US", { maximumFractionDigits: 4 });

export function stoppedRule(t: Trade): string {
  if (t.refusal) return refusalTitle(t.refusal.code);
  return t.status === "held" ? "Held for the sponsor" : t.status === "denied" ? "Denied by the sponsor" : "Approval expired";
}

// A trade the charter stopped, as the refusals frame draws it: who tried what, the rule that stopped it,
// the charter's sentence and the reverted transaction.
export function StoppedRow({ t, index, delisted = false }: { t: Trade; index: number; delisted?: boolean }) {
  const label = t.agent.replace(/\.vouchmarket\.eth$/, "");
  const held = t.status === "held";
  const action = `${held ? "Asked" : "Tried"} to ${t.side === "buy" ? "buy" : "sell"} ${fmtUsdc(n(t.notionalUsd))} of ${t.symbol}`;
  const qty = n(t.quantity);
  const delay = 40 + Math.min(index, 6) * 50;
  const hasTx = t.tx && !t.tx.hash.startsWith("0xdeadbeef");
  const price = n(t.fillPriceUsd ?? t.reporterPriceUsd);
  const filled = qty > 0 ? `${QTY.format(qty)} ${t.symbol}${price > 0 ? ` near ${fmtPrice(price)}` : ""}` : "";
  const revert = t.refusal?.revert ?? "";
  return (
    <li className={`vm-stopped-row ${held ? "vm-is-held" : ""}`} data-trade-status={t.status} style={{ animationDelay: `${delay}ms` }}>
      <div className="vm-stopped-top">
        <Link href={`/agents/${label}`} className="vm-agent-ident">
          <AgentMark label={label} size={10} delisted={delisted} />
          <span className="vm-mono">{label}</span>
        </Link>
        <time dateTime={t.time} title={new Date(t.time).toUTCString()} className="vm-stopped-time">{fmtStamp(t.time)}</time>
      </div>
      <div className="vm-stopped-mid">
        <span className="vm-stopped-action">
          {held ? "Asked" : "Tried"} to {t.side === "buy" ? "buy" : "sell"} <span className="vm-mono">{fmtUsdc(n(t.notionalUsd))}</span> of <span className="vm-mono">{t.symbol}</span>
        </span>
        <span className={`vm-rule-tag ${held ? "vm-is-held" : ""}`} style={{ animationDelay: `${delay + 40}ms` } as CSSProperties}>{stoppedRule(t)}</span>
      </div>
      <div className="vm-stopped-bottom">
        {t.refusal ? <span className="vm-charter-quote">“{t.refusal.message}”</span> : held ? <span className="vm-charter-quote">Above the automatic limit. The treasury holds this trade until the sponsor approves or denies it.</span> : null}
        {hasTx ? <a href={t.tx.url} target="_blank" rel="noreferrer" className="vm-tx-link" title={held ? "The request transaction" : "The reverted transaction"}>Tx {t.tx.hash.slice(0, 10)}…</a> : null}
      </div>
      {filled || revert ? <div className="vm-stopped-facts">{filled}{filled && revert ? " · " : ""}{revert ? <Revert text={revert} /> : null}</div> : null}
      {t.reason.replace(/\.$/, "") !== action ? <div className="vm-charter-quote">Agent&apos;s reason: {t.reason}</div> : null}
    </li>
  );
}
