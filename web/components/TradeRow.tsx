import type { Trade } from "@/lib/api-types";
import { fmtNum, fmtUsd } from "@/lib/format";
import { n } from "@/lib/num";
import { refusalTitle } from "@/lib/refusals";
import { IconClock, IconDown, IconShield, IconUp, IconX } from "./Icons";
import { TimeAgo } from "./TimeAgo";
import { AgentLink, ExtLink, Pill } from "./ui";

function qty(q: string) {
  const x = n(q);
  return Number.isInteger(x) ? fmtNum(x) : fmtNum(x, 2);
}

export function TradeRow({ t, showAgent = true }: { t: Trade; showAgent?: boolean }) {
  const verb = t.side === "buy" ? "buy" : "sell";
  const done = t.status === "filled" || t.status === "approved";
  const refused = t.status === "refused" || t.status === "denied" || t.status === "expired";
  const held = t.status === "held";
  const icon = refused ? (
    <span className="flex h-9 w-9 items-center justify-center rounded-full bg-guard-bg text-guard"><IconShield className="h-[18px] w-[18px]" /></span>
  ) : held ? (
    <span className="flex h-9 w-9 items-center justify-center rounded-full bg-held-bg text-held"><IconClock className="h-[18px] w-[18px]" /></span>
  ) : (
    <span className={`flex h-9 w-9 items-center justify-center rounded-full ${t.side === "buy" ? "bg-up-bg text-up" : "bg-down-bg text-down"}`}>
      {t.side === "buy" ? <IconUp className="h-4 w-4" /> : <IconDown className="h-4 w-4" />}
    </span>
  );
  const who = showAgent ? <AgentLink name={t.agent} /> : <span className="font-semibold">{t.agent.replace(/\.vouchmarket\.eth$/, "")}</span>;
  const headline = done ? (
    <>{who} {t.side === "buy" ? "bought" : "sold"} {qty(t.quantity)} {t.symbol}</>
  ) : (
    <>{who} {held ? "asked to" : "tried to"} {verb} {qty(t.quantity)} {t.symbol}</>
  );
  const status = refused ? (
    <Pill tone="guard"><IconX className="h-3 w-3" /> {t.status === "refused" ? "Refused on-chain" : t.status === "denied" ? "Denied by sponsor" : "Approval expired"}</Pill>
  ) : held ? (
    <Pill tone="held">Held for the sponsor</Pill>
  ) : t.status === "approved" ? (
    <Pill tone="up">Approved, filled</Pill>
  ) : null;
  const price = t.fillPriceUsd ?? t.reporterPriceUsd;

  return (
    <li className="flex gap-3 py-4" data-trade-status={t.status}>
      {icon}
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          <div className="text-[15px] leading-snug">{headline} {status}</div>
          <div className={`num text-[15px] font-semibold ${refused ? "text-faint line-through decoration-1" : ""}`}>{fmtUsd(n(t.notionalUsd))}</div>
        </div>
        <div className="mt-0.5 text-[13px] text-muted">
          {price ? <>{done ? "at" : "near"} <span className="num">{fmtUsd(n(price))}</span> · </> : null}
          <TimeAgo iso={t.time} />
          {t.tx && !t.tx.hash.startsWith("0xdeadbeef") ? <> · <ExtLink href={t.tx.url}>{refused ? "reverted tx" : "tx"}</ExtLink></> : null}
        </div>

        {t.refusal ? (
          <div className="mt-2.5 rounded-xl border border-guard-line bg-guard-bg px-3 py-2.5">
            <div className="text-[14px] font-semibold text-guard">{refusalTitle(t.refusal.code)}</div>
            <div className="mt-0.5 text-[14px] text-ink">{t.refusal.message}</div>
            <div className="mt-1 break-all font-mono text-[11.5px] text-muted">{t.refusal.revert}</div>
          </div>
        ) : null}
        {held ? (
          <div className="mt-2.5 rounded-xl border border-line bg-held-bg px-3 py-2.5 text-[14px]">
            <span className="font-semibold text-held">Above the automatic limit.</span> The treasury holds this trade until the sponsor approves or denies it.
          </div>
        ) : null}

        <p className="mt-2 text-[14px] leading-relaxed text-muted">
          <span className="font-medium text-ink">Agent&apos;s reason: </span>{t.reason}
        </p>

        {t.realMarket && done ? (
          <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] text-muted">
            <span className="rounded-md bg-surface-2 px-1.5 py-0.5 font-medium text-ink">Real-market check</span>
            <span>Same order on {t.realMarket.venue}: <span className="num text-ink">{fmtUsd(n(t.realMarket.sameOrderUsd))}</span></span>
            <span className="num">({t.realMarket.diffBps} bps from the fill)</span>
          </div>
        ) : null}
      </div>
    </li>
  );
}
