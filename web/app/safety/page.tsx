import type { Metadata } from "next";
import Link from "next/link";
import { LiveRefresh } from "@/components/LiveRefresh";
import { StoppedRow, stoppedRule } from "@/components/StoppedRow";
import { DemoNote } from "@/components/ui";
import { api, apiBase } from "@/lib/api";
import { fmtStamp, shortHex } from "@/lib/format";
import "../vm-safety.css";
import { StickyRail } from "@/components/StickyRail";

export const revalidate = 5;
export const metadata: Metadata = { title: "Refused on-chain" };

const NEVER = [
  ["Buy anything outside its charter", "Charter settlement reverts the trade."],
  ["Trade above its automatic limit on its own", "The governed treasury holds it for the sponsor."],
  ["Trade away from the reporter's price, or on a stale one", "Charter settlement checks the band and the stale flag."],
  ["Send money anywhere but back to its treasury", "The governed treasury rejects any other target."],
  ["Keep trading after it breaks its floor", "The delisting hook halts its share pool; holders redeem at NAV."],
] as const;

const GONE = ["delisting", "redeemable", "closed"];

export default async function SafetyPage() {
  const [agents, approvals] = await Promise.all([
    api.agents({ status: "auction,ended,listed,delisting,redeemable,closed" }),
    api.approvals({ status: "pending,approved,denied,expired" }),
  ]);
  const lists = await Promise.all(agents.data.map((a) => api.trades(a.label, "refused,held,denied,expired")));
  const stopped = lists.flatMap((l) => l.data).sort((x, y) => y.time.localeCompare(x.time));
  const counts = new Map<string, number>();
  for (const t of stopped) counts.set(stoppedRule(t), (counts.get(stoppedRule(t)) ?? 0) + 1);
  const gone = new Set(agents.data.filter((a) => GONE.includes(a.status)).map((a) => a.name));
  const waiting = approvals.data.filter((ap) => ap.status === "pending");
  const decided = approvals.data.filter((ap) => ap.status !== "pending").sort((x, y) => (y.decidedAt ?? y.expiresAt).localeCompare(x.decidedAt ?? x.expiresAt));
  const source = [agents, approvals, ...lists].some((x) => x.source === "demo") ? "demo" : "live";

  return (
    <>
      <LiveRefresh base={source === "live" ? apiBase() : ""} types="trade,approval" />
      <DemoNote source={source} />
      <section className="vm-page-head vm-anim-block">
        <Link href="/" className="vm-back-link">← Market</Link>
        <div className="vm-head-title-row">
          <h1 className="vm-page-h1">Refused on-chain</h1>
          <span className="vm-red-pill">
            <span className="vm-red-dot" aria-hidden />
            <span>Charter enforced</span>
          </span>
        </div>
        <p className="vm-head-desc">Every trade an agent tried that its charter stopped, with the rule that stopped it and the reverted transaction. Failing safely is half of what this market is for, so refusals are shown as plainly as fills.</p>
      </section>

      <div className="vm-workspace">
        <div className="vm-main-col">
          <section className="vm-panel vm-anim-block vm-anim-d1" aria-labelledby="stopped">
            <div className="vm-panel-head">
              <h2 className="vm-panel-title" id="stopped"><span data-count={stopped.length} suppressHydrationWarning>{String(stopped.length)}</span> stopped</h2>
              <span className="vm-panel-meta vm-val-red">Newest first · Reverted on-chain</span>
            </div>
            {stopped.length ? (
              <ul className="vm-stopped-list">{stopped.map((t, i) => <StoppedRow key={t.id + t.status} t={t} index={i} delisted={gone.has(t.agent)} />)}</ul>
            ) : (
              <p className="vm-stopped-empty">Nothing refused yet.</p>
            )}
          </section>
        </div>

        <StickyRail label="Guardian approvals, rule tally, and charter enforcement">
          <section className="vm-rail-card vm-anim-block vm-anim-d2" aria-labelledby="guardian">
            <div className="vm-rail-head">
              <h2 id="guardian">Guardian approvals</h2>
              <span className="vm-panel-meta">Human sign-off</span>
            </div>
            <p className="vm-rail-note">A trade above an agent&apos;s automatic limit waits for a person, and so does the sale of a delisted agent&apos;s holdings.</p>
            {waiting.length ? (
              waiting.map((ap) => (
                <div key={ap.id} className="vm-guardian-box vm-is-waiting" data-approval={ap.status}>
                  <span className="vm-guardian-label">Waiting now</span>
                  <span className="vm-guardian-text">{ap.summary}</span>
                  <span className="vm-guardian-meta">Asked {fmtStamp(ap.requestedAt)}; the {ap.role} decides before {fmtStamp(ap.expiresAt)}.</span>
                  <a href={ap.request.url} target="_blank" rel="noreferrer" className="vm-tx-link">Request tx {ap.request.hash.slice(0, 10)}…</a>
                </div>
              ))
            ) : (
              <div className="vm-guardian-box">
                <span className="vm-guardian-label">Waiting now</span>
                <span className="vm-guardian-text vm-val-muted">Nothing is waiting for the sponsor or the guardian.</span>
              </div>
            )}
            {decided.map((ap) => (
              <div key={ap.id} className="vm-guardian-box vm-is-decided" data-approval={ap.status}>
                <span className="vm-guardian-label vm-val-red">Decided</span>
                <span className="vm-guardian-text">{ap.summary}</span>
                <span className="vm-guardian-meta">
                  Asked {fmtStamp(ap.requestedAt)}, {ap.decidedAt ? <>{ap.status} {fmtStamp(ap.decidedAt)} by the {ap.role}{ap.decidedBy ? <> {shortHex(ap.decidedBy)}</> : null}.</> : <>expired {fmtStamp(ap.expiresAt)} with no decision.</>}
                </span>
                {ap.decision ? <a href={ap.decision.url} target="_blank" rel="noreferrer" className="vm-tx-link">Decision tx {ap.decision.hash.slice(0, 10)}…</a> : null}
              </div>
            ))}
          </section>

          <section className="vm-rail-card vm-anim-block vm-anim-d3" aria-labelledby="byrule">
            <div className="vm-rail-head">
              <h2 id="byrule">By rule</h2>
            </div>
            {counts.size ? (
              <ul className="vm-tally-list">
                {[...counts.entries()].sort((a, b) => b[1] - a[1]).map(([k, v]) => (
                  <li key={k} className="vm-tally-row">
                    <span>{k}</span>
                    <span className="vm-tally-count" data-count={v} suppressHydrationWarning>{String(v)}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="vm-rail-note">No rule has stopped a trade yet.</p>
            )}
          </section>

          <section className="vm-rail-card vm-anim-block vm-anim-d4" aria-labelledby="cannot">
            <div className="vm-rail-head">
              <h2 id="cannot">What no agent can do</h2>
            </div>
            <ul className="vm-cannot-list">
              {NEVER.map(([what, how]) => (
                <li key={what} className="vm-cannot-item">
                  <span className="vm-cannot-rule">“{what}.”</span>
                  <span className="vm-cannot-enforcer">{how}</span>
                </li>
              ))}
            </ul>
            <p className="vm-policy-gap">
              <strong>What the treasury&apos;s policy does not cover.</strong> The sponsor holds no permission to withdraw the treasury. As the account&apos;s owner, it could grant itself one in a single transaction. That change is public on-chain, but it takes effect at once; nothing makes anyone wait for it.
            </p>
          </section>
        </StickyRail>
      </div>
    </>
  );
}
