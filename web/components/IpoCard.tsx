import Link from "next/link";
import type { Ipo } from "@/lib/api-types";
import { fmtDate, fmtNum, fmtPrice, fmtUsdc } from "@/lib/format";
import { n } from "@/lib/num";
import { Countdown } from "./Countdown";
import { AgentMark, Pill } from "./ui";

export function IpoCard({ ipo, previous }: { ipo: Ipo; previous?: string | null }) {
  const label = ipo.agent.replace(/\.vouchmarket\.eth$/, "");
  const live = ipo.status === "auction";
  return (
    <Link href={`/agents/${label}`} className="vm-ipo-card">
      <div className="vm-ipo-top">
        <AgentMark label={label} size={36} />
        <div className="vm-ipo-id">
          <div className="vm-ipo-name-row">
            <span className="vm-ipo-name">{ipo.agent}</span>
            {live ? <Pill tone="live"><span className="vm-live-dot" />Auction live</Pill> : <Pill>{ipo.status === "scheduled" ? "Scheduled" : "Ended"}</Pill>}
          </div>
          {previous ? <div className="vm-ipo-line">Relists {previous.replace(/\.vouchmarket\.eth$/, "")}, which was delisted</div> : null}
        </div>
        <div className="vm-ipo-clock">
          <div className="vm-stat-label">{live ? "Ends in" : ipo.status === "scheduled" ? "Starts in" : "Ended"}</div>
          {live || ipo.status === "scheduled" ? <Countdown to={ipo.status === "scheduled" ? ipo.startsAt : ipo.endsAt} className="vm-stat-val vm-mono" /> : <div className="vm-stat-val vm-mono">{fmtDate(ipo.endsAt)}</div>}
        </div>
      </div>
      <div className="vm-ipo-figures">
        <div>
          <div className="vm-stat-label">Clearing price</div>
          <div className="vm-stat-val vm-mono">{fmtPrice(n(ipo.clearingPriceUsd))}</div>
        </div>
        <div>
          <div className="vm-stat-label">Raised</div>
          <div className="vm-stat-val vm-mono">{fmtUsdc(n(ipo.raisedUsd), 0)}</div>
        </div>
        <div>
          <div className="vm-stat-label">Bidders</div>
          <div className="vm-stat-val vm-mono">{ipo.bidders}</div>
        </div>
      </div>
      <div className="vm-ipo-sold">
        <div className="vm-meter-track">
          <div className="vm-meter-fill" style={{ width: `${Math.min(100, ipo.soldPct)}%` }} />
        </div>
        <div className="vm-ipo-sold-line">
          <span>{fmtNum(n(ipo.soldShares))} of {fmtNum(n(ipo.sharesForSale))} shares sold ({ipo.soldPct}%)</span>
          <span>Floor {fmtPrice(n(ipo.floorPriceUsd))}</span>
        </div>
      </div>
      <div className="vm-ipo-go">{live ? "Place a bid" : "View"}</div>
    </Link>
  );
}
