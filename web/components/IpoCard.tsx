import Link from "next/link";
import type { Ipo } from "@/lib/api-types";
import { fmtDate, fmtNum, fmtSharePrice, fmtUsd } from "@/lib/format";
import { n, ticker } from "@/lib/num";
import { Countdown } from "./Countdown";
import { AgentMark, Pill } from "./ui";

export function IpoCard({ ipo, previous }: { ipo: Ipo; previous?: string | null }) {
  const label = ipo.agent.replace(/\.vouchmarket\.eth$/, "");
  const live = ipo.status === "auction";
  return (
    <Link href={`/agents/${label}`} className="group block rounded-2xl border border-line bg-surface p-5 transition-colors hover:border-faint">
      <div className="flex items-start gap-3">
        <AgentMark label={label} size={40} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[16px] font-semibold">{ticker(label)}</span>
            {live ? <Pill tone="live"><span className="pulse-dot h-1.5 w-1.5 rounded-full bg-up" />Auction live</Pill> : <Pill>{ipo.status === "scheduled" ? "Scheduled" : "Ended"}</Pill>}
          </div>
          <div className="truncate text-[13px] text-muted">{ipo.agent}</div>
          {previous ? <div className="mt-0.5 text-[12px] text-muted">Relists {previous.replace(/\.vouchmarket\.eth$/, "")}, which was delisted</div> : null}
        </div>
        <div className="text-right">
          <div className="text-[12px] text-muted">{live ? "Ends in" : ipo.status === "scheduled" ? "Starts in" : "Ended"}</div>
          {live || ipo.status === "scheduled" ? <Countdown to={ipo.status === "scheduled" ? ipo.startsAt : ipo.endsAt} className="text-[15px] font-semibold" /> : <div className="num text-[15px] font-semibold">{fmtDate(ipo.endsAt)}</div>}
        </div>
      </div>
      <div className="mt-5 grid grid-cols-3 gap-3">
        <div>
          <div className="text-[12px] text-muted">Clearing price</div>
          <div className="num text-[22px] font-semibold tracking-tight">{fmtSharePrice(n(ipo.clearingPriceUsd))}</div>
        </div>
        <div>
          <div className="text-[12px] text-muted">Raised</div>
          <div className="num text-[17px] font-semibold">{fmtUsd(n(ipo.raisedUsd), 0)}</div>
        </div>
        <div>
          <div className="text-[12px] text-muted">Bidders</div>
          <div className="num text-[17px] font-semibold">{ipo.bidders}</div>
        </div>
      </div>
      <div className="mt-4">
        <div className="h-1.5 overflow-hidden rounded-full bg-surface-2">
          <div className="h-full rounded-full bg-ink" style={{ width: `${Math.min(100, ipo.soldPct)}%` }} />
        </div>
        <div className="mt-1.5 flex justify-between text-[12px] text-muted">
          <span className="num">{fmtNum(n(ipo.soldShares))} of {fmtNum(n(ipo.sharesForSale))} shares sold ({ipo.soldPct}%)</span>
          <span className="num">Floor {fmtSharePrice(n(ipo.floorPriceUsd))}</span>
        </div>
      </div>
      <div className="mt-4 inline-flex h-10 items-center rounded-full bg-accent px-5 text-[14px] font-semibold text-accent-ink">{live ? "Place a bid" : "View"}</div>
    </Link>
  );
}
