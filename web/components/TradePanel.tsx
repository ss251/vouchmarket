"use client";

import { useState } from "react";
import type { PreparedTransactions, SwapQuote } from "@/lib/api-types";
import { fmtNum, fmtSharePrice, fmtUsd } from "@/lib/format";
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
      <div>
        <h2 className="text-[17px] font-semibold tracking-tight">Trading halted</h2>
        <p className="mt-1 text-[14px] text-muted">The delisting hook halted {ticker}&apos;s share pool so nobody trades at a stale price. Holders redeem at NAV instead.</p>
      </div>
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
    <div>
      <div className="flex gap-1 rounded-full bg-surface-2 p-1" role="tablist" aria-label="Buy or sell">
        {(["buy", "sell"] as const).map((s) => (
          <button key={s} role="tab" aria-selected={side === s} onClick={() => { setSide(s); setQuote(null); setAmount(s === "buy" ? "250" : "100"); }} className={`h-9 flex-1 rounded-full text-[14px] font-semibold ${side === s ? "bg-surface text-ink shadow-sm" : "text-muted"}`}>
            {s === "buy" ? "Buy" : "Sell"} {ticker}
          </button>
        ))}
      </div>
      <label className="mt-4 block text-[13px] font-medium" htmlFor="amount">{side === "buy" ? "Spend" : "Sell"}</label>
      <div className="mt-1 flex items-center rounded-xl border border-line bg-bg px-3 focus-within:border-ink">
        <input id="amount" inputMode="decimal" value={amount} onChange={(e) => { setAmount(e.target.value.replace(/[^0-9.]/g, "")); setQuote(null); }} className="num h-12 w-full bg-transparent text-[20px] font-semibold outline-none" />
        <span className="text-[14px] text-muted">{side === "buy" ? "USDC" : "shares"}</span>
      </div>
      <div className="mt-4 space-y-1.5 rounded-xl bg-surface-2 px-3 py-3 text-[14px]">
        {quote ? (
          <>
            <div className="flex justify-between"><span className="text-muted">Price</span><span className="num font-medium">{fmtSharePrice(Number(quote.q.priceUsd))}</span></div>
            <div className="flex justify-between"><span className="text-muted">Against NAV</span><span className="num font-medium">{quote.q.premiumPct >= 0 ? "+" : "−"}{Math.abs(quote.q.premiumPct).toFixed(2)}%</span></div>
            <div className="flex justify-between"><span className="text-muted">{side === "buy" ? "You get at least" : "You get at least"}</span><span className="num font-medium">{side === "buy" ? `${fmtNum(Number(quote.q.minOut), 2)} shares` : fmtUsd(Number(quote.q.minOut))}</span></div>
            <div className="flex justify-between"><span className="text-muted">Price impact</span><span className="num font-medium">{quote.q.priceImpactPct.toFixed(2)}%</span></div>
            <div className="flex justify-between text-[12px] text-muted"><span>{quote.q.route}</span><span>expires in <Countdown to={quote.q.expiresAt} /></span></div>
          </>
        ) : (
          <>
            <div className="flex justify-between"><span className="text-muted">Price now</span><span className="num font-medium">{priced ? fmtSharePrice(price) : "—"}</span></div>
            <div className="flex justify-between"><span className="text-muted">Against NAV</span><span className="num font-medium">{priced ? `${premium >= 0 ? "+" : "−"}${Math.abs(premium).toFixed(2)}% ${premium >= 0 ? "premium" : "discount"}` : "—"}</span></div>
            <div className="flex justify-between"><span className="text-muted">About</span><span className="num font-medium">{priced && a > 0 ? (side === "buy" ? `${fmtNum(estShares, 2)} shares` : fmtUsd(estUsd)) : "—"}</span></div>
            {priced ? null : <p className="text-[12px] text-muted">The pool&apos;s price is not read yet; a quote gives the exact price.</p>}
          </>
        )}
      </div>
      {quote ? (
        <button type="button" onClick={confirm} disabled={state.kind === "busy"} className="mt-4 h-12 w-full rounded-full bg-accent text-[15px] font-semibold text-accent-ink disabled:opacity-40">{state.kind === "busy" ? state.step : "Confirm in wallet"}</button>
      ) : (
        <button type="button" onClick={getQuote} disabled={!(a > 0) || state.kind === "busy"} className="mt-4 h-12 w-full rounded-full bg-accent text-[15px] font-semibold text-accent-ink disabled:opacity-40">{state.kind === "busy" ? state.step : "Get a quote"}</button>
      )}
      <p className="mt-2 text-center text-[12px] text-muted">Quoted by Uniswap&apos;s V4Quoter and settled on the agent&apos;s v4 pool on Sepolia.</p>
      <TxResult state={state} />
    </div>
  );
}
