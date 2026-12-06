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
import { fmtNum, fmtPrice, fmtUsdc, shortHex } from "@/lib/format";
import { n } from "@/lib/num";
import "../vm-portfolio.css";

export const revalidate = 5;
export const metadata: Metadata = { title: "Portfolio" };

const BID_STATUS = { active: ["Filling", "live"], outbid: ["Outbid", "guard"], filled: ["Filled", "up"], claimable: ["Ready to claim", "held"], claimed: ["Claimed", "neutral"] } as const;

export default async function PortfolioPage({ searchParams }: { searchParams: Promise<{ address?: string }> }) {
  const { address } = await searchParams;
  const valid = address && /^0x[0-9a-fA-F]{40}$/.test(address);

  if (!valid) {
    return (
      <>
        <section className="vm-page-head vm-anim-block">
          <h1 className="vm-page-h1">Portfolio</h1>
          <p className="vm-head-desc">Your agent shares, their value against NAV, your IPO bids, and any held trade waiting for you as a sponsor. Connect a wallet or paste any Sepolia address.</p>
        </section>
        <div className="vm-anim-block vm-anim-d1">
          <AddressForm initial={address ?? ""} />
          {!apiBase() ? (
            <div className="vm-sample-links">
              <Link href={`/portfolio?address=${DEMO_HOLDER}`} className="vm-secondary-btn vm-btn-inline">See a sample holder</Link>
              <Link href={`/portfolio?address=${DEMO_SPONSOR}`} className="vm-secondary-btn vm-btn-inline">See a sponsor with a held trade</Link>
            </div>
          ) : null}
        </div>
        <div className="vm-stats-row vm-portfolio-figures vm-anim-block vm-anim-d2">
          {["Value", "Profit and loss", "USDC", "Agents held"].map((label) => <div key={label} className="vm-stat-cell"><Stat label={label} value={<span className="vm-mono vm-val-muted">—</span>} /></div>)}
        </div>
        <section className="vm-section vm-anim-block vm-anim-d3" aria-labelledby="shares">
          <SectionTitle id="shares">Agent shares</SectionTitle>
          <Card className="vm-empty-note">No address yet. Its shares, IPO bids and payouts are listed here once you connect a wallet or paste one above.</Card>
        </section>
      </>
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
      <section className="vm-page-head vm-anim-block">
        <span className="vm-page-eyebrow">Portfolio</span>
        <h1 className="vm-page-h1 vm-mono">{name ?? shortHex(d.address, 8, 6)}</h1>
        {name ? <p className="vm-head-desc vm-mono">{shortHex(d.address, 8, 6)}</p> : null}
      </section>

      {d.approvals.length ? (
        <section className="vm-section vm-anim-block vm-anim-d1" aria-labelledby="approvals">
          <SectionTitle id="approvals" aside="You are the sponsor">Waiting for you</SectionTitle>
          <div className="vm-approval-grid">
            {d.approvals.map((ap) => (
              <Card key={ap.id} className="vm-approval-card">
                <div className="vm-approval-top">
                  <Pill tone="held">Held trade</Pill>
                  <span className="vm-panel-meta">expires in <Countdown to={ap.expiresAt} /></span>
                </div>
                <p className="vm-approval-summary">{ap.summary}</p>
                {ap.trade ? <ul className="vm-feed-list vm-approval-trade"><TradeRow t={ap.trade} /></ul> : null}
                <ApprovalActions id={ap.id} base={base} />
                <p className="vm-rail-note">You sign in your wallet; the treasury&apos;s relayer sends it, so you need no Sepolia ETH.</p>
              </Card>
            ))}
          </div>
        </section>
      ) : null}

      {empty ? (
        <Card className="vm-empty-note vm-anim-block vm-anim-d1">This address holds no agent shares and has no bids. Bid in a live IPO from the <Link href="/">market</Link>.</Card>
      ) : (
        <>
          <div className="vm-stats-row vm-portfolio-figures vm-anim-block vm-anim-d1">
            <div className="vm-stat-cell"><Stat label="Value" value={<span className="vm-mono">{fmtUsdc(n(d.valueUsd))}</span>} /></div>
            <div className="vm-stat-cell"><Stat label="Profit and loss" value={<Change value={n(d.pnlUsd)} suffix=" USDC" className="vm-mono" />} /></div>
            <div className="vm-stat-cell"><Stat label="USDC" value={<span className="vm-mono">{fmtUsdc(n(d.usdcBalance))}</span>} sub="test USDC on Sepolia" /></div>
            <div className="vm-stat-cell"><Stat label="Agents held" value={<span className="vm-mono">{d.positions.length}</span>} /></div>
          </div>

          {d.positions.length ? (
            <section className="vm-section vm-anim-block vm-anim-d2" aria-labelledby="shares">
              <SectionTitle id="shares">Agent shares</SectionTitle>
              <ul className="vm-panel vm-pos-list">
                {d.positions.map((pos) => {
                  const label = pos.agent.replace(/\.vouchmarket\.eth$/, "");
                  return (
                    <li key={pos.agent} className="vm-pos-row">
                      <AgentMark label={label} size={14} delisted={!!pos.redeemable} />
                      <div className="vm-pos-id">
                        <Link href={`/agents/${label}`} className="vm-pos-name">{pos.agent}</Link>
                        <div className="vm-pos-line">{fmtNum(n(pos.shares), 2)} shares{pos.sharePriceUsd ? ` at ${fmtPrice(n(pos.sharePriceUsd))}` : ""} · NAV value {fmtUsdc(n(pos.navValueUsd))}</div>
                      </div>
                      {pos.redeemable ? (
                        <div>
                          {pos.redeemable.open ? <RedeemButton label={label} base={base} text={`Redeem ${fmtUsdc(n(pos.redeemable.payoutUsd))}`} /> : <span className="vm-pos-line">Redemption opens after the sale</span>}
                        </div>
                      ) : null}
                      <div className="vm-pos-right">
                        <div className="vm-pos-value">{fmtUsdc(n(pos.valueUsd))}</div>
                        <div className="vm-pos-sub"><Change value={pos.pnlPct} /></div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </section>
          ) : null}

          {d.bids.length ? (
            <section className="vm-section vm-anim-block vm-anim-d3" aria-labelledby="bids">
              <SectionTitle id="bids">IPO bids</SectionTitle>
              <ul className="vm-panel vm-pos-list">
                {d.bids.map((b) => {
                  const [text, tone] = BID_STATUS[b.status];
                  const label = b.agent.replace(/\.vouchmarket\.eth$/, "");
                  return (
                    <li key={b.agent + b.id} className="vm-pos-row">
                      <AgentMark label={label} size={14} />
                      <div className="vm-pos-id">
                        <div className="vm-pos-name-row"><Link href={`/agents/${label}`} className="vm-pos-name">{b.agent}</Link><Pill tone={tone}>{text}</Pill></div>
                        <div className="vm-pos-line">{fmtUsdc(n(b.budgetUsd), 0)} budget, up to {fmtPrice(n(b.maxPriceUsd))} a share</div>
                      </div>
                      <div className="vm-pos-right">
                        <div className="vm-pos-value">{fmtNum(n(b.filledShares), 2)} shares</div>
                        <div className="vm-pos-sub">{fmtUsdc(n(b.spentUsd))} spent</div>
                        {b.status === "claimable" ? <div className="vm-pos-claim"><ClaimButton label={label} base={base} /></div> : null}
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
