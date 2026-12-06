"use client";

import "@/app/vm-rail.css";
import { useState } from "react";
import type { PreparedTransactions, SwapQuote } from "@/lib/api-types";
import { fmtNum, fmtPrice, fmtUsdc } from "@/lib/format";
import { connect, errorText, post, sendAll, signTyped } from "@/lib/wallet-api";
import { Countdown } from "./Countdown";
import { type ActionState, TxResult } from "./TxResult";

export function TradePanel({ label, ticker, price, nav, halted, base }: { label: string; ticker: string; price: number; nav: number; halted: boolean; base: string }) {
  const [side, setSide] = useState<"buy" | "sell">("buy");
  const [amount, setAmount] = useState("250");
  const [quote, setQuote] = useState<{ q: SwapQuote; trader: string } | null>(null);
  const [state, setState] = useState<ActionState>({ kind: "idle" });
  const a = Number(amount);
  const estShares = side === "buy" ? a / price : a;
  const estUsd = side === "buy" ? a : a * price;
  const priced = Number.isFinite(price) && price > 0;
  const premium = (price / nav - 1) * 100;

  if (halted) {
    return (
      <section className="vm-panel vm-rail-card">
        <div className="vm-rail-head">
          <h2>Trading halted</h2>
        </div>
        <p className="vm-rail-note">The delisting hook halted {ticker}&apos;s share pool so nobody trades at a stale price. Holders redeem at NAV instead.</p>
      </section>
    );
  }

  async function getQuote() {
    if (!base) return setState({ kind: "error", message: "This is demo data. Trading opens when the dashboard reads the live API on Sepolia." });
    try {
      setState({ kind: "busy", step: "Connecting your wallet" });
      const trader = await connect();
      setState({ kind: "busy", step: "Asking Uniswap for a quote" });
      const q = await post<SwapQuote>(base, `/v1/agents/${label}/quote`, { trader, side, amount, amountIn: side === "buy" ? "usd" : "shares", slippageBps: 50 });
      setQuote({ q, trader });
      setState({ kind: "idle" });
    } catch (e) {
      setState({ kind: "error", message: errorText(e) });
    }
  }

  async function confirm() {
    if (!quote) return;
    const { q, trader } = quote;
    try {
      const hashes: string[] = [];
      if (q.approval) hashes.push(...(await sendAll(trader, [{ step: "approve", ...q.approval }], (step) => setState({ kind: "busy", step }))));
      let permitSignature: string | undefined;
      if (q.permit) {
        setState({ kind: "busy", step: "Sign the Permit2 message" });
        permitSignature = await signTyped(trader, q.permit);
      }
      setState({ kind: "busy", step: "Preparing the swap" });
      const prepared = await post<PreparedTransactions>(base, "/v1/swaps/prepare", { quoteId: q.quoteId, permitSignature });
      hashes.push(...(await sendAll(trader, prepared.transactions, (step) => setState({ kind: "busy", step }))));
      setQuote(null);
      setState({ kind: "done", text: side === "buy" ? `Bought about ${fmtNum(Number(q.outShares), 2)} ${ticker}.` : `Sold ${amount} ${ticker}.`, hashes });
    } catch (e) {
      setState({ kind: "error", message: errorText(e) });
    }
  }

  return (
    <section className="vm-panel vm-rail-card">
      <div className="vm-trade-switch" role="tablist" aria-label="Buy or sell">
        {(["buy", "sell"] as const).map((s) => (
          <button key={s} type="button" role="tab" aria-selected={side === s} onClick={() => { setSide(s); setQuote(null); setAmount(s === "buy" ? "250" : "100"); }} className={`vm-switch-btn${side === s ? " vm-active" : ""}`}>
            {s === "buy" ? "Buy" : "Sell"}<span className="vm-sr-only"> {ticker}</span>
          </button>
        ))}
      </div>
      <div className="vm-field-group">
        <label className="vm-field-label" htmlFor="amount">{side === "buy" ? "Spend" : "Sell"}</label>
        <div className="vm-field-input-wrap">
          <input id="amount" inputMode="decimal" placeholder="0.00" value={amount} onChange={(e) => { setAmount(e.target.value.replace(/[^0-9.]/g, "")); setQuote(null); }} className="vm-field-input" />
          <span className="vm-field-unit">{side === "buy" ? "USDC" : "shares"}</span>
        </div>
      </div>
      <div className="vm-kv-list vm-mono">
        {quote ? (
          <>
            <div className="vm-kv-row"><span>Price</span><span>{fmtPrice(Number(quote.q.priceUsd))}</span></div>
            <div className="vm-kv-row"><span>Against NAV</span><span className={quote.q.premiumPct < 0 ? "vm-val-red" : "vm-val-lime"}>{quote.q.premiumPct >= 0 ? "+" : "−"}{Math.abs(quote.q.premiumPct).toFixed(2)}%</span></div>
            <div className="vm-kv-row"><span>You get at least</span><span>{side === "buy" ? `${fmtNum(Number(quote.q.minOut), 2)} shares` : fmtUsdc(Number(quote.q.minOut))}</span></div>
            <div className="vm-kv-row"><span>Price impact</span><span>{quote.q.priceImpactPct.toFixed(2)}%</span></div>
            <div className="vm-kv-row vm-kv-top"><span>{quote.q.route}</span><span className="vm-kv-fixed vm-val-muted">expires in <Countdown to={quote.q.expiresAt} /></span></div>
          </>
        ) : (
          <>
            <div className="vm-kv-row"><span>Price now</span><span>{priced ? fmtPrice(price) : "—"}</span></div>
            <div className="vm-kv-row"><span>Against NAV</span><span className={priced ? (premium < 0 ? "vm-val-red" : "vm-val-lime") : undefined}>{priced ? `${premium >= 0 ? "+" : "−"}${Math.abs(premium).toFixed(2)}% ${premium >= 0 ? "premium" : "discount"}` : "—"}</span></div>
            <div className="vm-kv-row"><span>About</span><span>{priced && a > 0 ? (side === "buy" ? `${fmtNum(estShares, 2)} shares` : fmtUsdc(estUsd)) : "—"}</span></div>
            <div className="vm-kv-row"><span>You get at least</span><span>—</span></div>
            <div className="vm-kv-row"><span>Price impact</span><span>—</span></div>
          </>
        )}
      </div>
      {quote || priced ? null : <p className="vm-rail-note">The pool&apos;s price is not read yet; a quote gives the exact price.</p>}
      {quote ? (
        <button type="button" onClick={confirm} disabled={state.kind === "busy"} className="vm-primary-btn">{state.kind === "busy" ? state.step : "Confirm in wallet"}</button>
      ) : (
        <button type="button" onClick={getQuote} disabled={!(a > 0) || state.kind === "busy"} className="vm-primary-btn">{state.kind === "busy" ? state.step : "Get a quote"}</button>
      )}
      <TxResult state={state} />
      <p className="vm-rail-note">Quoted by Uniswap&apos;s V4Quoter and settled on the agent&apos;s v4 pool on Sepolia.</p>
    </section>
  );
}
