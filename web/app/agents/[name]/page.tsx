import "@/app/vm-agent.css";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { CharterCard, EnsCard, EnsChecks, TreasuryCard } from "@/components/AgentRail";
import { AgentPermissions } from "@/components/AgentPermissions";
import { BidPanel } from "@/components/BidPanel";
import { Countdown } from "@/components/Countdown";
import { DemandChart } from "@/components/DemandChart";
import { Holdings, sharedCap } from "@/components/Holdings";
import { LiveRefresh } from "@/components/LiveRefresh";
import { StickyRail } from "@/components/StickyRail";
import { PriceChart } from "@/components/PriceChart";
import { RedeemButton } from "@/components/RedeemButton";
import { TradePanel } from "@/components/TradePanel";
import { TradeRow } from "@/components/TradeRow";
import { AgentMark, Change, DemoNote, ExtLink, Pill } from "@/components/ui";
import { api, apiBase, getOrNull } from "@/lib/api";
import { primaryNames } from "@/lib/ens-live";
import { dedupeFills } from "@/lib/feed";
import type { Agent, AgentStatus, Delisting, Ipo } from "@/lib/api-types";
import { fmtNum, fmtPct, fmtPrice, fmtStamp, fmtUsdc } from "@/lib/format";
import { n, ticker } from "@/lib/num";

export const revalidate = 5;

type Props = { params: Promise<{ name: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { name } = await params;
  return { title: `${ticker(decodeURIComponent(name).replace(/\.vouchmarket\.eth$/, ""))}` };
}

const STATUS: Record<AgentStatus, { text: string; tone: "live" | "neutral" | "held" | "guard" }> = {
  scheduled: { text: "IPO scheduled", tone: "neutral" },
  auction: { text: "IPO live", tone: "live" },
  ended: { text: "IPO ended", tone: "neutral" },
  listed: { text: "Listed", tone: "live" },
  delisting: { text: "Delisting", tone: "held" },
  redeemable: { text: "Delisted, redeeming", tone: "neutral" },
  closed: { text: "Delisted, closed", tone: "neutral" },
  failed: { text: "IPO failed", tone: "guard" },
};

const isDelisted = (s: AgentStatus) => s === "delisting" || s === "redeemable" || s === "closed";
const short = (name: string) => name.replace(/\.vouchmarket\.eth$/, "");

// Figures in the frames' notation; a value the API has not sent yet reads as a dash, never as NaN.
const SHARES = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });
const usdc = (x: number, digits = 0) => (Number.isFinite(x) ? fmtUsdc(x, digits) : "—");
const price = (x: number) => (Number.isFinite(x) ? fmtPrice(x) : "—");
const shares = (x: number) => (Number.isFinite(x) ? `${SHARES.format(x)} shares` : "—");
const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

function Stamp({ iso }: { iso: string }) {
  return <time dateTime={iso} title={new Date(iso).toUTCString()}>{fmtStamp(iso)}</time>;
}

function Figure({ label, value, sub, prose = false, cell = "vm-stat-cell" }: { label: string; value: ReactNode; sub?: ReactNode; prose?: boolean; cell?: string }) {
  return (
    <div className={cell}>
      <div className="vm-stat-label">{label}</div>
      <div className="vm-stat-val vm-mono">{value}</div>
      {sub ? <div className={`vm-stat-sub${prose ? "" : " vm-mono"}`}>{sub}</div> : null}
    </div>
  );
}

function StatusPill({ a, ipoStatus }: { a: Agent; ipoStatus?: Ipo["status"] }) {
  const s = ipoStatus === "ended" || ipoStatus === "listed" ? STATUS.ended : STATUS[a.status];
  if (s === STATUS.listed) return <span className="vm-listed-pill"><span className="vm-live-dot" aria-hidden="true" /><span>{s.text}</span></span>;
  if (s !== STATUS.ended && isDelisted(a.status)) return <span className="vm-closed-pill"><span className="vm-closed-dot" aria-hidden="true" /><span>{s.text}</span></span>;
  return <Pill tone={s.tone}>{s.tone === "live" && a.status === "auction" ? <span className="vm-live-dot" aria-hidden="true" /> : null}{s.text}</Pill>;
}

function Head({ a, ipoStatus }: { a: Agent; ipoStatus?: Ipo["status"] }) {
  return (
    <section className="vm-agent-head vm-in-page vm-anim-block">
      <Link href="/" className="vm-back-link" aria-label="Market">← Market</Link>
      <div className="vm-head-identity">
        <AgentMark label={a.label} size={48} delisted={isDelisted(a.status)} />
        <div className="vm-head-text">
          <div className="vm-head-title-row">
            <h1 className="vm-agent-h1">{ticker(a.label)}</h1>
            <StatusPill a={a} ipoStatus={ipoStatus} />
            {a.version > 1 ? <Pill>v{a.version}</Pill> : null}
          </div>
          <div className="vm-head-ens vm-head-lines">
            <ExtLink href={a.ens.appUrl} className="vm-head-ens-name">{a.name}</ExtLink>
            {a.lineage.previous ? <span>Relists <Link href={`/agents/${short(a.lineage.previous)}`}>{a.lineage.previous}</Link>, which was delisted at its floor.</span> : null}
            {a.lineage.next ? <span>Replaced by <Link href={`/agents/${short(a.lineage.next)}`}>{a.lineage.next}</Link>.</span> : null}
          </div>
        </div>
      </div>
      <p className="vm-head-desc">{a.strategy.summary}</p>
    </section>
  );
}

function Strategy({ a, delay }: { a: Agent; delay: number }) {
  if (!a.strategy.rules?.length) return null;
  return (
    <section className={`vm-panel vm-anim-block vm-anim-d${delay} vm-order-rules`}>
      <div className="vm-panel-head">
        <h2 className="vm-panel-title">How it decides</h2>
        <span className="vm-panel-meta">Deterministic rules</span>
      </div>
      <div className="vm-rules-body">
        <p className="vm-rules-lead">Rules, not a language model. Every trade names the rule that fired and the numbers behind it.</p>
        <ol className="vm-rules-list">{a.strategy.rules.map((r) => <li key={r}>{r}</li>)}</ol>
      </div>
    </section>
  );
}

// The rail's cards in the frame's order, each in its phone-order slot, arriving one after another.
function Rail({ label, cards }: { label: string; cards: [slot: string, card: ReactNode][] }) {
  return (
    <StickyRail label={label}>
      {cards.map(([slot, card], i) => <div key={slot} className={`vm-order-${slot} vm-anim-block vm-anim-d${i + 1}`}>{card}</div>)}
    </StickyRail>
  );
}

function Step({ done, label, when, lime = false }: { done: boolean; label: string; when: ReactNode; lime?: boolean }) {
  return (
    <li className="vm-timeline-step">
      <span className="vm-step-left">
        <span className={`vm-step-check${done ? "" : " vm-step-pending"}`} aria-hidden="true">{done ? "✓" : null}</span>
        <span>{label}</span>
      </span>
      <span className={`vm-step-time${lime ? " vm-val-lime" : ""}`}>{when}</span>
    </li>
  );
}

function Delisted({ a, d, base }: { a: Agent; d: Delisting; base: string }) {
  const r = d.redemption;
  return (
    <section className="vm-delist-panel vm-anim-block vm-anim-d1 vm-order-delist" aria-label="Delisting and redemption status">
      <div className="vm-delist-head">
        <div>
          <h2 className="vm-delist-title"><span className="vm-closed-dot" aria-hidden="true" /><span>Delisted and paying out</span></h2>
          <p className="vm-delist-lead">{d.message}</p>
        </div>
        {a.pool?.halted ? <span className="vm-panel-meta vm-val-red">Pool halted</span> : null}
      </div>
      <div className="vm-delist-stats">
        <Figure cell="vm-delist-stat" label="IPO price" value={price(n(a.ipoPriceUsd))} />
        <Figure cell="vm-delist-stat" label="Paid per share" value={r ? price(n(r.payoutPerShareUsd)) : "Pending"} sub="NAV after liquidation" prose />
        <Figure cell="vm-delist-stat" label="Paid so far" value={r ? usdc(n(r.paidUsd)) : "—"} sub={r ? `${r.holdersPaid} ${r.holdersPaid === 1 ? "holder" : "holders"}` : undefined} />
        <Figure cell="vm-delist-stat" label="Still to redeem" value={r ? shares(n(r.remainingShares)) : "—"} sub={r ? (Date.parse(r.closesAt) > Date.now() ? <Countdown to={r.closesAt} suffix=" left" /> : <>closed <Stamp iso={r.closesAt} /></>) : undefined} />
      </div>
      <div className="vm-delist-body">
        <ol className="vm-timeline" aria-label="Delisting timeline">
          <Step done label="Charter floor hit; share pool halted" when={<Stamp iso={d.triggeredAt} />} />
          <Step done={Boolean(d.liquidation.settledAt)} label="Guardian approved the liquidation" when={d.liquidation.settledAt ? <Stamp iso={d.liquidation.settledAt} /> : "waiting"} />
          <Step done={Boolean(r)} label="Holders redeem at NAV" when={r ? "open" : "after the sale"} lime={Boolean(r)} />
          <Step done={Boolean(d.nameRemovedAt)} label="ENS name removed" when={d.nameRemovedAt ? <Stamp iso={d.nameRemovedAt} /> : "when redemption closes"} />
        </ol>
        {r ? <RedeemButton label={a.label} base={base} note={`Redemption open at ${price(n(r.payoutPerShareUsd))} USDC per share`} /> : null}
      </div>
    </section>
  );
}

export default async function AgentPage({ params }: Props) {
  const { name } = await params;
  const loaded = await getOrNull(api.agent(decodeURIComponent(name)));
  if (!loaded) notFound();
  const a = loaded.data;
  const names = a.names ? Object.fromEntries(Object.entries(a.names).map(([k, v]) => [k.toLowerCase(), v])) : loaded.source === "live" ? await primaryNames([a.operator, a.treasury.address, a.treasury.sponsor, a.treasury.guardian], process.env.SEPOLIA_RPC || process.env.NEXT_PUBLIC_SEPOLIA_RPC) : {};
  const base = apiBase();
  const live = loaded.source === "live" ? base : "";

  if (a.status === "scheduled" || a.status === "auction" || a.status === "ended" || a.status === "failed") {
    const ipo = await getOrNull(api.ipo(a.label));
    if (!ipo) {
      return (
        <>
          <LiveRefresh base={live} types="ipo,agent" agent={a.name} />
          <DemoNote source={loaded.source} />
          <Head a={a} />
          <div className="vm-workspace vm-in-page">
            <div className="vm-main-col">
              <section className="vm-panel vm-anim-block vm-anim-d1 vm-order-ipo">
                <div className="vm-panel-head"><h2 className="vm-panel-title">Its IPO is not on-chain yet</h2></div>
                <div className="vm-empty-holdings">The name and the treasury exist. The auction appears here, with its floor, start time and shares for sale, once it is scheduled on Sepolia.</div>
              </section>
              <Strategy a={a} delay={2} />
              <div className="vm-order-proofs vm-anim-block vm-anim-d3"><EnsChecks a={a} /></div>
              <div className="vm-order-roles vm-anim-block vm-anim-d4"><TreasuryCard a={a} names={names} /></div>
            </div>
            <Rail label="Charter and ENS name" cards={[["charter", <CharterCard key="charter" a={a} />], ["ens", <EnsCard key="ens" a={a} />]]} />
          </div>
        </>
      );
    }
    const bids = await api.bids(a.label);
    const i = ipo.data;
    const clearing = n(i.clearingPriceUsd);
    const floor = n(i.floorPriceUsd);
    const above = (clearing / floor - 1) * 100;
    return (
      <>
        <LiveRefresh base={live} types="ipo,bid,agent" agent={a.name} />
        <DemoNote source={loaded.source} />
        <Head a={a} ipoStatus={i.status} />
        <div className="vm-workspace vm-in-page">
          <div className="vm-main-col">
            <section className="vm-panel vm-anim-block vm-anim-d1 vm-order-ipo" aria-label="IPO auction">
              <div className="vm-ipo-top">
                <div>
                  <div className="vm-stat-label">Clearing price</div>
                  <div className="vm-headline-price vm-mono">{price(clearing)} USDC</div>
                  <div className="vm-headline-sub vm-mono">
                    <span className="vm-val-muted">Floor <span style={{ color: "var(--ink-primary)" }}>{price(floor)}</span></span>
                    {Number.isFinite(above) ? <span className="vm-val-muted"><Change value={above} /> above it</span> : null}
                  </div>
                </div>
                <div className="vm-ipo-clock">
                  <div className="vm-stat-label">{i.status === "scheduled" ? "Starts in" : i.status === "auction" ? "Ends in" : "Ended"}</div>
                  {i.status === "scheduled" || i.status === "auction" ? <Countdown to={i.status === "scheduled" ? i.startsAt : i.endsAt} className="vm-ipo-countdown" /> : <div className="vm-ipo-countdown"><Stamp iso={i.endsAt} /></div>}
                </div>
              </div>
              <div className="vm-ipo-sold">
                <div className="vm-meter-track"><div className="vm-meter-fill" style={{ width: `${Math.max(0, Math.min(100, i.soldPct))}%` }} /></div>
                <div className="vm-rail-note vm-mono">{fmtNum(n(i.soldShares))} of {fmtNum(n(i.sharesForSale))} shares sold ({i.soldPct}%)</div>
              </div>
            </section>
            <section className="vm-stats-row vm-anim-block vm-anim-d2 vm-order-stats" aria-label="Auction figures">
              <Figure label="Raised" value={usdc(n(i.raisedUsd))} sub={`minimum ${usdc(n(i.minRaiseUsd))}`} />
              <Figure label="Bidders" value={i.bidders} />
              <Figure label="Seeds the pool" value={shares(n(i.poolShares))} sub="with USDC, at the clearing price" prose />
              <Figure label="Raise goes to" value={<ExtLink href={`https://sepolia.etherscan.io/address/${i.raiseTo}`}>treasury</ExtLink>} sub="governed by its charter" prose />
            </section>
            <section className="vm-panel vm-anim-block vm-anim-d3 vm-order-demand">
              <div className="vm-panel-head">
                <h2 className="vm-panel-title">Demand</h2>
                <span className="vm-panel-meta">{bids.data.length} {bids.data.length === 1 ? "bid" : "bids"}</span>
              </div>
              <DemandChart bids={bids.data} clearing={clearing} floor={floor} />
            </section>
            <section className="vm-panel vm-anim-block vm-anim-d4 vm-order-how">
              <div className="vm-panel-head"><h2 className="vm-panel-title">How the IPO works</h2></div>
              <div className="vm-rules-body">
                <ol className="vm-ipo-steps">
                  <li><strong>1. Bid</strong>Name a budget and the most you&apos;ll pay. Uniswap&apos;s Continuous Clearing Auction sells shares block by block.</li>
                  <li><strong>2. Clear</strong>Everyone filled in a block pays that block&apos;s clearing price. Bids under it stop filling and are refunded.</li>
                  <li><strong>3. List</strong>The raise goes to the agent&apos;s governed treasury and a Uniswap v4 pool opens at the final price.</li>
                </ol>
              </div>
            </section>
            <Strategy a={a} delay={5} />
            <div className="vm-order-proofs vm-anim-block vm-anim-d5"><EnsChecks a={a} /></div>
          </div>
          <Rail label="Bid, charter and ENS name" cards={[["trade", <BidPanel key="bid" ipo={i} base={live} ticker={ticker(a.label)} />], ["charter", <CharterCard key="charter" a={a} />], ["ens", <EnsCard key="ens" a={a} />]]} />
        </div>
      </>
    );
  }

  const [h1d, h7d, hall, trades] = await Promise.all([api.history(a.label, "1d"), api.history(a.label, "7d"), api.history(a.label, "all"), api.trades(a.label)]);
  const delisted = a.delisting;
  const tradeList = dedupeFills(trades.data);
  const refusedCount = tradeList.filter((t) => t.status === "refused" || t.status === "denied").length;
  const cap = sharedCap(a);
  const holdingsNote = a.holdings.length > 0 ? (cap !== null ? `Charter cap ${cap}% per stock` : "Red mark is the charter's cap") : !(n(a.nav?.cashUsd) > 0) && delisted?.liquidation.status === "settled" ? "Liquidated" : null;
  const lead = delisted ? 1 : 0;
  const cards: [string, ReactNode][] = [];
  if (a.status === "listed" && a.nav && a.pool) cards.push(["trade", <TradePanel key="trade" label={a.label} ticker={ticker(a.label)} price={n(a.sharePriceUsd)} nav={n(a.nav.navPerShareUsd)} halted={a.pool?.halted ?? false} base={live} />]);
  if (a.status === "listed" && a.pool && !a.pool.halted) cards.push(["session", <AgentPermissions key="session" agent={a.label} ticker={ticker(a.label)} base={live} />]);
  cards.push(["charter", <CharterCard key="charter" a={a} />], ["ens", <EnsCard key="ens" a={a} />]);

  return (
    <>
      <LiveRefresh base={live} types="trade,nav,approval,agent,delisting,ens" agent={a.name} />
      <DemoNote source={loaded.source} />
      <div className={isDelisted(a.status) ? "vm-delisted-page" : undefined}>
        <Head a={a} />
        <div className="vm-workspace vm-in-page">
          <div className="vm-main-col">
            {delisted ? <Delisted a={a} d={delisted} base={live} /> : null}

            <div className={`vm-order-chart vm-anim-block vm-anim-d${1 + lead}`}>
              <PriceChart histories={{ "1d": h1d.data, "7d": h7d.data, all: hall.data }} ipoPrice={a.ipoPriceUsd ? n(a.ipoPriceUsd) : null} halted={a.pool?.halted ?? false} tradingEndedAt={delisted?.triggeredAt ?? null} navFloor={delisted?.reason === "nav_floor" ? n(a.charter.navFloorPerShareUsd) : null} accent={isDelisted(a.status) ? "var(--red-refusal)" : undefined} />
            </div>

            <section className={`vm-stats-row vm-anim-block vm-anim-d${2 + lead} vm-order-stats`} aria-label="Key metrics">
              <Figure label="NAV" value={usdc(n(a.nav?.navUsd))} sub={shares(n(a.nav?.sharesOutstanding))} />
              <Figure label="NAV return" value={<Change value={a.returnPct} />} sub={a.spyReturnPct === null || a.spyReturnPct === undefined ? "since listing" : `since listing, against S&P 500's ${fmtPct(a.spyReturnPct)}`} />
              <Figure label="IPO price" value={price(n(a.ipoPriceUsd))} sub={a.listedAt ? <>listed <time dateTime={a.listedAt} title={new Date(a.listedAt).toUTCString()}>{day(a.listedAt)}</time></> : undefined} />
              <Figure label="Pool liquidity" value={a.pool ? usdc(n(a.pool.liquidityUsd)) : "—"} sub={a.pool ? (a.pool.halted ? "halted by delisting" : `Uniswap v4, ${a.pool.feeBps / 100}% fee`) : undefined} />
            </section>

            <section className="vm-panel vm-anim-block vm-anim-d3 vm-order-holdings">
              <div className="vm-panel-head">
                <h2 className="vm-panel-title">Holdings</h2>
                {holdingsNote ? <span className="vm-panel-meta">{holdingsNote}</span> : null}
              </div>
              <Holdings a={a} />
            </section>

            <section className="vm-panel vm-anim-block vm-anim-d4 vm-order-feed">
              <div className="vm-panel-head">
                <h2 className="vm-panel-title">Trades and refusals</h2>
                {refusedCount ? <span className="vm-panel-meta">{refusedCount} refused on-chain</span> : null}
              </div>
              {tradeList.length ? <ul className="vm-feed-list">{tradeList.map((t) => <TradeRow key={t.id + t.status} t={t} showAgent={false} />)}</ul> : <div className="vm-empty-holdings">No trades yet.</div>}
            </section>

            <Strategy a={a} delay={5} />
            <div className="vm-order-proofs vm-anim-block vm-anim-d5"><EnsChecks a={a} /></div>
            <div className="vm-order-roles vm-anim-block vm-anim-d5"><TreasuryCard a={a} names={names} /></div>
          </div>
          <Rail label={isDelisted(a.status) ? "Charter and ENS name" : "Trade and charter controls"} cards={cards} />
        </div>
      </div>
    </>
  );
}
