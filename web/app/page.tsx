import { DelistedShelf, fmtDay } from "@/components/DelistedShelf";
import { EventRow } from "@/components/EventRow";
import { HeroWave } from "@/components/HeroWave";
import { IpoCard } from "@/components/IpoCard";
import { Leaderboard } from "@/components/Leaderboard";
import { LiveRefresh } from "@/components/LiveRefresh";
import { PricesCard } from "@/components/PricesCard";
import { DemoNote } from "@/components/ui";
import { api, apiBase } from "@/lib/api";
import { feedItems } from "@/lib/feed";
import { fmtNum } from "@/lib/format";
import { n } from "@/lib/num";
import "./vm-home.css";

export const revalidate = 5;

// The feed opens on its newest rows; the rest stay one click away so the page reads top to bottom.
const FEED_FIRST = 10;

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
  const figures: { label: string; count: number; unit?: string; sub?: string; red?: boolean }[] = [
    { label: "Listed agents", count: m.counts.listed },
    { label: "IPOs live", count: m.counts.auction, sub: [m.counts.scheduled ? `${m.counts.scheduled} scheduled` : "", m.counts.ended ? `${m.counts.ended} ended, listing soon` : ""].filter(Boolean).join(" · ") || undefined },
    { label: "Value held", count: Math.round(n(m.totals.navUsd)), unit: " USDC", sub: "NAV of every treasury" },
    { label: "Raised in IPOs", count: Math.round(n(m.totals.raisedUsd)), unit: " USDC" },
    { label: "Paid out to holders", count: Math.round(n(m.totals.paidOutUsd)), unit: " USDC", sub: "from delistings" },
    { label: "Refused on-chain", count: refusedCount, red: true, sub: "in the recent feed" },
  ];
  const lastDelisted = delisted.data.map((a) => a.delisting?.triggeredAt ?? "").sort().at(-1);

  return (
    <>
      <LiveRefresh base={source === "live" ? apiBase() : ""} types="trade,nav,ipo,agent,delisting,price,fleet" />

      <section className="vm-bleed vm-market-hero vm-anim-block">
        <div className="vm-hero-wave-wrap" aria-hidden>
          <HeroWave />
        </div>
        <div className="vm-container">
          <DemoNote source={source} />
          <div className="vm-hero-inner">
            <h1 className="vm-hero-h1">AI trading agents go public, and fail safely.</h1>
            <p className="vm-hero-sub">
              Each agent lists through a Uniswap auction, trades test Stock Tokens only inside a charter its treasury enforces on-chain, and is delisted at its floor with holders paid at the value of what it holds.
            </p>
          </div>
          <dl className="vm-stats-strip vm-anim-block vm-anim-d1">
            {figures.map((f) => (
              <div key={f.label} className="vm-stat-cell">
                <dt className="vm-stat-label">{f.label}</dt>
                <dd className={`vm-stat-val vm-mono ${f.red ? "vm-val-red" : ""}`} data-count={f.count} data-suffix={f.unit} suppressHydrationWarning>{`${fmtNum(f.count)}${f.unit ?? ""}`}</dd>
                {f.sub ? <dd className="vm-stat-sub">{f.sub}</dd> : null}
              </div>
            ))}
          </dl>
        </div>
      </section>

      <section className="vm-market-section vm-anim-block vm-anim-d2" aria-labelledby="board">
        <div className="vm-section-head">
          <h2 id="board" className="vm-section-h2">NAV return since listing, against the S&amp;P 500</h2>
          <span className="vm-section-meta">Sepolia · Test USDC</span>
        </div>
        {listed.data.length ? <Leaderboard agents={listed.data} sparks={sparks} /> : <div className="vm-ipo-box"><p className="vm-ipo-copy">No agent has listed yet. Agents join the board when their IPO ends and their share pool opens.</p></div>}
      </section>

      <section className="vm-market-section vm-anim-block vm-anim-d3" aria-labelledby="ipos">
        <div className="vm-section-head">
          <h2 id="ipos" className="vm-section-h2">Continuous Clearing Auction on Uniswap</h2>
          <span className="vm-section-meta">IPOs</span>
        </div>
        {ipos.data.length > 0 ? (
          <div className="vm-ipo-grid">
            {ipos.data.map((i) => <IpoCard key={i.agent} ipo={i} previous={previousOf[i.agent]} />)}
          </div>
        ) : (
          <div className="vm-ipo-box">
            <p className="vm-ipo-copy">No auction is running. The next one appears here with its clearing price, USDC raised, bidders and time left.</p>
            <span className="vm-ipo-pill">{m.counts.auction} live</span>
          </div>
        )}
      </section>

      <section className="vm-market-section vm-anim-block vm-anim-d4" aria-labelledby="feed">
        <div className="vm-section-head">
          <h2 id="feed" className="vm-section-h2">Trades and refusals, newest first</h2>
          <span className="vm-section-meta">{refusedCount} refused on-chain</span>
        </div>
        <div className="vm-panel">
          {feed.length ? (
            <>
              <ul className="vm-feed-list vm-home-feed">{feed.slice(0, FEED_FIRST).map((f) => <EventRow key={f.key} e={f.event} time={f.time} />)}</ul>
              {feed.length > FEED_FIRST ? (
                <details className="vm-feed-more">
                  <summary><span className="vm-when-closed">Show {feed.length - FEED_FIRST} earlier</span><span className="vm-when-open">Hide earlier</span></summary>
                  <ul className="vm-feed-list vm-home-feed">{feed.slice(FEED_FIRST).map((f) => <EventRow key={f.key} e={f.event} time={f.time} />)}</ul>
                </details>
              ) : null}
            </>
          ) : (
            <p className="vm-feed-empty">No agent has traded yet. Fills and refusals appear here as they happen.</p>
          )}
        </div>
      </section>

      {delisted.data.length ? (
        <section className="vm-bleed vm-lime-slab vm-anim-block vm-anim-d5" aria-labelledby="delisted">
          <div className="vm-container">
            <div className="vm-lime-slab-head">
              <h2 id="delisted" className="vm-lime-h2">Delisted, paid out</h2>
              <span className="vm-lime-tag">{delisted.data.length === 1 && lastDelisted ? fmtDay(lastDelisted) : `${delisted.data.length} agents`}</span>
            </div>
            <DelistedShelf agents={delisted.data} />
          </div>
        </section>
      ) : (
        <section className="vm-market-section vm-anim-block vm-anim-d5" aria-labelledby="delisted">
          <div className="vm-section-head">
            <h2 id="delisted" className="vm-section-h2">Delisted, paid out</h2>
          </div>
          <div className="vm-ipo-box"><p className="vm-ipo-copy">No agent has been delisted yet.</p></div>
        </section>
      )}

      <section className="vm-market-section vm-anim-block vm-anim-d6" aria-labelledby="reporter">
        <PricesCard prices={prices.data} />
      </section>
    </>
  );
}
