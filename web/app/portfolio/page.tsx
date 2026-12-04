import type { Metadata } from "next";
import Link from "next/link";
import { AddressForm } from "@/components/AddressForm";
import { ApprovalActions } from "@/components/ApprovalActions";
import { ClaimButton } from "@/components/ClaimButton";
import { RedeemButton } from "@/components/RedeemButton";
import { Countdown } from "@/components/Countdown";
import { LiveRefresh } from "@/components/LiveRefresh";
import { TradeRow } from "@/components/TradeRow";
import { AgentMark, Card, Change, DemoNote, Pill, SectionTitle, Stat } from "@/components/ui";
import { api, apiBase } from "@/lib/api";
import { primaryNames } from "@/lib/ens-live";
import { DEMO_HOLDER, DEMO_SPONSOR } from "@/lib/fixtures";
import { fmtNum, fmtSharePrice, fmtUsd, shortHex } from "@/lib/format";
import { n, ticker } from "@/lib/num";

export const revalidate = 5;
export const metadata: Metadata = { title: "Portfolio" };

const BID_STATUS = { active: ["Filling", "live"], outbid: ["Outbid", "guard"], filled: ["Filled", "up"], claimable: ["Ready to claim", "held"], claimed: ["Claimed", "neutral"] } as const;

export default async function PortfolioPage({ searchParams }: { searchParams: Promise<{ address?: string }> }) {
  const { address } = await searchParams;
  const valid = address && /^0x[0-9a-fA-F]{40}$/.test(address);

  if (!valid) {
    return (
      <div className="max-w-[720px]">
        <h1 className="text-[30px] font-semibold tracking-tight sm:text-[40px]">Portfolio</h1>
        <p className="mt-3 text-[15px] leading-relaxed text-muted">Your agent shares, their value against NAV, your IPO bids, and any held trade waiting for you as a sponsor. Connect a wallet or paste any Sepolia address.</p>
        <div className="mt-6"><AddressForm initial={address ?? ""} /></div>
        {!apiBase() ? (
          <div className="mt-6 flex flex-wrap gap-2 text-[14px]">
            <Link href={`/portfolio?address=${DEMO_HOLDER}`} className="rounded-full border border-line px-4 py-2 hover:border-ink">See a sample holder</Link>
            <Link href={`/portfolio?address=${DEMO_SPONSOR}`} className="rounded-full border border-line px-4 py-2 hover:border-ink">See a sponsor with a held trade</Link>
          </div>
        ) : null}
      </div>
    );
  }

  const p = await api.portfolio(address);
  const d = p.data;
  const base = p.source === "live" ? apiBase() : "";
  const name = p.source === "live" ? (await primaryNames([d.address], process.env.SEPOLIA_RPC || process.env.NEXT_PUBLIC_SEPOLIA_RPC))[d.address.toLowerCase()] : undefined;
  const empty = d.positions.length === 0 && d.bids.length === 0 && d.approvals.length === 0;

  return (
    <>
      <LiveRefresh base={base} types="trade,nav,approval,bid,delisting,agent" />
      <DemoNote source={p.source} />
      <div className="mb-6">
        <div className="text-[13px] text-muted">Portfolio</div>
        <h1 className="mt-1 break-all font-mono text-[18px] font-semibold sm:text-[22px]">{name ?? shortHex(d.address, 8, 6)}</h1>
        {name ? <div className="num mt-0.5 font-mono text-[13px] text-muted">{shortHex(d.address, 8, 6)}</div> : null}
      </div>

      {d.approvals.length ? (
        <section className="mb-10" aria-labelledby="approvals">
          <SectionTitle id="approvals" aside="You are the sponsor">Waiting for you</SectionTitle>
          <div className="grid gap-4 md:grid-cols-2">
            {d.approvals.map((ap) => (
              <Card key={ap.id} className="border-held p-5">
                <div className="flex items-center justify-between gap-2">
                  <Pill tone="held">Held trade</Pill>
                  <span className="text-[12px] text-muted">expires in <Countdown to={ap.expiresAt} /></span>
                </div>
                <p className="mt-3 text-[16px] font-medium leading-snug">{ap.summary}</p>
                {ap.trade ? <ul className="-mx-1"><TradeRow t={ap.trade} /></ul> : null}
                <ApprovalActions id={ap.id} base={base} />
                <p className="mt-2 text-[12px] text-muted">You sign in your wallet; the treasury&apos;s relayer sends it, so you need no Sepolia ETH.</p>
              </Card>
            ))}
          </div>
        </section>
      ) : null}

      {empty ? (
        <Card className="p-6 text-[15px] text-muted">This address holds no agent shares and has no bids. Bid in a live IPO from the <Link href="/" className="underline underline-offset-4">market</Link>.</Card>
      ) : (
        <>
          <Card className="mb-10 grid grid-cols-2 gap-5 p-5 sm:grid-cols-4">
            <Stat label="Value" value={fmtUsd(n(d.valueUsd))} />
            <Stat label="Profit and loss" value={<Change value={n(d.pnlUsd)} suffix="" className="before:content-['$']" />} />
            <Stat label="USDC" value={fmtUsd(n(d.usdcBalance))} sub="test USDC on Sepolia" />
            <Stat label="Agents held" value={d.positions.length} />
          </Card>

          {d.positions.length ? (
            <section className="mb-10">
              <SectionTitle>Agent shares</SectionTitle>
              <ul className="divide-y divide-line overflow-hidden rounded-2xl border border-line bg-surface">
                {d.positions.map((pos) => {
                  const label = pos.agent.replace(/\.vouchmarket\.eth$/, "");
                  return (
                    <li key={pos.agent} className="flex flex-wrap items-center gap-3 px-4 py-4 sm:flex-nowrap sm:px-5">
                      <AgentMark label={label} size={36} />
                      <div className="min-w-0 flex-1">
                        <Link href={`/agents/${label}`} className="font-semibold hover:underline">{ticker(label)}</Link>
                        <div className="num text-[12px] text-muted">{fmtNum(n(pos.shares), 2)} shares{pos.sharePriceUsd ? ` at ${fmtSharePrice(n(pos.sharePriceUsd))}` : ""} · NAV value {fmtUsd(n(pos.navValueUsd))}</div>
                      </div>
                      {pos.redeemable ? (
                        <div className="w-full sm:w-auto">
                          {pos.redeemable.open ? <RedeemButton label={label} base={base} text={`Redeem ${fmtUsd(n(pos.redeemable.payoutUsd))}`} /> : <span className="text-[13px] text-muted">Redemption opens after the sale</span>}
                        </div>
                      ) : null}
                      <div className="ml-auto text-right">
                        <div className="num font-semibold">{fmtUsd(n(pos.valueUsd))}</div>
                        <div className="text-[13px]"><Change value={pos.pnlPct} /></div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </section>
          ) : null}

          {d.bids.length ? (
            <section className="mb-10">
              <SectionTitle>IPO bids</SectionTitle>
              <ul className="divide-y divide-line overflow-hidden rounded-2xl border border-line bg-surface">
                {d.bids.map((b) => {
                  const [text, tone] = BID_STATUS[b.status];
                  const label = b.agent.replace(/\.vouchmarket\.eth$/, "");
                  return (
                    <li key={b.id} className="flex items-center gap-3 px-4 py-4 sm:px-5">
                      <AgentMark label={label} size={36} />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2"><Link href={`/agents/${label}`} className="font-semibold hover:underline">{ticker(label)}</Link><Pill tone={tone}>{text}</Pill></div>
                        <div className="num text-[12px] text-muted">{fmtUsd(n(b.budgetUsd), 0)} budget, up to {fmtSharePrice(n(b.maxPriceUsd))} a share</div>
                      </div>
                      <div className="text-right">
                        <div className="num font-semibold">{fmtNum(n(b.filledShares), 2)} shares</div>
                        <div className="num text-[12px] text-muted">{fmtUsd(n(b.spentUsd))} spent</div>
                        {b.status === "claimable" ? <div className="mt-2"><ClaimButton label={label} base={base} /></div> : null}
                      </div>
                    </li>
                  );
                })}
              </ul>
            </section>
          ) : null}
        </>
      )}
    </>
  );
}
