import type { Delisting, Ipo, MarketEvent, Trade } from "@/lib/api-types";
import { fmtDate, fmtSharePrice, fmtUsd } from "@/lib/format";
import { n } from "@/lib/num";
import { IconGavel, IconHalt } from "./Icons";
import { TimeAgo } from "./TimeAgo";
import { TradeRow } from "./TradeRow";
import { AgentLink, Pill } from "./ui";

function Simple({ icon, tone, children, time }: { icon: React.ReactNode; tone: string; children: React.ReactNode; time: string }) {
  return (
    <li className="flex gap-3 py-4">
      <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full ${tone}`}>{icon}</span>
      <div className="min-w-0 flex-1 text-[15px] leading-snug">
        {children}
        <div className="mt-0.5 text-[13px] text-muted"><TimeAgo iso={time} /></div>
      </div>
    </li>
  );
}

export function EventRow({ e, time = e.time }: { e: MarketEvent; time?: string }) {
  if (e.type === "trade") return <TradeRow t={e.data as Trade} />;
  if (e.type === "delisting") {
    const d = e.data as Delisting;
    const r = d.redemption;
    const paid = r && r.holdersPaid > 0 ? `; ${fmtUsd(n(r.paidUsd), 0)} paid to ${r.holdersPaid} ${r.holdersPaid === 1 ? "holder" : "holders"}` : "";
    return (
      <Simple time={time} tone="bg-surface-2 text-ink" icon={<IconHalt className="h-[18px] w-[18px]" />}>
        <span data-delisting={e.agent}><AgentLink name={e.agent ?? ""} /> was delisted <Pill>Pool halted</Pill></span>
        <p className="mt-1 text-[14px] text-muted">{d.message}{r ? ` Holders redeem at ${fmtSharePrice(n(r.payoutPerShareUsd))} a share${paid}.` : ""}</p>
      </Simple>
    );
  }
  if (e.type === "ipo") {
    const i = e.data as Ipo;
    const shares = n(i.sharesForSale).toLocaleString("en-US");
    const sold = `${n(i.soldShares).toLocaleString("en-US")} of ${shares} shares sold`;
    const [what, detail] = {
      scheduled: [" scheduled its IPO", `Bidding opens ${fmtDate(i.startsAt)}: ${shares} shares from a ${fmtSharePrice(n(i.floorPriceUsd))} floor.`],
      auction: [" opened its IPO auction", `${shares} shares from a ${fmtSharePrice(n(i.floorPriceUsd))} floor. Everyone pays the same clearing price.`],
      ended: ["'s IPO auction ended", `${n(i.clearingPriceUsd) > 0 ? `Cleared at ${fmtSharePrice(n(i.clearingPriceUsd))}; ` : ""}${sold}, ${fmtUsd(n(i.raisedUsd), 0)} raised. Its share pool opens next.`],
      listed: [" listed", i.result ? `Cleared at ${fmtSharePrice(n(i.result.finalPriceUsd))}; ${fmtUsd(n(i.result.toTreasuryUsd), 0)} went to its treasury.` : `${sold}; its share pool is open.`],
      failed: ["'s IPO failed", `It raised ${fmtUsd(n(i.raisedUsd), 0)} of its ${fmtUsd(n(i.minRaiseUsd), 0)} minimum, so bidders take their money back.`],
    }[i.status];
    return (
      <Simple time={time} tone="bg-surface-2 text-ink" icon={<IconGavel className="h-[18px] w-[18px]" />}>
        <span data-ipo-status={i.status}><AgentLink name={i.agent} />{what}</span>
        <p className="mt-1 text-[14px] text-muted">{detail}</p>
      </Simple>
    );
  }
  if (e.type === "fleet") {
    const x = e.data as { kind: string; name: string; previous: string | null };
    return (
      <Simple time={time} tone="bg-surface-2 text-ink" icon={<span className="text-[13px] font-semibold">v2</span>}>
        <AgentLink name={x.name} /> {x.kind === "spawned" ? "was spawned" : x.kind === "listed" ? "was listed" : "was removed"}
        {x.previous ? <p className="mt-1 text-[14px] text-muted">It replaces {x.previous.replace(/\.vouchmarket\.eth$/, "")} under vouchmarket.eth.</p> : null}
      </Simple>
    );
  }
  return null;
}
