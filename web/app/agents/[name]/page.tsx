import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { CharterCard, EnsCard, TreasuryCard } from "@/components/AgentRail";
import { AgentPermissions } from "@/components/AgentPermissions";
import { BidPanel } from "@/components/BidPanel";
import { Countdown } from "@/components/Countdown";
import { DemandChart } from "@/components/DemandChart";
import { Holdings } from "@/components/Holdings";
import { IconPayout } from "@/components/Icons";
import { LiveRefresh } from "@/components/LiveRefresh";
import { PriceChart } from "@/components/PriceChart";
import { RedeemButton } from "@/components/RedeemButton";
import { TradePanel } from "@/components/TradePanel";
import { TradeRow } from "@/components/TradeRow";
import { AgentMark, Card, Change, DemoNote, ExtLink, Pill, SectionTitle, Stat } from "@/components/ui";
import { api, apiBase, getOrNull } from "@/lib/api";
import { primaryNames } from "@/lib/ens-live";
import { dedupeFills } from "@/lib/feed";
import type { Agent, AgentStatus, Ipo } from "@/lib/api-types";
import { fmtCompactUsd, fmtDate, fmtNum, fmtSharePrice, fmtUsd } from "@/lib/format";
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

function Head({ a, ipoStatus }: { a: Agent; ipoStatus?: Ipo["status"] }) {
  const s = ipoStatus === "ended" || ipoStatus === "listed" ? STATUS.ended : STATUS[a.status];
  return (
    <div className="mb-6">
      <Link href="/" className="text-[13px] text-muted hover:text-ink">Market</Link>
      <div className="mt-2 flex items-center gap-3">
        <AgentMark label={a.label} size={48} />
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-[26px] font-semibold tracking-tight">{ticker(a.label)}</h1>
            <Pill tone={s.tone}>{s.tone === "live" && a.status === "auction" ? <span className="pulse-dot h-1.5 w-1.5 rounded-full bg-up" /> : null}{s.text}</Pill>
            {a.version > 1 ? <Pill>v{a.version}</Pill> : null}
          </div>
          <ExtLink href={a.ens.appUrl} className="break-all font-mono text-[13px] text-muted">{a.name}</ExtLink>
        </div>
      </div>
      <p className="mt-3 max-w-[720px] text-[15px] leading-relaxed text-muted">{a.strategy.summary}</p>
      {a.lineage.previous ? <p className="mt-1 text-[13px] text-muted">Relists <Link className="underline underline-offset-4" href={`/agents/${a.lineage.previous.replace(/\.vouchmarket\.eth$/, "")}`}>{a.lineage.previous}</Link>, which was delisted at its floor.</p> : null}
      {a.lineage.next ? <p className="mt-1 text-[13px] text-muted">Replaced by <Link className="underline underline-offset-4" href={`/agents/${a.lineage.next.replace(/\.vouchmarket\.eth$/, "")}`}>{a.lineage.next}</Link>.</p> : null}
    </div>
  );
}

function Strategy({ a }: { a: Agent }) {
  if (!a.strategy.rules?.length) return null;
  return (
    <Card className="p-5">
      <h2 className="text-[15px] font-semibold">How it decides</h2>
      <p className="mt-1 text-[12px] text-muted">Rules, not a language model. Every trade names the rule that fired and the numbers behind it.</p>
      <ol className="mt-3 list-decimal space-y-1.5 pl-5 text-[14px]">{a.strategy.rules.map((r) => <li key={r}>{r}</li>)}</ol>
    </Card>
  );
}

export default async function AgentPage({ params }: Props) {
  const { name } = await params;
  const loaded = await getOrNull(api.agent(decodeURIComponent(name)));
  if (!loaded) notFound();
  const a = loaded.data;
  const names = a.names ? Object.fromEntries(Object.entries(a.names).map(([k, v]) => [k.toLowerCase(), v])) : loaded.source === "live" ? await primaryNames([a.operator, a.treasury.address, a.treasury.sponsor, a.treasury.guardian], process.env.SEPOLIA_RPC || process.env.NEXT_PUBLIC_SEPOLIA_RPC) : {};
  const base = apiBase();

  if (a.status === "scheduled" || a.status === "auction" || a.status === "ended" || a.status === "failed") {
    const ipo = await getOrNull(api.ipo(a.label));
    if (!ipo) {
      return (
        <>
          <LiveRefresh base={loaded.source === "live" ? base : ""} types="ipo,agent" agent={a.name} />
          <DemoNote source={loaded.source} />
          <Head a={a} />
          <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_380px]">
            <div className="space-y-8">
              <Card className="p-5">
                <h2 className="text-[15px] font-semibold">Its IPO is not on-chain yet</h2>
                <p className="mt-1 text-[14px] text-muted">The name and the treasury exist. The auction appears here, with its floor, start time and shares for sale, once it is scheduled on Sepolia.</p>
              </Card>
              <Strategy a={a} />
            </div>
            <aside className="space-y-6">
              <CharterCard a={a} />
              <EnsCard a={a} />
              <TreasuryCard a={a} names={names} />
            </aside>
          </div>
        </>
      );
    }
    const bids = await api.bids(a.label);
    const i = ipo.data;
    return (
      <>
        <LiveRefresh base={loaded.source === "live" ? base : ""} types="ipo,bid,agent" agent={a.name} />
        <DemoNote source={loaded.source} />
        <Head a={a} ipoStatus={i.status} />
        <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_380px]">
          <div className="space-y-8">
            <Card className="p-5">
              <div className="flex flex-wrap items-end justify-between gap-4">
                <div>
                  <div className="text-[13px] text-muted">Clearing price</div>
                  <div className="num text-[40px] font-semibold leading-none tracking-tight">{fmtSharePrice(n(i.clearingPriceUsd))}</div>
                  <div className="num mt-2 text-[14px] text-muted">Floor {fmtSharePrice(n(i.floorPriceUsd))} · <Change value={(n(i.clearingPriceUsd) / n(i.floorPriceUsd) - 1) * 100} /> above it</div>
                </div>
                <div className="text-right">
                  <div className="text-[13px] text-muted">{i.status === "scheduled" ? "Starts in" : i.status === "auction" ? "Ends in" : "Ended"}</div>
                  {i.status === "scheduled" || i.status === "auction" ? <Countdown to={i.status === "scheduled" ? i.startsAt : i.endsAt} className="text-[26px] font-semibold tracking-tight" /> : <div className="num text-[26px] font-semibold tracking-tight">{fmtDate(i.endsAt)}</div>}
                </div>
              </div>
              <div className="mt-5 h-2 overflow-hidden rounded-full bg-surface-2"><div className="h-full rounded-full bg-ink" style={{ width: `${Math.min(100, i.soldPct)}%` }} /></div>
              <div className="num mt-1.5 text-[13px] text-muted">{fmtNum(n(i.soldShares))} of {fmtNum(n(i.sharesForSale))} shares sold ({i.soldPct}%)</div>
              <div className="mt-5 grid grid-cols-2 gap-5 sm:grid-cols-4">
                <Stat label="Raised" value={fmtUsd(n(i.raisedUsd), 0)} sub={`minimum ${fmtUsd(n(i.minRaiseUsd), 0)}`} />
                <Stat label="Bidders" value={i.bidders} />
                <Stat label="Seeds the pool" value={`${fmtNum(n(i.poolShares))} shares`} sub="with USDC, at the clearing price" />
                <Stat label="Raise goes to" value={<ExtLink href={`https://sepolia.etherscan.io/address/${i.raiseTo}`} className="font-mono text-[14px]">treasury</ExtLink>} sub="governed by its charter" />
              </div>
            </Card>
            <section>
              <SectionTitle aside={`${bids.data.length} bids`}>Demand</SectionTitle>
              <Card className="p-5"><DemandChart bids={bids.data} clearing={n(i.clearingPriceUsd)} floor={n(i.floorPriceUsd)} /></Card>
            </section>
            <section>
              <SectionTitle>How the IPO works</SectionTitle>
              <Card className="p-5">
                <ol className="grid gap-4 text-[14px] sm:grid-cols-3">
                  <li><div className="font-semibold">1. Bid</div><p className="mt-1 text-muted">Name a budget and the most you&apos;ll pay. Uniswap&apos;s Continuous Clearing Auction sells shares block by block.</p></li>
                  <li><div className="font-semibold">2. Clear</div><p className="mt-1 text-muted">Everyone filled in a block pays that block&apos;s clearing price. Bids under it stop filling and are refunded.</p></li>
                  <li><div className="font-semibold">3. List</div><p className="mt-1 text-muted">The raise goes to the agent&apos;s governed treasury and a Uniswap v4 pool opens at the final price.</p></li>
                </ol>
              </Card>
            </section>
            <Strategy a={a} />
          </div>
          <aside className="space-y-6">
            <Card className="p-5 lg:sticky lg:top-20"><BidPanel ipo={i} base={loaded.source === "live" ? base : ""} ticker={ticker(a.label)} /></Card>
            <CharterCard a={a} />
            <EnsCard a={a} />
          </aside>
        </div>
      </>
    );
  }

  const [h1d, h7d, hall, trades] = await Promise.all([api.history(a.label, "1d"), api.history(a.label, "7d"), api.history(a.label, "all"), api.trades(a.label)]);
  const delisted = a.delisting;
  const tradeList = dedupeFills(trades.data);
  const refusedCount = tradeList.filter((t) => t.status === "refused" || t.status === "denied").length;

  return (
    <>
      <LiveRefresh base={loaded.source === "live" ? base : ""} types="trade,nav,approval,agent,delisting,ens" agent={a.name} />
      <DemoNote source={loaded.source} />
      <Head a={a} />
      <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_360px]">
        <div className="min-w-0 space-y-8">
          {delisted ? (
            <Card className="p-5">
              <div className="flex items-center gap-2 text-[15px] font-semibold"><IconPayout className="h-[18px] w-[18px]" /> Delisted and paying out</div>
              <p className="mt-2 text-[15px]">{delisted.message}</p>
              <div className="mt-4 grid grid-cols-2 gap-5 sm:grid-cols-4">
                <Stat label="IPO price" value={fmtSharePrice(n(a.ipoPriceUsd))} />
                <Stat label="Paid per share" value={delisted.redemption ? fmtSharePrice(n(delisted.redemption.payoutPerShareUsd)) : "Pending"} sub="NAV after liquidation" />
                <Stat label="Paid so far" value={delisted.redemption ? fmtUsd(n(delisted.redemption.paidUsd), 0) : "—"} sub={delisted.redemption ? `${delisted.redemption.holdersPaid} holders` : undefined} />
                <Stat label="Still to redeem" value={delisted.redemption ? `${fmtNum(n(delisted.redemption.remainingShares))} shares` : "—"} sub={delisted.redemption ? <>closes in <Countdown to={delisted.redemption.closesAt} /></> : undefined} />
              </div>
              <ol className="mt-5 space-y-2 border-t border-line pt-4 text-[14px]">
                <li className="flex justify-between gap-3"><span>Charter floor hit; share pool halted</span><span className="num text-muted">{fmtDate(delisted.triggeredAt)}</span></li>
                <li className="flex justify-between gap-3"><span>Guardian approved the liquidation</span><span className="num text-muted">{delisted.liquidation.settledAt ? fmtDate(delisted.liquidation.settledAt) : "waiting"}</span></li>
                <li className="flex justify-between gap-3"><span>Holders redeem at NAV</span><span className="num text-muted">{delisted.redemption ? "open" : "after the sale"}</span></li>
                <li className="flex justify-between gap-3"><span>ENS name removed</span><span className="num text-muted">{delisted.nameRemovedAt ? fmtDate(delisted.nameRemovedAt) : "when redemption closes"}</span></li>
              </ol>
              {delisted.redemption ? <div className="mt-4"><RedeemButton label={a.label} base={loaded.source === "live" ? base : ""} /></div> : null}
            </Card>
          ) : null}

          <Card className="p-5">
            <PriceChart histories={{ "1d": h1d.data, "7d": h7d.data, all: hall.data }} ipoPrice={a.ipoPriceUsd ? n(a.ipoPriceUsd) : null} halted={a.pool?.halted ?? false} tradingEndedAt={delisted?.triggeredAt ?? null} navFloor={delisted?.reason === "nav_floor" ? n(a.charter.navFloorPerShareUsd) : null} />
          </Card>

          <Card className="grid grid-cols-2 gap-5 p-5 sm:grid-cols-4">
            <Stat label="NAV" value={fmtCompactUsd(n(a.nav?.navUsd))} sub={`${fmtNum(n(a.nav?.sharesOutstanding))} shares`} />
            <Stat label="NAV return since listing" value={<Change value={a.returnPct} />} sub={<>S&amp;P 500 <Change value={a.spyReturnPct} className="text-[12px]" /></>} />
            <Stat label="IPO price" value={fmtSharePrice(n(a.ipoPriceUsd))} sub={a.listedAt ? `listed ${fmtDate(a.listedAt)}` : undefined} />
            <Stat label="Pool liquidity" value={a.pool ? fmtUsd(n(a.pool.liquidityUsd), 0) : "—"} sub={a.pool ? (a.pool.halted ? "halted by delisting" : `Uniswap v4, ${a.pool.feeBps / 100}% fee`) : undefined} />
          </Card>

          {a.holdings.length > 0 || n(a.nav?.cashUsd) > 0 ? (
            <section>
              <SectionTitle aside="Red mark is the charter's cap">Holdings</SectionTitle>
              <Card className="px-5"><Holdings a={a} /></Card>
            </section>
          ) : null}

          <section>
            <SectionTitle aside={refusedCount ? <span className="text-guard">{refusedCount} refused on-chain</span> : undefined}>Trades and refusals</SectionTitle>
            <Card className="px-4 sm:px-5">
              {tradeList.length ? <ul className="divide-y divide-line">{tradeList.map((t) => <TradeRow key={t.id + t.status} t={t} showAgent={false} />)}</ul> : <p className="py-5 text-[14px] text-muted">No trades yet.</p>}
            </Card>
          </section>
          <Strategy a={a} />
        </div>
        <aside className="space-y-6">
          {a.status === "listed" && a.nav && a.pool ? (
            <Card className="p-5"><TradePanel label={a.label} ticker={ticker(a.label)} price={n(a.sharePriceUsd)} nav={n(a.nav.navPerShareUsd)} halted={a.pool?.halted ?? false} base={loaded.source === "live" ? base : ""} /></Card>
          ) : null}
          {a.status === "listed" && a.pool && !a.pool.halted ? (
            <AgentPermissions agent={a.label} ticker={ticker(a.label)} base={loaded.source === "live" ? base : ""} />
          ) : null}
          <CharterCard a={a} />
          <EnsCard a={a} />
          <TreasuryCard a={a} names={names} />
        </aside>
      </div>
    </>
  );
}
