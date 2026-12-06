import Link from "next/link";
import type { Delisting, Ipo, MarketEvent, Trade } from "@/lib/api-types";
import { fmtDate, fmtPrice, fmtStamp, fmtUsdc } from "@/lib/format";
import { n } from "@/lib/num";
import { TradeRow } from "./TradeRow";
import { AgentMark } from "./ui";

const short = (name: string) => name.replace(/\.vouchmarket\.eth$/, "");

// A feed row for what is not a trade: a delisting, an IPO step or a relisting, in the frame's row.
function Simple({ agent, badge, tone = "", delisted = false, action, detail, time }: { agent: string; badge: string; tone?: string; delisted?: boolean; action: React.ReactNode; detail?: React.ReactNode; time: string }) {
  const label = short(agent);
  return (
    <li className={`vm-feed-row ${tone === "vm-refused" ? "vm-is-refused" : ""}`}>
      <div className="vm-feed-top">
        <Link href={`/agents/${label}`} className="vm-feed-agent">
          <AgentMark label={label} size={14} delisted={delisted} />
          <span>{label}</span>
        </Link>
        <span className="vm-feed-right">
          <span className={`vm-feed-badge ${tone}`}>{badge}</span>
          <time dateTime={time} title={new Date(time).toUTCString()} className="vm-feed-time">{fmtStamp(time)}</time>
        </span>
      </div>
      <div className="vm-feed-action">{action}</div>
      {detail ? <div className="vm-feed-reason">{detail}</div> : null}
    </li>
  );
}

export function EventRow({ e, time = e.time }: { e: MarketEvent; time?: string }) {
  if (e.type === "trade") return <TradeRow t={e.data as Trade} />;
  if (e.type === "delisting") {
    const d = e.data as Delisting;
    const r = d.redemption;
    const paid = r && r.holdersPaid > 0 ? `; ${fmtUsdc(n(r.paidUsd), 0)} paid to ${r.holdersPaid} ${r.holdersPaid === 1 ? "holder" : "holders"}` : "";
    return (
      <Simple
        agent={e.agent ?? ""}
        badge="Pool halted"
        tone="vm-refused"
        delisted
        time={time}
        action={<span data-delisting={e.agent}>Was delisted</span>}
        detail={`${d.message}${r ? ` Holders redeem at ${fmtPrice(n(r.payoutPerShareUsd))} USDC a share${paid}.` : ""}`}
      />
    );
  }
  if (e.type === "ipo") {
    const i = e.data as Ipo;
    const shares = n(i.sharesForSale).toLocaleString("en-US");
    const sold = `${n(i.soldShares).toLocaleString("en-US")} of ${shares} shares sold`;
    const [what, detail] = {
      scheduled: ["Scheduled its IPO", `Bidding opens ${fmtDate(i.startsAt)}: ${shares} shares from a ${fmtPrice(n(i.floorPriceUsd))} USDC floor.`],
      auction: ["Opened its IPO auction", `${shares} shares from a ${fmtPrice(n(i.floorPriceUsd))} USDC floor. Everyone pays the same clearing price.`],
      ended: ["Its IPO auction ended", `${n(i.clearingPriceUsd) > 0 ? `Cleared at ${fmtPrice(n(i.clearingPriceUsd))} USDC; ` : ""}${sold}, ${fmtUsdc(n(i.raisedUsd), 0)} raised. Its share pool opens next.`],
      listed: ["Listed", i.result ? `Cleared at ${fmtPrice(n(i.result.finalPriceUsd))} USDC; ${fmtUsdc(n(i.result.toTreasuryUsd), 0)} went to its treasury.` : `${sold}; its share pool is open.`],
      failed: ["Its IPO failed", `It raised ${fmtUsdc(n(i.raisedUsd), 0)} of its ${fmtUsdc(n(i.minRaiseUsd), 0)} minimum, so bidders take their money back.`],
    }[i.status];
    return <Simple agent={i.agent} badge="IPO" time={time} action={<span data-ipo-status={i.status}>{what}</span>} detail={detail} />;
  }
  if (e.type === "fleet") {
    const x = e.data as { kind: string; name: string; previous: string | null };
    return (
      <Simple
        agent={x.name}
        badge="Fleet"
        time={time}
        action={x.kind === "spawned" ? "Was spawned" : x.kind === "listed" ? "Was listed" : "Was removed"}
        detail={x.previous ? `It replaces ${short(x.previous)} under vouchmarket.eth.` : undefined}
      />
    );
  }
  return null;
}
