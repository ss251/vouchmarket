import type { Delisting, Ipo, MarketEvent, Trade } from "@/lib/api-types";
import { fmtSharePrice, fmtUsd } from "@/lib/format";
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

export function EventRow({ e }: { e: MarketEvent }) {
  if (e.type === "trade") return <TradeRow t={e.data as Trade} />;
  if (e.type === "delisting") {
    const d = e.data as Delisting;
    return (
      <Simple time={e.time} tone="bg-surface-2 text-ink" icon={<IconHalt className="h-[18px] w-[18px]" />}>
        <AgentLink name={e.agent ?? ""} /> was delisted <Pill>Pool halted</Pill>
        <p className="mt-1 text-[14px] text-muted">{d.message}{d.redemption ? ` Holders redeem at ${fmtSharePrice(n(d.redemption.payoutPerShareUsd))} a share.` : ""}</p>
      </Simple>
    );
  }
  if (e.type === "ipo") {
    const i = e.data as Ipo;
    return (
      <Simple time={e.time} tone="bg-surface-2 text-ink" icon={<IconGavel className="h-[18px] w-[18px]" />}>
        <AgentLink name={i.agent} /> {i.status === "listed" ? "listed" : "opened its IPO auction"}
        <p className="mt-1 text-[14px] text-muted">
          {i.status === "listed" && i.result ? `Cleared at ${fmtSharePrice(n(i.result.finalPriceUsd))}; ${fmtUsd(n(i.result.toTreasuryUsd), 0)} went to its treasury.` : `${n(i.sharesForSale).toLocaleString("en-US")} shares from a ${fmtSharePrice(n(i.floorPriceUsd))} floor. Everyone pays the same clearing price.`}
        </p>
      </Simple>
    );
  }
  if (e.type === "fleet") {
    const x = e.data as { kind: string; name: string; previous: string | null };
    return (
      <Simple time={e.time} tone="bg-surface-2 text-ink" icon={<span className="text-[13px] font-semibold">v2</span>}>
        <AgentLink name={x.name} /> {x.kind === "spawned" ? "was spawned" : x.kind === "listed" ? "was listed" : "was removed"}
        {x.previous ? <p className="mt-1 text-[14px] text-muted">It replaces {x.previous.replace(/\.vouchmarket\.eth$/, "")} under vouchmarket.eth.</p> : null}
      </Simple>
    );
  }
  return null;
}
