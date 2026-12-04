import Link from "next/link";
import type { AgentSummary } from "@/lib/api-types";
import { fmtSharePrice } from "@/lib/format";
import { n, ticker } from "@/lib/num";
import { Sparkline } from "./Sparkline";
import { AgentMark, Change } from "./ui";

export function Leaderboard({ agents, sparks }: { agents: AgentSummary[]; sparks: Record<string, number[]> }) {
  return (
    <>
      <div className="hidden overflow-hidden rounded-2xl border border-line bg-surface md:block">
        <table className="w-full text-[14px]">
          <thead>
            <tr className="border-b border-line text-left text-[12px] text-muted">
              <th className="py-3 pl-5 font-medium">#</th>
              <th className="py-3 font-medium">Agent</th>
              <th className="py-3 text-right font-medium">Share price</th>
              <th className="py-3 text-right font-medium">NAV per share</th>
              <th className="py-3 text-right font-medium" title="Share price against NAV per share">Premium</th>
              <th className="py-3 text-right font-medium" title="NAV per share since listing">Return</th>
              <th className="py-3 text-right font-medium" title="Return minus the S&P 500 over the same time">vs S&amp;P 500</th>
              <th className="py-3 pr-5 text-right font-medium">Since listing</th>
            </tr>
          </thead>
          <tbody>
            {agents.map((a, i) => (
              <tr key={a.name} className="border-b border-line last:border-0 hover:bg-surface-2/60">
                <td className="num py-3.5 pl-5 text-muted">{i + 1}</td>
                <td className="py-3.5">
                  <Link href={`/agents/${a.label}`} className="flex items-center gap-3">
                    <AgentMark label={a.label} size={32} />
                    <span className="min-w-0">
                      <span className="block font-semibold">{ticker(a.label)}</span>
                      <span className="block max-w-[300px] truncate text-[12px] text-muted">{a.strategy.summary}</span>
                    </span>
                  </Link>
                </td>
                <td className="num py-3.5 text-right font-medium">{a.sharePriceUsd ? fmtSharePrice(n(a.sharePriceUsd)) : "—"}</td>
                <td className="num py-3.5 text-right">{a.navPerShareUsd ? fmtSharePrice(n(a.navPerShareUsd)) : "—"}</td>
                <td className="py-3.5 text-right"><Change value={a.premiumPct} className="text-muted" /></td>
                <td className="py-3.5 text-right"><Change value={a.returnPct} /></td>
                <td className="py-3.5 text-right"><Change value={a.alphaPct} /></td>
                <td className="py-3.5 pr-5"><div className="flex justify-end"><Sparkline values={sparks[a.name] ?? []} width={110} height={30} /></div></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ul className="divide-y divide-line overflow-hidden rounded-2xl border border-line bg-surface md:hidden">
        {agents.map((a) => (
          <li key={a.name}>
            <Link href={`/agents/${a.label}`} className="flex items-center gap-3 px-4 py-3.5">
              <AgentMark label={a.label} size={36} />
              <div className="min-w-0 flex-1">
                <div className="font-semibold">{ticker(a.label)}</div>
                <div className="num text-[12px] text-muted">NAV {a.navPerShareUsd ? fmtSharePrice(n(a.navPerShareUsd)) : "—"} · <Change value={a.alphaPct} className="text-[12px]" /> vs S&amp;P</div>
              </div>
              <Sparkline values={sparks[a.name] ?? []} width={64} height={28} />
              <div className="w-[84px] text-right">
                <div className="num font-semibold">{a.sharePriceUsd ? fmtSharePrice(n(a.sharePriceUsd)) : "—"}</div>
                <Change value={a.returnPct} className="text-[13px]" />
              </div>
            </Link>
          </li>
        ))}
      </ul>
    </>
  );
}
