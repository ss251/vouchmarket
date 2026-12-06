import "@/app/vm-rail.css";
import Link from "next/link";
import { Fragment } from "react";
import type { Agent } from "@/lib/api-types";
import { fmtNum, fmtStamp, fmtUsdc, shortHex } from "@/lib/format";
import { n } from "@/lib/num";
import { registrationKey, scanUrl } from "@/lib/ens-live";
import { EnsVerify } from "./EnsVerify";

function Stamp({ iso }: { iso: string }) {
  return <time dateTime={iso} title={new Date(iso).toUTCString()}>{fmtStamp(iso)}</time>;
}

// The sentence packages/ens writes for the charter's NAV floor, the rule a nav_floor delisting fired.
const FLOOR_LINE = /^Delisted if NAV per share falls below /;

export function CharterCard({ a }: { a: Agent }) {
  const c = a.charter;
  const spent = n(c.spentTodayUsd);
  const daily = n(c.dailyLimitUsd);
  const firedAt = a.delisting?.reason === "nav_floor" ? a.delisting.triggeredAt : null;
  return (
    <section className="vm-panel vm-rail-card">
      <div className="vm-rail-head">
        <h2>Charter</h2>
        <span className="vm-panel-meta">On-chain</span>
      </div>
      <p className="vm-rail-note">The treasury enforces every line on-chain. A trade that breaks one reverts.</p>
      {c.plain.length ? (
        <ul className="vm-charter-lines">
          {c.plain.map((line) =>
            firedAt && FLOOR_LINE.test(line) ? (
              <li key={line} className="vm-charter-fired">
                <span className="vm-fired-tag">Rule fired · <Stamp iso={firedAt} /></span>
                <div>{line}</div>
              </li>
            ) : (
              <li key={line}>{line}</li>
            ),
          )}
        </ul>
      ) : null}
      <div className="vm-meter-wrap">
        {a.status === "listed" ? (
          <>
            <div className="vm-kv-row vm-mono">
              <span>Traded today</span>
              <span>{fmtNum(spent)} of {fmtUsdc(daily, 0)}</span>
            </div>
            <div className="vm-meter-track">
              <div className="vm-meter-fill vm-meter-load" style={{ width: `${daily > 0 ? Math.min(100, (spent / daily) * 100) : 0}%` }} />
            </div>
          </>
        ) : null}
        <p className="vm-rail-note">Expires <Stamp iso={c.expiresAt} /> · hash <span className="vm-mono" title={c.hash}>{shortHex(c.hash, 8, 6)}</span></p>
      </div>
    </section>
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

const CHECK_MARK = { note: ["Note", "vm-val-muted"], pass: ["Passes", "vm-val-lime"], fail: ["Fails", "vm-val-red"], unknown: ["Not checked", "vm-val-muted"] } as const;

function recordTag(id: string, key: string, label = key.replace(/0x[0-9a-fA-F]{12,}/g, (hex) => shortHex(hex))) {
  return { id, label, title: label === key ? undefined : key };
}

function sortedRecords(e: Agent["ens"]) {
  return { text: Object.entries(e.records.text).sort(([x], [y]) => (KNOWN.indexOf(x) + 1 || 99) - (KNOWN.indexOf(y) + 1 || 99)), data: Object.entries(e.records.data) };
}

export function EnsCard({ a }: { a: Agent }) {
  const e = a.ens;
  const { text, data } = sortedRecords(e);
  const avatar = e.records.text.avatar?.startsWith("https://") ? e.records.text.avatar : null;
  const alias = e.records.text.alias;
  const removedAt = a.delisting?.nameRemovedAt ?? null;
  const replacement = a.delisting?.replacement ?? a.lineage.next;
  const scan = a.erc8004 ? `ERC-8004 #${a.erc8004.agentId}${a.erc8004.active === false ? " · inactive" : ""}` : null;
  const tags = [
    ...(e.records.addr && !/^0x0{40}$/.test(e.records.addr) ? [recordTag("addr", "addr")] : []),
    ...text.map(([k, v]) => (k === "alias" ? recordTag("text:alias", `alias "${v}"`) : recordTag(`text:${k}`, k))),
    ...data.map(([k]) => recordTag(`data:${k}`, k)),
  ];
  return (
    <section className="vm-panel vm-rail-card">
      <div className="vm-rail-head vm-ens-head">
        <h2 className={`vm-mono vm-ens-name${removedAt ? " vm-ens-name-removed" : ""}`}><span className="vm-sr-only">ENS name </span>{e.name}</h2>
        {avatar || alias ? (
          <span className="vm-ens-alias">
            {avatar ? <img src={avatar} alt="" width={18} height={18} className="vm-ens-avatar" /> : null}
            {alias ? <span>{alias}</span> : null}
          </span>
        ) : null}
      </div>
      {removedAt ? <span className="vm-ens-removed-badge"><span>Removed <Stamp iso={removedAt} /></span></span> : null}
      {removedAt && replacement ? <p className="vm-rail-note">Replaced by <Link href={`/agents/${replacement.replace(/\.vouchmarket\.eth$/, "")}`}>{replacement}</Link>.</p> : null}
      <div className="vm-ens-links">
        <a href={e.appUrl} target="_blank" rel="noreferrer">Open in ENS</a>
        {a.erc8004 ? (
          <span className="vm-val-muted">
            <span aria-hidden="true">{scan} · </span>
            <a href={a.erc8004.url ?? scanUrl(a.erc8004.agentId)} target="_blank" rel="noreferrer" aria-label={`${scan} · 8004scan`}>8004scan</a>
          </span>
        ) : null}
      </div>
      {tags.length ? (
        <div className="vm-record-tags">
          {tags.map((t) => <span key={t.id} className="vm-record-tag" title={t.title}>{t.label}</span>)}
        </div>
      ) : null}
    </section>
  );
}

// What the name proves, under the rules in the main column. The frame's ENS card stops at the record tags; the checks,
// the records and the browser's own re-read made the real rail run far past the main column, so they sit here.
export function EnsChecks({ a }: { a: Agent }) {
  const e = a.ens;
  const { text, data } = sortedRecords(e);
  return (
    <section className="vm-panel vm-roles-panel vm-ens-checks">
      <div className="vm-panel-head">
        <h2 className="vm-panel-title">What the ENS name proves</h2>
        <span className="vm-panel-meta">ENS on Sepolia</span>
      </div>
      {e.checks.length ? (
        <ul className="vm-role-list">
          {e.checks.map((c) => {
            const note = c.id === "treasury-consent" && c.ok !== true;
            const label = note ? "Treasury account (ENSIP-28)" : c.label;
            const detail = note ? "Not listed on the name. ENSIP-28 needs the account itself to sign its consent, and the Bloxchain treasury can't sign under ERC-1271 yet." : c.detail;
            const [mark, tone] = CHECK_MARK[note ? "note" : c.ok === true ? "pass" : c.ok === false ? "fail" : "unknown"];
            return (
              <li key={c.id} className="vm-role-item" data-check={c.id} title={detail}>
                <div className="vm-role-top vm-role-top-start">
                  <span className="vm-role-name">{label}</span>
                  <span role="img" aria-label={mark} className={`vm-mono vm-check-mark ${tone}`}>{mark}</span>
                </div>
                <div className="vm-role-desc"><Detail text={detail} /></div>
              </li>
            );
          })}
        </ul>
      ) : null}
      <div className="vm-rail-card vm-ens-checks-foot">
        <details className="vm-rail-sub vm-records">
          <summary>Records the name carries <span aria-hidden="true" className="vm-mono"><span className="vm-records-plus">+</span><span className="vm-records-minus">−</span></span></summary>
          <dl>
            {e.records.addr ? (<div><dt>addr</dt><dd>{e.records.addr}</dd></div>) : null}
            {text.map(([k, v]) => (<div key={k}><dt>{k}</dt><dd className={v.includes("\n") ? "vm-records-long" : undefined} tabIndex={v.includes("\n") ? 0 : undefined}>{v}</dd></div>))}
            {data.map(([k, v]) => (<div key={k}><dt>data: {k}</dt><dd>{v}</dd></div>))}
          </dl>
        </details>
        <EnsVerify ens={e} rpc={process.env.NEXT_PUBLIC_SEPOLIA_RPC} expect={a.erc8004 ? { [registrationKey(a.erc8004)]: "1" } : {}} />
      </div>
    </section>
  );
}

export function TreasuryCard({ a, names = {} }: { a: Agent; names?: Record<string, string> }) {
  const rows: [string, string, string][] = [
    ["Treasury", a.treasury.address, "Bloxchain governed account; holds the money"],
    ["Agent key", a.operator, "May only propose trades"],
    ["Guardian", a.treasury.guardian, "May halt; approves delisting sales"],
    ["Sponsor", a.treasury.sponsor, "Approves big trades; holds no withdraw permission, though as owner it could grant itself one at once"],
  ];
  if (a.share) rows.push(["Share token", a.share.token, `${a.share.symbol}, ${Number(a.share.outstanding).toLocaleString("en-US")} outstanding`]);
  return (
    <section className="vm-panel vm-roles-panel">
      <div className="vm-panel-head">
        <h2 className="vm-panel-title">Who can do what</h2>
      </div>
      <ul className="vm-role-list">
        {rows.map(([k, addr, note]) => {
          const name = names[addr.toLowerCase()];
          return (
            <li key={k} className="vm-role-item">
              <div className="vm-role-top vm-role-top-start">
                <span className="vm-role-name">{k}</span>
                <a href={`https://sepolia.etherscan.io/address/${addr}`} title={addr} target="_blank" rel="noreferrer" className="vm-mono vm-role-link">{name ?? shortHex(addr)}</a>
              </div>
              {name ? <div className="vm-mono vm-role-addr">{shortHex(addr)}</div> : null}
              <div className="vm-role-desc">{note}</div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
