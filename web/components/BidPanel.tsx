"use client";

import { useState } from "react";
import type { BidQuote, Ipo, PreparedTransactions } from "@/lib/api-types";
import { fmtNum, fmtSharePrice, fmtUsd } from "@/lib/format";
import { connect, errorText, post, sendAll } from "@/lib/wallet-api";
import { type ActionState, TxResult } from "./TxResult";

export function BidPanel({ ipo, base, ticker }: { ipo: Ipo; base: string; ticker: string }) {
  const clearing = Number(ipo.clearingPriceUsd);
  const [budget, setBudget] = useState("500");
  const [maxPrice, setMaxPrice] = useState((Math.ceil(clearing * 1.1 * 100) / 100).toFixed(2));
  const [state, setState] = useState<ActionState>({ kind: "idle" });
  const b = Number(budget);
  const m = Number(maxPrice);
  const valid = b > 0 && m > 0;
  const fills = valid && m > clearing;
  const live = ipo.status === "auction";

  async function submit() {
    if (!base) return setState({ kind: "error", message: "This is demo data. Bidding opens when the dashboard reads the live API on Sepolia." });
    try {
      setState({ kind: "busy", step: "Connecting your wallet" });
      const bidder = await connect();
      setState({ kind: "busy", step: "Preparing the bid" });
      const p = await post<PreparedTransactions<BidQuote>>(base, `/v1/ipos/${ipo.agent.replace(/\.vouchmarket\.eth$/, "")}/bids/prepare`, { bidder, budgetUsd: budget, maxPriceUsd: maxPrice });
      const hashes = await sendAll(bidder, p.transactions, (step) => setState({ kind: "busy", step }));
      setState({ kind: "done", text: `Bid placed: about ${fmtNum(Number(p.quote.estimatedShares), 2)} shares if it ended now.`, hashes });
    } catch (e) {
      setState({ kind: "error", message: errorText(e) });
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
      <TxResult state={state} />
    </div>
  );
}
