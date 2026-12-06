import Link from "next/link";
import { Fragment } from "react";
import "@/app/vm-agent.css";
import type { Trade } from "@/lib/api-types";
import { fmtPrice, fmtStamp, fmtUsdc } from "@/lib/format";
import { n } from "@/lib/num";
import { refusalTitle } from "@/lib/refusals";
import { AgentMark, ExtLink } from "./ui";

// A quantity the way the API's own sentences write it: up to four places, no trailing zeros.
const QTY = new Intl.NumberFormat("en-US", { maximumFractionDigits: 4 });

const BADGE: Record<Trade["status"], { text: string; tone: "filled" | "refused" | "held" }> = {
  filled: { text: "Filled", tone: "filled" },
  approved: { text: "Approved, filled", tone: "filled" },
  held: { text: "Held for the sponsor", tone: "held" },
  refused: { text: "Refused on-chain", tone: "refused" },
  denied: { text: "Denied by sponsor", tone: "refused" },
  expired: { text: "Approval expired", tone: "refused" },
};

const plain = (s: string) => s.trim().replace(/\.$/, "").toLowerCase();

export function TradeRow({ t, showAgent = true }: { t: Trade; showAgent?: boolean }) {
  const done = t.status === "filled" || t.status === "approved";
  const refused = t.status === "refused" || t.status === "denied" || t.status === "expired";
  const held = t.status === "held";
  const badge = BADGE[t.status] ?? { text: t.status, tone: "held" as const };
  const label = t.agent.replace(/\.vouchmarket\.eth$/, "");
  const quantity = n(t.quantity);
  const price = n(t.fillPriceUsd ?? t.reporterPriceUsd);
  const amount = fmtUsdc(n(t.notionalUsd));
  const action = done
    ? `${t.side === "buy" ? "Bought" : "Sold"} ${QTY.format(quantity)} ${t.symbol} for ${amount}${price > 0 ? ` at ${fmtPrice(price)}` : ""}`
    : `${held ? "Asked to" : "Tried to"} ${t.side === "buy" ? "buy" : "sell"} ${amount} of ${t.symbol}`;
  // An order that did not fill keeps its size and the reporter's price beside the sentence; a refusal sent before
  // the price was known carries neither.
  const size = !done && quantity > 0 ? `${QTY.format(quantity)} ${t.symbol}${price > 0 ? ` near ${fmtPrice(price)}` : ""}` : null;
  const tx = t.tx && !t.tx.hash.startsWith("0xdeadbeef") ? <ExtLink href={t.tx.url} className="vm-feed-tx">{refused ? <span><span className="vm-feed-tx-word">reverted </span>tx</span> : "tx"}</ExtLink> : null;
  // The API often gives the trade's own sentence as the reason; the row already says it.
  const reason = t.reason && plain(t.reason) !== plain(action) ? t.reason : null;
  const status = <span className={`vm-feed-badge vm-${badge.tone}`}>{badge.text}</span>;
  const time = <time dateTime={t.time} title={new Date(t.time).toUTCString()} className="vm-feed-time">{fmtStamp(t.time)}</time>;

  return (
    <li className={`vm-feed-row${refused ? " vm-is-refused" : held ? " vm-is-held" : ""}${showAgent ? " vm-has-agent" : ""}`} data-trade-status={t.status}>
      <div className="vm-feed-top">
        {showAgent ? (
          <>
            <span className="vm-feed-agent"><AgentMark label={label} size={14} /><Link href={`/agents/${label}`}>{label}</Link></span>
            <span className="vm-feed-right">{tx}{status}{time}</span>
          </>
        ) : (
          <>{status}{tx ? <span className="vm-feed-right">{tx}{time}</span> : time}</>
        )}
      </div>
      {size ? (
        <div className="vm-feed-action vm-has-meta">
          <span>{action}</span>
          <span className="vm-feed-meta">{size}</span>
        </div>
      ) : (
        <div className="vm-feed-action">{action}</div>
      )}
      {t.refusal ? (
        <>
          <div className="vm-feed-reason">“{t.refusal.message}”</div>
          <div className="vm-feed-revert"><span className="vm-feed-rule">{refusalTitle(t.refusal.code)}</span><span className="vm-feed-raw">{t.refusal.revert.split(/(?<=\()|(?<=, )/).map((part, i) => <Fragment key={i}>{i ? <wbr /> : null}{part}</Fragment>)}</span></div>
        </>
      ) : null}
      {held ? <div className="vm-feed-note"><span className="vm-feed-rule vm-held">Above the automatic limit</span>The treasury holds this trade until the sponsor approves or denies it.</div> : null}
      {reason ? <div className={refused ? "vm-feed-note" : "vm-feed-reason"}>{t.path === "liquidation" ? null : <strong>Agent&apos;s reason: </strong>}“{reason}”</div> : null}
      {t.realMarket && done ? (
        <div className="vm-feed-note">
          <strong>Real-market check: </strong>same order on {t.realMarket.venue}, <span className="vm-mono">{fmtUsdc(n(t.realMarket.sameOrderUsd))}</span> <span className="vm-mono">({t.realMarket.diffBps} bps from the fill)</span>
        </div>
      ) : null}
    </li>
  );
}
