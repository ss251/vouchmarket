"use client";

import { useCallback, useEffect, useState } from "react";
import { fmtDate, fmtNum, fmtUsd, shortHex } from "@/lib/format";
import { browserWallet, grantPermission, loadGrants, loadPermissionsConfig, PermissionRequestError, restoreGrants, revokePermission, sharedAccount, upgradeAccount, type PermissionGrant, type PermissionsConfig } from "@/lib/permissions";
import { errorText } from "@/lib/wallet-api";
import { Countdown } from "./Countdown";
import { useAccount } from "./Wallet";
import { type ActionState, TxResult } from "./TxResult";
import { Card, Pill } from "./ui";

const DURATIONS = [
  { label: "1 hour", seconds: 3_600 },
  { label: "1 day", seconds: 86_400 },
  { label: "7 days", seconds: 604_800 },
] as const;

const STATUS: Record<PermissionGrant["status"], { text: string; tone: "live" | "neutral" | "held" | "guard" }> = {
  active: { text: "Active", tone: "live" },
  scheduled: { text: "Starts later", tone: "neutral" },
  spent: { text: "Used up", tone: "held" },
  expired: { text: "Expired", tone: "neutral" },
  revoked: { text: "Revoked", tone: "guard" },
};

const OTHER = "other";

function GrantRow({ g, ticker, onRevoke, onUpgrade, busy }: { g: PermissionGrant; ticker: string; onRevoke: (g: PermissionGrant) => void; onUpgrade: (g: PermissionGrant) => void; busy: boolean }) {
  const s = STATUS[g.status];
  const cap = Number(g.capUsd);
  const spent = Number(g.spentUsd);
  const open = !g.revoked && g.status !== "expired";
  const needsUpgrade = open && g.status !== "spent" && g.principalReady === false;
  return (
    <li className="py-3" data-testid="permission-row">
      <div className="flex items-center justify-between gap-2">
        <span className="min-w-0 truncate text-[14px] font-medium">{g.sessionName ?? <span className="font-mono">{shortHex(g.session)}</span>}</span>
        <Pill tone={s.tone}>{s.text}</Pill>
      </div>
      <div className="mt-1.5 flex justify-between text-[13px]">
        <span className="num">{fmtUsd(spent)} of {fmtUsd(cap)} spent</span>
        <span className="text-muted">{g.revoked ? "stopped on-chain" : g.expiresAt && Date.parse(g.expiresAt) > Date.now() ? <>ends in <Countdown to={g.expiresAt} /></> : g.expiresAt ? `ended ${fmtDate(g.expiresAt)}` : null}</span>
      </div>
      <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-surface-2" aria-hidden><div className="h-full rounded-full bg-accent" style={{ width: `${cap > 0 ? Math.min(100, (spent / cap) * 100) : 0}%` }} /></div>
      {g.trades.length || g.refusals.length ? (
        <ul className="mt-2 space-y-1 text-[13px]">
          {g.trades.map((t) => (
            <li key={t.txHash} className="flex justify-between gap-2">
              {t.movedUsd ? (
                <span className="text-guard">Moved <span className="num">{fmtUsd(Number(t.movedUsd))}</span> to <span className="font-mono">{shortHex(t.movedTo?.[0] ?? g.session)}</span> outside a buy</span>
              ) : (
                <span>Bought <span className="num">{fmtNum(Number(t.shares), 2)}</span> {ticker} for <span className="num">{fmtUsd(Number(t.spentUsd))}</span></span>
              )}
              <a className="num shrink-0 text-muted underline" href={`https://sepolia.etherscan.io/tx/${t.txHash}`} target="_blank" rel="noreferrer">{t.txHash.slice(0, 10)}…</a>
            </li>
          ))}
          {g.refusals.slice(0, 3).map((r) => (
            <li key={r.at + r.amountUsd} className="text-guard">A request for <span className="num">{fmtUsd(Number(r.amountUsd))}</span> was refused: {r.reason}</li>
          ))}
        </ul>
      ) : null}
      {needsUpgrade ? (
        <div className="mt-2 rounded-xl bg-surface-2 p-3 text-[13px]" data-testid="permission-upgrade">
          <p>Your account is not a MetaMask smart account on Sepolia yet, so the agent cannot use this permission. Upgrading keeps your address and funds; MetaMask asks you to confirm it.</p>
          <button type="button" onClick={() => onUpgrade(g)} disabled={busy} className="mt-2 h-9 rounded-full bg-accent px-4 text-[13px] font-semibold text-accent-ink disabled:opacity-40">Upgrade account in wallet</button>
        </div>
      ) : null}
      {open ? (
        <button type="button" onClick={() => onRevoke(g)} disabled={busy} className="mt-2 h-9 rounded-full border border-line px-4 text-[13px] font-semibold hover:border-ink disabled:opacity-40">Revoke</button>
      ) : null}
    </li>
  );
}

/**
 * A principal grants an agent's session key a capped, time-boxed tUSDC allowance from their own
 * wallet (ERC-7715), watches what it buys, and revokes it. Uses the existing components only; the
 * redesign styles it later.
 */
export function AgentPermissions({ agent, ticker, base }: { agent: string; ticker: string; base: string }) {
  const [config, setConfig] = useState<PermissionsConfig | null>(null);
  const [served, setServed] = useState(true);
  // The account the dashboard is connected with, from the wallet layer itself, so the card follows a
  // connection, a switch or a disconnect without a reload.
  const [account, connect] = useAccount();
  const [principal, setPrincipal] = useState<string | null>(null);
  const [grants, setGrants] = useState<PermissionGrant[]>([]);
  const [choice, setChoice] = useState<string>(OTHER);
  const [session, setSession] = useState("");
  const [amount, setAmount] = useState("50");
  const [duration, setDuration] = useState<number>(86_400);
  const [state, setState] = useState<ActionState>({ kind: "idle" });

  useEffect(() => {
    if (!base) return;
    loadPermissionsConfig(base)
      .then((c) => {
        setConfig(c);
        if (c.agents[0]) setChoice(c.agents[0].address);
      })
      .catch(() => setServed(false));
    sharedAccount(browserWallet).then(setPrincipal).catch(() => undefined);
  }, [base]);

  useEffect(() => {
    setPrincipal(account);
  }, [account]);

  const refresh = useCallback(async () => {
    if (!base || !principal) return;
    const list = await loadGrants(base, principal, agent).catch(() => null);
    if (!list) return;
    if (await restoreGrants(base, principal, agent, list)) setGrants(await loadGrants(base, principal, agent));
    else setGrants(list);
  }, [base, principal, agent]);

  useEffect(() => {
    void refresh();
    if (!principal) return;
    const id = setInterval(() => void refresh(), 8_000);
    return () => clearInterval(id);
  }, [refresh, principal]);

  const picked = config?.agents.find((a) => a.address === choice);
  const target = picked ? picked.address : session.trim();
  // An open delegation (MetaMask's ANY_BENEFICIARY) or the zero address would let anyone redeem the grant.
  const open = /^0x0{36}(0a11|0000)$/i.test(target);
  const validTarget = /^0x[0-9a-fA-F]{40}$/.test(target) && !open;
  const validAmount = Number(amount) > 0;

  async function grant() {
    if (!base || !config) return setState({ kind: "error", message: "This is demo data. Permissions open when the dashboard reads the live API on Sepolia." });
    try {
      setState({ kind: "busy", step: "Connecting your wallet" });
      const who = account ?? ((await connect()), await browserWallet.account());
      if (!who) throw new Error("The wallet did not share an account.");
      setPrincipal(who);
      const g = await grantPermission(browserWallet, base, { principal: who, session: target, sessionName: picked?.name ?? shortHex(target), amountUsd: amount, durationSeconds: duration, agent, ticker, config }, (step) => setState({ kind: "busy", step }));
      setGrants((list) => [g, ...list.filter((x) => x.id !== g.id)]);
      const until = g.expiresAt ? fmtDate(g.expiresAt) : "revoked";
      setState({ kind: "done", text: g.principalReady === false ? `Granted: up to ${fmtUsd(Number(g.capUsd))} until ${until}. One more step below: upgrade your account so the agent can use it.` : `Granted: up to ${fmtUsd(Number(g.capUsd))} until ${until}.`, hashes: [] });
    } catch (e) {
      const message = e instanceof PermissionRequestError ? e.message : errorText(e);
      setState({ kind: "error", message });
    }
  }

  async function upgrade(g: PermissionGrant) {
    if (!base) return;
    try {
      setState({ kind: "busy", step: "Connecting your wallet" });
      const who = account ?? ((await connect()), await browserWallet.account());
      if (!who) throw new Error("The wallet did not share an account.");
      const hash = await upgradeAccount(browserWallet, base, who, g.token, g.id, (step) => setState({ kind: "busy", step }));
      setState({ kind: "done", text: "Your account is now a MetaMask smart account. The agent can use the permission.", hashes: [hash] });
      await refresh();
    } catch (e) {
      setState({ kind: "error", message: errorText(e) });
    }
  }

  async function revoke(g: PermissionGrant) {
    try {
      setState({ kind: "busy", step: "Connecting your wallet" });
      const who = account ?? ((await connect()), await browserWallet.account());
      if (!who) throw new Error("The wallet did not share an account.");
      const hashes = await revokePermission(browserWallet, base, g, (step) => setState({ kind: "busy", step }));
      setState({ kind: "done", text: "Revoked on-chain. The agent can spend nothing more with it.", hashes });
      await refresh();
    } catch (e) {
      setState({ kind: "error", message: errorText(e) });
    }
  }

  const busy = state.kind === "busy";
  if (!base || !served) return null;
  return (
    <Card className="p-5">
      <div data-testid="agent-permissions">
        <h2 className="text-[17px] font-semibold tracking-tight">Let an agent buy {ticker} for you</h2>
        <p className="mt-1 text-[13px] text-muted">Give an agent&apos;s key a capped, time-boxed tUSDC allowance from your own wallet. It trades through VouchMarket&apos;s API or MCP server, and you can revoke it whenever you like.</p>

        <label className="mt-4 block text-[13px] font-medium" htmlFor="perm-agent">Agent</label>
        {config?.agents.length ? (
          <select id="perm-agent" value={choice} onChange={(e) => setChoice(e.target.value)} className="mt-1 h-11 w-full rounded-xl border border-line bg-bg px-3 text-[14px] outline-none focus:border-ink">
            {config.agents.map((a) => <option key={a.address} value={a.address}>{a.name ?? shortHex(a.address)}</option>)}
            <option value={OTHER}>Another agent&apos;s key…</option>
          </select>
        ) : null}
        {!picked && open ? <p className="mt-1 text-[13px] text-guard">That is an open delegation anyone can redeem. Name the agent&apos;s own session key.</p> : null}
        {!picked ? (
          <input id={config?.agents.length ? "perm-session" : "perm-agent"} aria-label="Agent's session key" placeholder="0x… the agent's session key" value={session} onChange={(e) => setSession(e.target.value.trim())} className="mt-1 h-11 w-full rounded-xl border border-line bg-bg px-3 font-mono text-[13px] outline-none focus:border-ink" />
        ) : null}

        <label className="mt-3 block text-[13px] font-medium" htmlFor="perm-amount">Spend up to</label>
        <div className="mt-1 flex items-center rounded-xl border border-line bg-bg px-3 focus-within:border-ink">
          <input id="perm-amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ""))} className="num h-12 w-full bg-transparent text-[20px] font-semibold outline-none" />
          <span className="text-[14px] text-muted">tUSDC</span>
        </div>

        <div className="mt-3 text-[13px] font-medium" id="perm-duration">For</div>
        <div className="mt-1 flex gap-1 rounded-full bg-surface-2 p-1" role="radiogroup" aria-labelledby="perm-duration">
          {DURATIONS.map((d) => (
            <button key={d.seconds} type="button" role="radio" aria-checked={duration === d.seconds} onClick={() => setDuration(d.seconds)} className={`h-9 flex-1 rounded-full text-[14px] font-semibold ${duration === d.seconds ? "bg-surface text-ink shadow-sm" : "text-muted"}`}>{d.label}</button>
          ))}
        </div>

        <div className="mt-4 space-y-1.5 rounded-xl bg-surface-2 px-3 py-3 text-[13px]">
          <div className="flex justify-between gap-3"><span className="text-muted">Enforced on-chain</span><span className="text-right">cap, end time, revocation</span></div>
          <div className="flex justify-between gap-3"><span className="text-muted">VouchMarket will</span><span className="text-right">prepare buys of {ticker} that settle in your wallet</span></div>
          <div className="flex justify-between gap-3"><span className="text-muted">Standard</span><span className="text-right">ERC-7715, MetaMask 13.23+</span></div>
        </div>
        <p className="mt-2 text-[12px] text-muted" data-testid="permission-scope">On-chain the key can move up to the whole cap anywhere, not only into {ticker} buys. Grant only an agent you trust, and revoke when you are done.</p>

        <button type="button" onClick={grant} disabled={!validTarget || !validAmount || busy} className="mt-4 h-12 w-full rounded-full bg-accent text-[15px] font-semibold text-accent-ink disabled:opacity-40">
          {busy ? state.step : "Grant permission in wallet"}
        </button>
        <TxResult state={state} />

        {grants.length ? (
          <div className="mt-5 border-t border-line pt-3">
            <h3 className="text-[14px] font-semibold">Your permissions</h3>
            <ul className="divide-y divide-line">{[...new Map(grants.map((g) => [g.id, g])).values()].map((g) => <GrantRow key={g.id} g={g} ticker={ticker} onRevoke={revoke} onUpgrade={upgrade} busy={busy} />)}</ul>
          </div>
        ) : null}
        <p className="mt-3 text-[12px] text-muted">MetaMask&apos;s DelegationManager enforces the cap and the end time and stops the agent the moment you revoke. VouchMarket only prepares buys of {ticker} that settle in your wallet, in one transaction.</p>
      </div>
    </Card>
  );
}
