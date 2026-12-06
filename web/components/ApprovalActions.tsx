"use client";

import { useState } from "react";
import type { Approval, ApprovalPrepared } from "@/lib/api-types";
import { connect, errorText, post, signTyped } from "@/lib/wallet-api";
import { type ActionState, TxResult } from "./TxResult";

export function ApprovalActions({ id, base }: { id: string; base: string }) {
  const [state, setState] = useState<ActionState>({ kind: "idle" });

  async function decide(decision: "approve" | "deny") {
    if (!base) return setState({ kind: "error", message: "This is demo data. Approvals are signed once the dashboard reads the live API on Sepolia." });
    try {
      setState({ kind: "busy", step: "Connecting your wallet" });
      const signer = await connect();
      setState({ kind: "busy", step: "Preparing the approval" });
      const prep = await post<ApprovalPrepared>(base, `/v1/approvals/${id}/prepare`, { decision, signer });
      setState({ kind: "busy", step: "Sign in your wallet" });
      const signature = await signTyped(signer, prep.typedData);
      setState({ kind: "busy", step: "The treasury's relayer is sending it" });
      const done = await post<Approval>(base, `/v1/approvals/${id}/submit`, { decision, signer, signature });
      setState({ kind: "done", text: decision === "approve" ? "Approved; the trade settles. You paid no gas." : "Denied; the trade will not settle.", hashes: done.decision ? [done.decision.hash] : [] });
    } catch (e) {
      setState({ kind: "error", message: errorText(e) });
    }
  }

  const busy = state.kind === "busy";
  return (
    <div>
      <div className="vm-approval-actions">
        <button type="button" disabled={busy} onClick={() => decide("approve")} className="vm-primary-btn">{busy ? state.step : "Approve"}</button>
        <button type="button" disabled={busy} onClick={() => decide("deny")} className="vm-secondary-btn">Deny</button>
      </div>
      <TxResult state={state} />
    </div>
  );
}
