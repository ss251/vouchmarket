import type { Agent } from "@/lib/api-types";
import { fmtDate, fmtUsd, shortHex } from "@/lib/format";
import { n } from "@/lib/num";
import { IconCheck, IconShieldOk, IconX } from "./Icons";
import { EnsVerify } from "./EnsVerify";
import { Card, ExtLink } from "./ui";

export function CharterCard({ a }: { a: Agent }) {
  const c = a.charter;
  const spent = n(c.spentTodayUsd);
  const daily = n(c.dailyLimitUsd);
  return (
    <Card className="p-5">
      <div className="flex items-center gap-2">
        <IconShieldOk className="h-[18px] w-[18px] text-up" />
        <h2 className="text-[15px] font-semibold">Charter</h2>
      </div>
      <p className="mt-1 text-[12px] text-muted">The treasury enforces every line on-chain. A trade that breaks one reverts.</p>
      <ul className="mt-3 space-y-2">
        {c.plain.map((line) => (
          <li key={line} className="flex gap-2 text-[14px] leading-snug">
            <IconCheck className="mt-[3px] h-3.5 w-3.5 shrink-0 text-muted" />
            <span>{line}</span>
          </li>
        ))}
      </ul>
      {a.status === "listed" ? (
        <div className="mt-4">
          <div className="flex justify-between text-[12px] text-muted">
            <span>Traded today</span>
            <span className="num">{fmtUsd(spent, 0)} of {fmtUsd(daily, 0)}</span>
          </div>
          <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-surface-2">
            <div className="h-full rounded-full bg-ink" style={{ width: `${Math.min(100, (spent / daily) * 100)}%` }} />
          </div>
        </div>
      ) : null}
      <div className="mt-4 border-t border-line pt-3 text-[12px] text-muted">
        Expires {fmtDate(c.expiresAt)} · hash <span className="font-mono">{shortHex(c.hash, 8, 6)}</span>
      </div>
    </Card>
  );
}

const KNOWN = ["agent-context", "agent-endpoint[mcp]", "nav", "holdings", "last-trade", "share-token", "treasury"];

export function EnsCard({ a }: { a: Agent }) {
  const e = a.ens;
  const text = Object.entries(e.records.text).sort(([x], [y]) => (KNOWN.indexOf(x) + 1 || 99) - (KNOWN.indexOf(y) + 1 || 99));
  return (
    <Card className="p-5">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-[15px] font-semibold">ENS name</h2>
        <ExtLink href={e.appUrl} className="text-[12px] text-muted">Open in ENS</ExtLink>
      </div>
      <div className="mt-1 break-all font-mono text-[13px]">{e.name}</div>
      <ul className="mt-3 space-y-2">
        {e.checks.map((c) => (
          <li key={c.id} className="flex gap-2 text-[14px] leading-snug" title={c.detail}>
            {c.ok === true ? <IconCheck className="mt-[3px] h-3.5 w-3.5 shrink-0 text-up" /> : c.ok === false ? <IconX className="mt-[3px] h-3.5 w-3.5 shrink-0 text-guard" /> : <span className="mt-[3px] h-3.5 w-3.5 shrink-0 text-center text-faint">?</span>}
            <span>
              {c.label}
              <span className="block text-[12px] text-muted">{c.detail}</span>
            </span>
          </li>
        ))}
      </ul>
      <details className="group mt-3 border-t border-line pt-3">
        <summary className="cursor-pointer list-none text-[13px] font-medium text-muted hover:text-ink">Records the name carries <span className="group-open:hidden">+</span><span className="hidden group-open:inline">−</span></summary>
        <dl className="mt-2 space-y-2 text-[12px]">
          {e.records.addr ? (<div><dt className="text-muted">addr</dt><dd className="break-all font-mono">{e.records.addr}</dd></div>) : null}
          {text.map(([k, v]) => (<div key={k}><dt className="break-all text-muted">{k}</dt><dd className="break-all font-mono">{v}</dd></div>))}
          {Object.entries(e.records.data).map(([k, v]) => (<div key={k}><dt className="text-muted">data: {k}</dt><dd className="break-all font-mono">{v}</dd></div>))}
        </dl>
      </details>
      <EnsVerify ens={e} rpc={process.env.NEXT_PUBLIC_SEPOLIA_RPC} />
    </Card>
  );
}

export function TreasuryCard({ a }: { a: Agent }) {
  const rows: [string, string, string][] = [
    ["Treasury", a.treasury.address, "Bloxchain governed account; holds the money"],
    ["Agent key", a.operator, "May only propose trades"],
    ["Sponsor", a.treasury.sponsor, "Approves big trades; holds no withdraw permission, though as owner it could grant itself one at once"],
    ["Guardian", a.treasury.guardian, "May halt; approves delisting sales"],
  ];
  if (a.share) rows.push(["Share token", a.share.token, `${a.share.symbol}, ${Number(a.share.outstanding).toLocaleString("en-US")} outstanding`]);
  return (
    <Card className="p-5">
      <h2 className="text-[15px] font-semibold">Who can do what</h2>
      <ul className="mt-3 space-y-3">
        {rows.map(([k, addr, note]) => (
          <li key={k} className="text-[14px]">
            <div className="flex items-baseline justify-between gap-2">
              <span className="font-medium">{k}</span>
              <ExtLink href={`https://sepolia.etherscan.io/address/${addr}`} className="num font-mono text-[12px] text-muted">{shortHex(addr)}</ExtLink>
            </div>
            <div className="text-[12px] text-muted">{note}</div>
          </li>
        ))}
      </ul>
    </Card>
  );
}
