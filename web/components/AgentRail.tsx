import { Fragment } from "react";
import type { Agent } from "@/lib/api-types";
import { fmtDate, fmtUsd, shortHex } from "@/lib/format";
import { n } from "@/lib/num";
import { IconCheck, IconShieldOk, IconX } from "./Icons";
import { registrationKey, scanUrl } from "@/lib/ens-live";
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

const TOKEN = /(https?:\/\/[^\s,;]*[^\s,;.)]|0x[0-9a-fA-F]{40}(?![0-9a-fA-F])|0x[0-9a-fA-F]+(?:…|\.\.\.)[0-9a-fA-F]+|0x[0-9a-fA-F]{12,}|\d{4}-\d{2}-\d{2}(?:T[\d:]+Z)?)/;

function Token({ t }: { t: string }) {
  const url = t.match(/^(https?:\/\/)(.*)$/);
  if (url) {
    const segs = url[2].split(/(?<=\/)|(?=\.)/);
    return <span className="font-mono text-[11px]" title={t}>{segs.map((s, i) => <Fragment key={i}>{i ? <wbr /> : null}<span className="whitespace-nowrap">{i ? s : url[1] + s}</span></Fragment>)}</span>;
  }
  if (t.startsWith("0x")) return <span className="num whitespace-nowrap font-mono text-[11px]" title={t.includes(".") || t.includes("…") ? undefined : t}>{t.includes("...") ? t.replace("...", "…") : shortHex(t)}</span>;
  return <span className="whitespace-nowrap">{t}</span>;
}

export function Detail({ text }: { text: string }) {
  return <>{text.split(new RegExp(TOKEN, "g")).map((p, i) => (i % 2 ? <Token key={i} t={p} /> : p.replaceAll("...", "…")))}</>;
}

const KNOWN = ["alias", "description", "url", "avatar", "agent-context", "agent-endpoint[mcp]", "agent-endpoint[web]", "treasury", "share-token", "nav", "holdings", "last-trade"];

export function EnsCard({ a }: { a: Agent }) {
  const e = a.ens;
  const text = Object.entries(e.records.text).sort(([x], [y]) => (KNOWN.indexOf(x) + 1 || 99) - (KNOWN.indexOf(y) + 1 || 99));
  return (
    <Card className="p-5">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-[15px] font-semibold">ENS name</h2>
        <ExtLink href={e.appUrl} className="text-[12px] text-muted">Open in ENS</ExtLink>
      </div>
      <div className="mt-2 flex items-center gap-3">
        {e.records.text.avatar?.startsWith("https://") ? <img src={e.records.text.avatar} alt="" width={36} height={36} className="h-9 w-9 shrink-0 rounded-full border border-line" /> : null}
        <div className="min-w-0">
          {e.records.text.alias ? <div className="text-[14px] font-medium">{e.records.text.alias}</div> : null}
          <div className="break-all font-mono text-[13px]">{e.name}</div>
        </div>
      </div>
      {a.erc8004 ? <ExtLink href={a.erc8004.url ?? scanUrl(a.erc8004.agentId)} className="mt-2 inline-flex text-[12px] text-muted">{`ERC-8004 #${a.erc8004.agentId}${a.erc8004.active === false ? " · inactive" : ""} · 8004scan`}</ExtLink> : null}
      <ul className="mt-3 space-y-2">
        {e.checks.map((c) => {
          const note = c.id === "treasury-consent" && c.ok !== true;
          const label = note ? "Treasury account (ENSIP-28)" : c.label;
          const detail = note ? "Not listed on the name. ENSIP-28 needs the account itself to sign its consent, and the Bloxchain treasury can't sign under ERC-1271 yet." : c.detail;
          return (
            <li key={c.id} className="flex gap-2 text-[14px] leading-snug" data-check={c.id} title={detail}>
              <span role="img" aria-label={note ? "Note" : c.ok === true ? "Passes" : c.ok === false ? "Fails" : "Not checked"} className="mt-[3px] h-3.5 w-3.5 shrink-0">
                {note ? <span aria-hidden className="grid h-3.5 w-3.5 place-items-center rounded-full border border-faint text-[9px] font-semibold text-muted">i</span> : c.ok === true ? <IconCheck className="h-3.5 w-3.5 text-up" /> : c.ok === false ? <IconX className="h-3.5 w-3.5 text-guard" /> : <span aria-hidden className="block text-center text-faint">?</span>}
              </span>
              <span>
                {label}
                <span className="block text-[12px] text-muted"><Detail text={detail} /></span>
              </span>
            </li>
          );
        })}
      </ul>
      <details className="group mt-3 border-t border-line pt-3">
        <summary className="cursor-pointer list-none text-[13px] font-medium text-muted hover:text-ink">Records the name carries <span className="group-open:hidden">+</span><span className="hidden group-open:inline">−</span></summary>
        <dl className="mt-2 space-y-2 text-[12px]">
          {e.records.addr ? (<div><dt className="text-muted">addr</dt><dd className="break-all font-mono">{e.records.addr}</dd></div>) : null}
          {text.map(([k, v]) => (<div key={k}><dt className="break-all text-muted">{k}</dt><dd className={`break-all font-mono${v.includes("\n") ? " max-h-64 overflow-y-auto whitespace-pre-wrap rounded-md bg-surface-2 p-2" : ""}`}>{v}</dd></div>))}
          {Object.entries(e.records.data).map(([k, v]) => (<div key={k}><dt className="text-muted">data: {k}</dt><dd className="break-all font-mono">{v}</dd></div>))}
        </dl>
      </details>
      <EnsVerify ens={e} rpc={process.env.NEXT_PUBLIC_SEPOLIA_RPC} expect={a.erc8004 ? { [registrationKey(a.erc8004)]: "1" } : {}} />
    </Card>
  );
}

export function TreasuryCard({ a, names = {} }: { a: Agent; names?: Record<string, string> }) {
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
              <ExtLink href={`https://sepolia.etherscan.io/address/${addr}`} title={addr} className="num font-mono text-[12px] text-muted">{names[addr.toLowerCase()] ?? shortHex(addr)}</ExtLink>
            </div>
            {names[addr.toLowerCase()] ? <div className="num font-mono text-[11px] text-faint">{shortHex(addr)}</div> : null}
            <div className="text-[12px] text-muted">{note}</div>
          </li>
        ))}
      </ul>
    </Card>
  );
}
