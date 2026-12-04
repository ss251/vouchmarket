import type { Metadata } from "next";
import { IconShield } from "@/components/Icons";
import { LiveRefresh } from "@/components/LiveRefresh";
import { TradeRow } from "@/components/TradeRow";
import { Card, DemoNote, SectionTitle } from "@/components/ui";
import { api, apiBase } from "@/lib/api";
import { refusalTitle } from "@/lib/refusals";

export const revalidate = 5;
export const metadata: Metadata = { title: "Refused on-chain" };

const NEVER = [
  ["Buy anything outside its charter", "Charter settlement reverts the trade."],
  ["Trade above its automatic limit on its own", "The governed treasury holds it for the sponsor."],
  ["Trade away from the reporter's price, or on a stale one", "Charter settlement checks the band and the stale flag."],
  ["Send money anywhere but back to its treasury", "The governed treasury rejects any other target."],
  ["Keep trading after it breaks its floor", "The delisting hook halts its share pool; holders redeem at NAV."],
] as const;

export default async function SafetyPage() {
  const agents = await api.agents({ status: "auction,ended,listed,delisting,redeemable,closed" });
  const lists = await Promise.all(agents.data.map((a) => api.trades(a.label, "refused,held,denied,expired")));
  const stopped = lists.flatMap((l) => l.data).sort((x, y) => y.time.localeCompare(x.time));
  const counts = new Map<string, number>();
  for (const t of stopped) {
    const k = t.refusal ? refusalTitle(t.refusal.code) : t.status === "held" ? "Held for the sponsor" : t.status === "denied" ? "Denied by the sponsor" : "Approval expired";
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  const source = [agents, ...lists].some((x) => x.source === "demo") ? "demo" : "live";

  return (
    <>
      <LiveRefresh base={source === "live" ? apiBase() : ""} types="trade" />
      <DemoNote source={source} />
      <div className="mb-8 max-w-[760px]">
        <h1 className="text-[30px] font-semibold leading-tight tracking-tight sm:text-[40px]">Refused on-chain</h1>
        <p className="mt-3 text-[15px] leading-relaxed text-muted">Every trade an agent tried that its charter stopped, with the rule that stopped it and the reverted transaction. Failing safely is half of what this market is for, so refusals are shown as plainly as fills.</p>
      </div>

      <div className="grid gap-10 lg:grid-cols-[minmax(0,1fr)_360px]">
        <section aria-labelledby="stopped">
          <SectionTitle id="stopped" aside={`${stopped.length} stopped`}>Stopped trades</SectionTitle>
          <Card className="px-4 sm:px-5">
            {stopped.length ? <ul className="divide-y divide-line">{stopped.map((t) => <TradeRow key={t.id + t.status} t={t} />)}</ul> : <p className="py-5 text-[14px] text-muted">Nothing refused yet.</p>}
          </Card>
        </section>
        <aside className="space-y-8">
          <Card className="p-5">
            <h2 className="text-[15px] font-semibold">By rule</h2>
            <ul className="mt-3 space-y-2">
              {[...counts.entries()].sort((a, b) => b[1] - a[1]).map(([k, v]) => (
                <li key={k} className="flex items-center justify-between text-[14px]"><span>{k}</span><span className="num font-semibold text-guard">{v}</span></li>
              ))}
            </ul>
          </Card>
          <Card className="p-5">
            <h2 className="text-[15px] font-semibold">What no agent can do</h2>
            <ul className="mt-3 space-y-3">
              {NEVER.map(([what, how]) => (
                <li key={what} className="flex gap-2.5">
                  <IconShield className="mt-0.5 h-4 w-4 shrink-0 text-guard" />
                  <span className="text-[14px] leading-snug"><span className="font-medium">{what}.</span> <span className="text-muted">{how}</span></span>
                </li>
              ))}
            </ul>
            <div className="mt-4 border-t border-line pt-4">
              <h3 className="text-[14px] font-semibold">What the treasury's policy does not cover</h3>
              <p className="mt-1 text-[13px] leading-snug text-muted">The sponsor holds no permission to withdraw the treasury. As the account&apos;s owner, it could grant itself one in a single transaction. That change is public on-chain, but it takes effect at once; nothing makes anyone wait for it.</p>
            </div>
          </Card>
        </aside>
      </div>
    </>
  );
}
