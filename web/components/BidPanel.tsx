"use client";

import { useState } from "react";
import type { Ipo, PreparedTransactions } from "@/lib/api-types";
import { fmtNum, fmtSharePrice, fmtUsd } from "@/lib/format";
import { connect, provider } from "./Wallet";

type State = { kind: "idle" } | { kind: "busy"; step: string } | { kind: "error"; message: string } | { kind: "done"; hashes: string[] };

export function BidPanel({ ipo, base, ticker }: { ipo: Ipo; base: string; ticker: string }) {
  const clearing = Number(ipo.clearingPriceUsd);
  const [budget, setBudget] = useState("500");
  const [maxPrice, setMaxPrice] = useState((Math.ceil(clearing * 1.1 * 100) / 100).toFixed(2));
  const [state, setState] = useState<State>({ kind: "idle" });
  const b = Number(budget);
  const m = Number(maxPrice);
  const valid = b > 0 && m > 0;
  const fills = valid && m > clearing;
  const live = ipo.status === "auction";

  async function submit() {
    if (!base) {
      setState({ kind: "error", message: "This is demo data. Bidding opens when the dashboard reads the live API on Sepolia." });
      return;
    }
    if (!provider()) {
      setState({ kind: "error", message: "No browser wallet found. Install one and switch it to Sepolia." });
      return;
    }
    try {
      setState({ kind: "busy", step: "Connecting your wallet" });
      const bidder = await connect();
      if (!bidder) throw new Error("The wallet did not share an account.");
      setState({ kind: "busy", step: "Preparing the bid" });
      const res = await fetch(new URL(`/v1/ipos/${ipo.agent.replace(/\.vouchmarket\.eth$/, "")}/bids/prepare`, base), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ bidder, budgetUsd: budget, maxPriceUsd: maxPrice }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body?.error?.message ?? `The API answered ${res.status}.`);
      const prepared = body.data as PreparedTransactions;
      const hashes: string[] = [];
      for (const tx of prepared.transactions) {
        setState({ kind: "busy", step: tx.description });
        const hash = (await provider()!.request({ method: "eth_sendTransaction", params: [{ from: bidder, to: tx.to, data: tx.data, value: "0x" + BigInt(tx.value).toString(16) }] })) as string;
        hashes.push(hash);
      }
      setState({ kind: "done", hashes });
    } catch (err) {
      setState({ kind: "error", message: err instanceof Error ? err.message : String(err) });
    }
  }

  return (
    <div>
      <h2 className="text-[17px] font-semibold tracking-tight">Bid for {ticker}</h2>
      <p className="mt-1 text-[13px] text-muted">Set a budget and the most you&apos;ll pay a share. Everyone who fills pays the same clearing price, so there is nothing to snipe.</p>
      <label className="mt-4 block text-[13px] font-medium" htmlFor="budget">Budget</label>
      <div className="mt-1 flex items-center rounded-xl border border-line bg-bg px-3 focus-within:border-ink">
        <input id="budget" inputMode="decimal" value={budget} onChange={(e) => setBudget(e.target.value.replace(/[^0-9.]/g, ""))} className="num h-12 w-full bg-transparent text-[20px] font-semibold outline-none" />
        <span className="text-[14px] text-muted">USDC</span>
      </div>
      <label className="mt-3 block text-[13px] font-medium" htmlFor="maxprice">Most you&apos;ll pay a share</label>
      <div className="mt-1 flex items-center rounded-xl border border-line bg-bg px-3 focus-within:border-ink">
        <input id="maxprice" inputMode="decimal" value={maxPrice} onChange={(e) => setMaxPrice(e.target.value.replace(/[^0-9.]/g, ""))} className="num h-12 w-full bg-transparent text-[20px] font-semibold outline-none" />
        <span className="text-[14px] text-muted">USDC</span>
      </div>
      <div className="mt-4 space-y-1.5 rounded-xl bg-surface-2 px-3 py-3 text-[14px]">
        <div className="flex justify-between"><span className="text-muted">Clearing price now</span><span className="num font-medium">{fmtSharePrice(clearing)}</span></div>
        <div className="flex justify-between"><span className="text-muted">If it ended now</span><span className="num font-medium">{fills ? `${fmtNum(b / clearing, 2)} shares` : "No fill"}</span></div>
        <div className="flex justify-between"><span className="text-muted">You&apos;d pay</span><span className="num font-medium">{fills ? fmtUsd(b) : fmtUsd(0)}</span></div>
      </div>
      {valid && !fills ? <p className="mt-2 text-[13px] text-guard">Your maximum is at or below the clearing price, so this bid could not fill. Raise it above {fmtSharePrice(clearing)}.</p> : null}
      <button type="button" onClick={submit} disabled={!live || !fills || state.kind === "busy"} className="mt-4 h-12 w-full rounded-full bg-accent text-[15px] font-semibold text-accent-ink disabled:opacity-40">
        {state.kind === "busy" ? state.step : live ? "Review bid in wallet" : "Auction closed"}
      </button>
      <p className="mt-2 text-center text-[12px] text-muted">Signed in your own wallet on Sepolia. The raise goes to the agent&apos;s governed treasury.</p>
      {state.kind === "error" ? <p className="mt-3 rounded-xl bg-guard-bg px-3 py-2 text-[13px] text-guard" role="alert">{state.message}</p> : null}
      {state.kind === "done" ? (
        <div className="mt-3 rounded-xl bg-up-bg px-3 py-2 text-[13px] text-up" role="status">
          Bid sent. {state.hashes.map((h) => <a key={h} className="num underline" href={`https://sepolia.etherscan.io/tx/${h}`} target="_blank" rel="noreferrer">{h.slice(0, 10)}… </a>)}
        </div>
      ) : null}
    </div>
  );
}
