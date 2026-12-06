"use client";

import { useState } from "react";
import "@/app/vm-agent.css";
import type { BidQuote, Ipo, PreparedTransactions } from "@/lib/api-types";
import { fmtNum, fmtPrice, fmtUsdc } from "@/lib/format";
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
    <section className="vm-panel vm-rail-card">
      <h2 className="vm-rail-head">Bid for {ticker}</h2>
      <p className="vm-rail-note">Set a budget and the most you&apos;ll pay a share. Everyone who fills pays the same clearing price, so there is nothing to snipe.</p>
      <div className="vm-field-group">
        <label className="vm-field-label" htmlFor="budget">Budget</label>
        <div className="vm-field-input-wrap">
          <input id="budget" inputMode="decimal" value={budget} onChange={(e) => setBudget(e.target.value.replace(/[^0-9.]/g, ""))} className="vm-field-input" />
          <span className="vm-field-unit">USDC</span>
        </div>
      </div>
      <div className="vm-field-group">
        <label className="vm-field-label" htmlFor="maxprice">Most you&apos;ll pay a share</label>
        <div className="vm-field-input-wrap">
          <input id="maxprice" inputMode="decimal" value={maxPrice} onChange={(e) => setMaxPrice(e.target.value.replace(/[^0-9.]/g, ""))} className="vm-field-input" />
          <span className="vm-field-unit">USDC</span>
        </div>
      </div>
      <div className="vm-kv-list vm-mono">
        <div className="vm-kv-row"><span>Clearing price now</span><span>{fmtPrice(clearing)}</span></div>
        <div className="vm-kv-row"><span>If it ended now</span><span>{fills ? `${fmtNum(b / clearing, 2)} shares` : "No fill"}</span></div>
        <div className="vm-kv-row"><span>You&apos;d pay</span><span>{fmtUsdc(fills ? b : 0)}</span></div>
      </div>
      {valid && !fills ? <p className="vm-bid-warn">Your maximum is at or below the clearing price, so this bid could not fill. Raise it above {fmtPrice(clearing)} USDC.</p> : null}
      <button type="button" onClick={submit} disabled={!live || !fills || state.kind === "busy"} className="vm-primary-btn">
        {state.kind === "busy" ? state.step : live ? "Review bid in wallet" : "Auction closed"}
      </button>
      <p className="vm-rail-note">Signed in your own wallet on Sepolia. The raise goes to the agent&apos;s governed treasury.</p>
      <TxResult state={state} />
    </section>
  );
}
