"use client";

import { useState } from "react";
import { connect, provider } from "./Wallet";

export function ApprovalActions({ id, base }: { id: string; base: string }) {
  const [msg, setMsg] = useState<{ tone: "ok" | "err"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function decide(decision: "approve" | "deny") {
    if (!base) return setMsg({ tone: "err", text: "This is demo data. Approvals are signed once the dashboard reads the live API on Sepolia." });
    if (!provider()) return setMsg({ tone: "err", text: "No browser wallet found." });
    setBusy(true);
    try {
      const signer = await connect();
      const post = async (path: string, body: unknown) => {
        const r = await fetch(new URL(path, base), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
        const j = await r.json();
        if (!r.ok) throw new Error(j?.error?.message ?? `The API answered ${r.status}.`);
        return j.data;
      };
      const prep = await post(`/v1/approvals/${id}/prepare`, { decision, signer });
      const signature = await provider()!.request({ method: "eth_signTypedData_v4", params: [signer, JSON.stringify(prep.typedData)] });
      await post(`/v1/approvals/${id}/submit`, { decision, signer, signature });
      setMsg({ tone: "ok", text: decision === "approve" ? "Approved. The treasury's relayer sends it; you pay no gas." : "Denied. The trade will not settle." });
    } catch (e) {
      setMsg({ tone: "err", text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <div className="flex gap-2">
        <button type="button" disabled={busy} onClick={() => decide("approve")} className="h-10 flex-1 rounded-full bg-accent text-[14px] font-semibold text-accent-ink disabled:opacity-40">Approve</button>
        <button type="button" disabled={busy} onClick={() => decide("deny")} className="h-10 flex-1 rounded-full border border-line text-[14px] font-semibold disabled:opacity-40">Deny</button>
      </div>
      {msg ? <p role="status" className={`mt-2 rounded-xl px-3 py-2 text-[13px] ${msg.tone === "ok" ? "bg-up-bg text-up" : "bg-guard-bg text-guard"}`}>{msg.text}</p> : null}
    </div>
  );
}
