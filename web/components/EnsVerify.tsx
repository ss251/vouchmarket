"use client";

import { useState } from "react";
import type { Ens } from "@/lib/api-types";
import { shortHex } from "@/lib/format";
import { compare, readLive, type LiveRecords, type Verdict } from "@/lib/ens-live";

const MARK: Record<Verdict, [string, string]> = { match: ["matches", "text-up"], differs: ["differs", "text-guard"], unset: ["not set yet", "text-muted"] };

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
    <div className="mt-3 border-t border-line pt-3">
      <button type="button" onClick={run} disabled={state.kind === "busy"} className="h-9 w-full rounded-full border border-line text-[13px] font-semibold hover:border-ink disabled:opacity-50">
        {state.kind === "busy" ? "Reading Sepolia\u2026" : "Check it on Sepolia yourself"}
      </button>
      <p className="mt-1.5 text-[12px] text-muted">Your browser reads the name through the ENS Universal Resolver, not through our API, and compares each record.</p>
      {state.kind === "error" ? <p className="mt-2 text-[12px] text-guard" role="alert">{state.message}</p> : null}
      {state.kind === "done" ? (
        <div className="mt-2 text-[12px]" role="status">
          <div className="num text-muted">Block {state.live.block.toString()} · resolver <span className="font-mono" title={state.live.resolver}>{shortHex(state.live.resolver)}</span></div>
          <ul className="mt-1.5 space-y-1">
            {[["addr", ens.records.addr, state.live.addr] as const, ...texts.map((k) => [k, ens.records.text[k] ?? expect[k], state.live.text[k]] as const), ...datas.map((k) => [k, ens.records.data[k], state.live.data[k]] as const)].map(([k, a, c]) => {
              const v = compare(a, c);
              return (
                <li key={k} className="flex justify-between gap-2">
                  <span className="truncate font-mono">{k}</span>
                  <span className={`shrink-0 font-medium ${MARK[v][1]}`}>{MARK[v][0]}</span>
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
