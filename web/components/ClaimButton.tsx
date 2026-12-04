"use client";

import { useState } from "react";
import type { ClaimQuote, PreparedTransactions } from "@/lib/api-types";
import { fmtUsd } from "@/lib/format";
import { connect, errorText, post, sendAll } from "@/lib/wallet-api";
import { type ActionState, TxResult } from "./TxResult";

export function ClaimButton({ label, base }: { label: string; base: string }) {
  const [state, setState] = useState<ActionState>({ kind: "idle" });
  async function run() {
    if (!base) return setState({ kind: "error", message: "This is demo data. Claims open when the dashboard reads the live API on Sepolia." });
    try {
      setState({ kind: "busy", step: "Connecting your wallet" });
      const bidder = await connect();
      setState({ kind: "busy", step: "Preparing the claim" });
      const p = await post<PreparedTransactions<ClaimQuote>>(base, `/v1/ipos/${label}/claim/prepare`, { bidder });
      const hashes = await sendAll(bidder, p.transactions, (step) => setState({ kind: "busy", step }));
      setState({ kind: "done", text: `Claimed ${p.quote.shares} shares and ${fmtUsd(Number(p.quote.refundUsd))} back.`, hashes });
    } catch (e) {
      setState({ kind: "error", message: errorText(e) });
    }
  }
  return (
    <div>
      <button type="button" onClick={run} disabled={state.kind === "busy"} className="h-9 rounded-full bg-accent px-4 text-[13px] font-semibold text-accent-ink disabled:opacity-40">{state.kind === "busy" ? state.step : "Claim"}</button>
      <TxResult state={state} />
    </div>
  );
}
