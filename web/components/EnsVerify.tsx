"use client";

import "@/app/vm-rail.css";
import { useState } from "react";
import type { Ens } from "@/lib/api-types";
import { shortHex } from "@/lib/format";
import { compare, readLive, type LiveRecords, type Verdict } from "@/lib/ens-live";

const MARK: Record<Verdict, [string, string]> = { match: ["matches", "vm-val-lime"], differs: ["differs", "vm-val-red"], unset: ["not set yet", "vm-val-muted"] };

export function EnsVerify({ ens, rpc, expect = {} }: { ens: Ens; rpc?: string; expect?: Record<string, string> }) {
  const [state, setState] = useState<{ kind: "idle" } | { kind: "busy" } | { kind: "error"; message: string } | { kind: "done"; live: LiveRecords }>({ kind: "idle" });
  const texts = [...new Set([...Object.keys(ens.records.text), ...Object.keys(expect)])];
  const datas = Object.keys(ens.records.data);

  async function run() {
    setState({ kind: "busy" });
    try {
      setState({ kind: "done", live: await readLive(ens.name, texts, datas, rpc) });
    } catch (e) {
      setState({ kind: "error", message: e instanceof Error ? e.message.split("\n")[0] : String(e) });
    }
  }

  return (
    <div className="vm-rail-sub">
      <button type="button" onClick={run} disabled={state.kind === "busy"} className="vm-secondary-btn">
        {state.kind === "busy" ? "Reading Sepolia\u2026" : "Check it on Sepolia yourself"}
      </button>
      <p className="vm-rail-note">Your browser reads the name through the ENS Universal Resolver, not through our API, and compares each record.</p>
      {state.kind === "error" ? <p className="vm-result vm-result-error" role="alert">{state.message}</p> : null}
      {state.kind === "done" ? (
        <div className="vm-verify" role="status">
          <div className="vm-mono vm-verify-meta">Block {state.live.block.toString()} · resolver <span className="font-mono" title={state.live.resolver}>{shortHex(state.live.resolver)}</span></div>
          <ul className="vm-kv-list vm-mono">
            {[["addr", ens.records.addr, state.live.addr] as const, ...texts.map((k) => [k, ens.records.text[k] ?? expect[k], state.live.text[k]] as const), ...datas.map((k) => [k, ens.records.data[k], state.live.data[k]] as const)].map(([k, a, c]) => {
              const v = compare(a, c);
              return (
                <li key={k} className="vm-kv-row vm-kv-top">
                  <span className="vm-verify-key">{k}</span>
                  <span className={`vm-kv-fixed ${MARK[v][1]}`}>{MARK[v][0]}</span>
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
