"use client";

import { useState } from "react";
import type { PreparedTransactions, RedeemQuote } from "@/lib/api-types";
import { fmtUsd } from "@/lib/format";
import { connect, errorText, post, sendAll } from "@/lib/wallet-api";
import { type ActionState, TxResult } from "./TxResult";

export function RedeemButton({ label, base, text = "Redeem your shares" }: { label: string; base: string; text?: string }) {
  const [state, setState] = useState<ActionState>({ kind: "idle" });
  async function run() {
    if (!base) return setState({ kind: "error", message: "This is demo data. Redemption opens when the dashboard reads the live API on Sepolia." });
    try {
      setState({ kind: "busy", step: "Connecting your wallet" });
      const holder = await connect();
      setState({ kind: "busy", step: "Preparing the redemption" });
      const p = await post<PreparedTransactions<RedeemQuote>>(base, `/v1/agents/${label}/redeem/prepare`, { holder });
      const hashes = await sendAll(holder, p.transactions, (step) => setState({ kind: "busy", step }));
      setState({ kind: "done", text: `Redeemed ${p.quote.shares} shares for ${fmtUsd(Number(p.quote.payoutUsd))}.`, hashes });
    } catch (e) {
      setState({ kind: "error", message: errorText(e) });
    }
  }
  return (
    <div>
      <button type="button" onClick={run} disabled={state.kind === "busy"} className="inline-flex h-10 items-center rounded-full bg-accent px-5 text-[14px] font-semibold text-accent-ink disabled:opacity-40">{state.kind === "busy" ? state.step : text}</button>
      <TxResult state={state} />
    </div>
  );
}
