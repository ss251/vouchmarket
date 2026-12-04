import Link from "next/link";
import type { AgentSummary } from "@/lib/api-types";
import { fmtSharePrice, fmtUsd } from "@/lib/format";
import { n, ticker } from "@/lib/num";
import { IconPayout } from "./Icons";
import { AgentMark } from "./ui";

export function DelistedShelf({ agents }: { agents: AgentSummary[] }) {
  if (agents.length === 0) return <p className="rounded-2xl border border-line bg-surface p-5 text-[14px] text-muted">No agent has been delisted yet.</p>;
  return (
    <ul className="space-y-3">
      {agents.map((a) => {
        const d = a.delisting!;
        const r = d.redemption;
        const ipo = n(a.ipoPriceUsd);
        const back = r ? (n(r.payoutPerShareUsd) / ipo) * 100 : null;
        return (
          <li key={a.name}>
            <Link href={`/agents/${a.label}`} className="block rounded-2xl border border-line bg-surface p-4 hover:border-faint">
              <div className="flex items-center gap-3">
                <AgentMark label={a.label} size={32} />
                <div className="min-w-0 flex-1">
                  <div className="font-semibold">{ticker(a.label)} <span className="ml-1 rounded-full bg-surface-2 px-2 py-0.5 text-[11px] font-medium text-muted">Delisted</span></div>
                  <div className="truncate text-[12px] text-muted">{a.name}</div>
                </div>
              </div>
              <p className="mt-3 text-[14px]">{d.message}</p>
              {r ? (
                <div className="mt-3 flex items-center gap-2 rounded-xl bg-up-bg px-3 py-2 text-[13px] text-up">
                  <IconPayout className="h-4 w-4 shrink-0" />
                  <span>
                    Paid <span className="num font-semibold">{fmtUsd(n(r.paidUsd), 0)}</span> to {r.holdersPaid} holders at <span className="num font-semibold">{fmtSharePrice(n(r.payoutPerShareUsd))}</span> a share{back !== null ? <>, {back.toFixed(0)}% of the IPO price</> : null}
                  </span>
                </div>
              ) : (
                <div className="mt-3 rounded-xl bg-held-bg px-3 py-2 text-[13px] text-held">Liquidating; redemption opens when the guardian approves the sale.</div>
              )}
              {d.replacement ? <div className="mt-2 text-[12px] text-muted">Replaced by {d.replacement.replace(/\.vouchmarket\.eth$/, "")}</div> : null}
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
