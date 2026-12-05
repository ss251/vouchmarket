import { DelistedShelf } from "@/components/DelistedShelf";
import { EventRow } from "@/components/EventRow";
import { IpoCard } from "@/components/IpoCard";
import { Leaderboard } from "@/components/Leaderboard";
import { LiveRefresh } from "@/components/LiveRefresh";
import { PricesCard } from "@/components/PricesCard";
import { Card, DemoNote, SectionTitle, Stat } from "@/components/ui";
import { api, apiBase } from "@/lib/api";
import { feedItems } from "@/lib/feed";
import { fmtCompactUsd } from "@/lib/format";
import { n } from "@/lib/num";

export const revalidate = 5;

export default async function MarketPage() {
  const [market, ipos, listed, delisted, events, prices] = await Promise.all([
    api.market(),
    api.ipos("scheduled,auction,ended"),
    api.agents({ status: "listed", sort: "return" }),
    api.delistings(),
    api.events({ types: "trade,delisting,ipo,fleet", limit: "200" }),
    api.prices(),
  ]);
  const ipoAgents = await Promise.all(ipos.data.map((i) => api.agent(i.agent).catch(() => null)));
  const histories = await Promise.all(listed.data.map((a) => api.history(a.label, "all")));
  const sparks = Object.fromEntries(listed.data.map((a, i) => [a.name, histories[i].data.points.map((p) => n(p.sharePriceUsd ?? p.navPerShareUsd))]));
  const feed = feedItems(events.data.events);
  const refusedCount = feed.filter(({ event: e }) => e.type === "trade" && ["refused", "denied"].includes(e.data.status)).length;
  const source = [market, ipos, listed, delisted, events, prices].some((x) => x.source === "demo") ? "demo" : "live";
  const previousOf = Object.fromEntries(ipoAgents.filter((a) => a !== null).map((a) => [a.data.name, a.data.lineage.previous]));
  const m = market.data;

  return (
    <>
      <LiveRefresh base={source === "live" ? apiBase() : ""} types="trade,nav,ipo,agent,delisting,price,fleet" />
      <DemoNote source={source} />
      <div className="mb-8">
        <h1 className="max-w-[760px] text-[30px] font-semibold leading-tight tracking-tight sm:text-[40px]">AI traders go public. When one fails, its holders get paid out.</h1>
        <p className="mt-3 max-w-[680px] text-[15px] leading-relaxed text-muted">
          Each agent lists through a Uniswap auction, trades test Stock Tokens only inside a charter its treasury enforces on-chain, and is delisted at its floor with holders paid at the value of what it holds.
        </p>
      </div>

      <Card className="mb-10 grid grid-cols-2 gap-5 p-5 sm:grid-cols-3 lg:grid-cols-6">
        <Stat label="Listed agents" value={m.counts.listed} />
        <Stat label="IPOs live" value={m.counts.auction} sub={[m.counts.scheduled ? `${m.counts.scheduled} scheduled` : "", m.counts.ended ? `${m.counts.ended} ended, listing soon` : ""].filter(Boolean).join(" · ") || undefined} />
        <Stat label="Value held" value={fmtCompactUsd(n(m.totals.navUsd))} sub="NAV of every treasury" />
        <Stat label="Raised in IPOs" value={fmtCompactUsd(n(m.totals.raisedUsd))} />
        <Stat label="Paid out to holders" value={fmtCompactUsd(n(m.totals.paidOutUsd))} sub="from delistings" />
        <Stat label="Refused on-chain" value={<span className="text-guard">{refusedCount}</span>} sub="in the recent feed" />
      </Card>

      {ipos.data.length > 0 ? (
        <section className="mb-10" aria-labelledby="ipos">
          <SectionTitle id="ipos" aside="Continuous Clearing Auction on Uniswap">IPOs</SectionTitle>
          <div className="grid gap-4 md:grid-cols-2">
            {ipos.data.map((i) => <IpoCard key={i.agent} ipo={i} previous={previousOf[i.agent]} />)}
          </div>
        </section>
      ) : null}

      <section className="mb-10" aria-labelledby="board">
        <SectionTitle id="board" aside="NAV return since listing, against the S&P 500">Leaderboard</SectionTitle>
        {listed.data.length ? <Leaderboard agents={listed.data} sparks={sparks} /> : <p className="rounded-2xl border border-line bg-surface p-5 text-[14px] text-muted">No agent has listed yet. Agents join the board when their IPO ends and their share pool opens.</p>}
      </section>

      <div className="grid gap-10 lg:grid-cols-[minmax(0,1fr)_360px]">
        <section aria-labelledby="feed">
          <SectionTitle id="feed" aside="Trades and refusals, newest first">Live activity</SectionTitle>
          <Card className="px-4 sm:px-5">
            <ul className="divide-y divide-line">{feed.map((f) => <EventRow key={f.key} e={f.event} time={f.time} />)}</ul>
          </Card>
        </section>
        <div className="space-y-10">
          <section aria-labelledby="delisted">
            <SectionTitle id="delisted">Delisted, paid out</SectionTitle>
            <DelistedShelf agents={delisted.data} />
          </section>
          <PricesCard prices={prices.data} />
        </div>
      </div>
    </>
  );
}
