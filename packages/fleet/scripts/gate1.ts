// Gate 1, end to end on a Sepolia fork (or Sepolia itself): an agent IPO clears through Uniswap's
// Liquidity Launchpad and pays its raise to the agent's governed treasury; the sponsor adopts the
// charter through the treasury; the agent buys a test stock at the reporter's price; and the charter
// refuses an over-limit trade and an asset outside it. Every step is a real transaction; refusals
// land on-chain as failed inner calls of the treasury. Writes a summary to GATE_OUT.
//
//   RPC_URL=http://127.0.0.1:8611 DEPLOYMENTS_FILE=... GATE_OUT=... bun packages/fleet/scripts/gate1.ts ai-bull
//
// Before it: C1's DeployMarket on the chain, report.ts and keep.ts once, configure-treasuries.ts.
//
// CHARTER_FLOOR_BPS (default 8500) sets the charter's NAV floor as a share of the NAV per share at
// listing; AUCTION_BLOCKS (default 21) is the auction's length; STEP_PAUSE_SECONDS (default 0) waits
// between steps so each lands on a watching dashboard on its own. A strategy that holds at listing
// ends the run after the charter: the fleet loop trades it from there.

import { erc20Abi, getAddress, maxUint256, namehash, parseUnits, type Account, type Address, type Hex } from "viem";
import { charterSettlementAbi, continuousClearingAuctionAbi, testStockAbi, vouchMarketAbi, vouchPriceFeedAbi } from "@agentic-markets/abis";
import { LAUNCH_STRATEGIES } from "@agentic-markets/agents/strategies";
import { route } from "@agentic-markets/agents/charter";
import type { Charter, Market, Portfolio } from "@agentic-markets/agents/types";
import { readDeployments } from "@agentic-markets/ens/deployments";
import { isLocal, loadAccount, publicClient, walletClient } from "@agentic-markets/ens/env";
import { marketContracts } from "@agentic-markets/governed/contracts";
import { agentTrade, sponsorAdoptCharter, sponsorApprove, type CallOutcome, type TreasuryCtx } from "@agentic-markets/governed/treasury";
import { sealTreasury } from "@agentic-markets/governed/seal";
import { bid, listAgent, migrate, PERMIT2, q96ToUsd, settleBid } from "../src/ipo.ts";

const label = process.argv[2] ?? "ai-bull";
const pc = publicClient();
const local = isLocal();
const mc = await marketContracts();
if (!mc.market || !mc.settlement || !mc.quote || !mc.feed) throw new Error("market contracts missing from the deployments file");
const gov = (await readDeployments()).governed as { treasuries: Record<string, { account: Address }> };
const treasury = getAddress(gov.treasuries[label]!.account);
const sponsor = await loadAccount("principal");
const relayer = await loadAccount("relayer");
const guardian = await loadAccount("sentinel");
const agent = await loadAccount(`agent-${label}`);
const issuer = await loadAccount("c1-deployer");
const bidders = await Promise.all(["bidder-1", "bidder-2", "bidder-3"].map((r) => loadAccount(r)));
const ctx: TreasuryCtx = { pc, treasury, settlement: mc.settlement, relayer };
const usdc = mc.quote;
const strategy = LAUNCH_STRATEGIES[label]!;
const universe = strategy.universe.filter((s) => mc.stocks[s]);
const summary: Record<string, unknown> = { label, treasury, chain: local ? "sepolia-fork" : "sepolia" };
const tx = (h: Hex) => (local ? h : `https://sepolia.etherscan.io/tx/${h}`);
const FLOOR_BPS = BigInt(process.env.CHARTER_FLOOR_BPS ?? 8500);
if (FLOOR_BPS <= 0n || FLOOR_BPS > 10_000n) throw new Error("CHARTER_FLOOR_BPS must be 1 to 10000");
const AUCTION_BLOCKS = Number(process.env.AUCTION_BLOCKS ?? 21);
if (!Number.isInteger(AUCTION_BLOCKS) || AUCTION_BLOCKS < 2 || AUCTION_BLOCKS > 29) throw new Error("AUCTION_BLOCKS must be 2 to 29: the auction releases 3.5 % of supply a block");
const PAUSE_MS = local ? 0 : Number(process.env.STEP_PAUSE_SECONDS ?? 0) * 1000;
const pause = () => (PAUSE_MS > 0 ? Bun.sleep(PAUSE_MS) : Promise.resolve());

async function untilBlock(target: bigint) {
  const now = await pc.getBlockNumber();
  if (now >= target) return;
  if (local) await pc.request({ method: "anvil_mine" as never, params: [`0x${(target - now).toString(16)}`] as never });
  else while ((await pc.getBlockNumber()) < target) await Bun.sleep(4000);
}
async function fund(a: Account, usdcAmount: bigint) {
  if (local) await pc.request({ method: "anvil_setBalance" as never, params: [a.address, "0x16345785D8A0000"] as never });
  const wc = walletClient(issuer);
  const h = await wc.writeContract({ account: issuer, chain: wc.chain, address: usdc, abi: testStockAbi, functionName: "mint", args: [a.address, usdcAmount] });
  await pc.waitForTransactionReceipt({ hash: h });
}

// ---- 1. IPO
console.log(`1. ${label} IPO through VouchMarket and the Launchpad (treasury ${treasury})`);
const amounts = [4000n, 3000n, 2000n];
const premiums = [150n, 140n, 130n];
for (const [i, b] of bidders.entries()) {
  await fund(b, amounts[i]! * 10n ** 6n);
  const allowance = await pc.readContract({ address: usdc, abi: erc20Abi, functionName: "allowance", args: [b.address, PERMIT2] });
  if (allowance < amounts[i]! * 10n ** 6n) {
    const wc = walletClient(b);
    await pc.waitForTransactionReceipt({ hash: await wc.writeContract({ account: b, chain: wc.chain, address: usdc, abi: erc20Abi, functionName: "approve", args: [PERMIT2, maxUint256] }) });
  }
}
console.log(`   bidders funded with ${amounts.join(", ")} tUSDC and Permit2 approved`);
if (local) for (const a of [sponsor, relayer, agent, issuer]) await pc.request({ method: "anvil_setBalance" as never, params: [a.address, "0x16345785D8A0000"] as never });
const node = namehash(`${label}.vouchmarket.eth`);
const [approvedTreasury, approvedSponsor] = await pc.readContract({ address: mc.market, abi: vouchMarketAbi, functionName: "listingApproval", args: [node] });
if (approvedTreasury !== treasury || approvedSponsor !== sponsor.address) {
  const wc = walletClient(issuer);
  const h = await wc.writeContract({ account: issuer, chain: wc.chain, address: mc.market, abi: vouchMarketAbi, functionName: "approveListing", args: [node, treasury, sponsor.address] });
  const r = await pc.waitForTransactionReceipt({ hash: h });
  if (r.status !== "success") throw new Error(`approveListing reverted ${h}`);
  console.log(`   the registrar approved the listing: ${label} with treasury ${treasury}, sponsor ${sponsor.address}  ${tx(h)}`);
  summary.approveTx = h;
}
const listing = await listAgent(pc, sponsor, mc.market, {
  label,
  parent: "vouchmarket.eth",
  treasury,
  supply: parseUnits("10000", 18),
  reservedForLP: parseUnits("2000", 18),
  blocks: AUCTION_BLOCKS,
  floorUsd: 1,
  lpRateMps: 5_000_000,
});
console.log(`   listed: share ${listing.share}, auction ${listing.auction}  ${tx(listing.listTx)}`);
await untilBlock(listing.startBlock);
const bids: { bidder: Address; id: bigint; maxUsd: number; amount: string; hash: Hex }[] = [];
for (const [i, b] of bidders.entries()) {
  const max = (listing.floor * premiums[i]!) / 100n;
  const r = await bid(pc, b, usdc, listing.auction, max, amounts[i]! * 10n ** 6n);
  bids.push({ bidder: b.address, id: r.bidId, maxUsd: q96ToUsd(max), amount: amounts[i]!.toString(), hash: r.hash });
  console.log(`   bid ${amounts[i]} USDC at up to ${q96ToUsd(max)} from ${b.address}  ${tx(r.hash)}`);
  if (local) await untilBlock((await pc.getBlockNumber()) + 2n);
  else if (i < bidders.length - 1) await Bun.sleep(Math.min(PAUSE_MS, 45_000));
}
await untilBlock(listing.endBlock + 2n);
const m = await migrate(pc, relayer, listing.auction, mc.market, listing.share);
const clearing = await pc.readContract({ address: listing.auction, abi: continuousClearingAuctionAbi, functionName: "clearingPrice" });
const raised = await pc.readContract({ address: listing.auction, abi: continuousClearingAuctionAbi, functionName: "currencyRaised" });
for (const b of bids) {
  const exit = await settleBid(pc, relayer, listing.auction, b.id);
  if (exit?.how === "exitPartiallyFilledBid") console.log(`   bid ${b.id} sat at the clearing price, so it was filled in part: exited ${tx(exit.exitTx!)}, ${(Number(exit.tokensFilled) / 1e18).toFixed(2)} shares claimed`);
}
const toTreasury = await pc.readContract({ address: usdc, abi: erc20Abi, functionName: "balanceOf", args: [treasury] });
const holders = await Promise.all(bidders.map((b) => pc.readContract({ address: listing.share, abi: erc20Abi, functionName: "balanceOf", args: [b.address] })));
console.log(`   cleared at ${q96ToUsd(clearing)} USDC/share; raised ${Number(raised) / 1e6}; treasury holds ${Number(toTreasury) / 1e6} USDC  migrate ${tx(m.transactionHash)}`);
console.log(`   bidders hold ${holders.map((h) => (Number(h) / 1e18).toFixed(2)).join(", ")} shares`);
const navPerShare = await pc.readContract({ address: mc.market, abi: vouchMarketAbi, functionName: "navPerShare", args: [listing.share] });
console.log(`   market holds pool positions ${m.positions.join(", ")}; NAV per share ${Number(navPerShare) / 1e6} against the clearing price ${q96ToUsd(clearing)}`);
await pause();
summary.ipo = { ...listing, clearingUsd: q96ToUsd(clearing), raisedUsd: Number(raised) / 1e6, toTreasuryUsd: Number(toTreasury) / 1e6, migrateTx: m.transactionHash, positions: m.positions, navPerShareUsd: Number(navPerShare) / 1e6, bids, holders: holders.map(String) };

// ---- 2. Charter, adopted by the sponsor through the treasury
console.log("2. The sponsor adopts the charter through the treasury");
const block = await pc.getBlock();
const charterParams = {
  guardian: guardian.address,
  expiry: block.timestamp + 30n * 86400n,
  maxTradeQuote: parseUnits("1000", 6),
  dailyLimitQuote: parseUnits("5000", 6),
  maxWeightBps: 6000,
  bandBpsOpen: 100,
  bandBpsClosed: 300,
  maxPriceAge: 900,
  navFloorPerShare: navPerShare ? (navPerShare * FLOOR_BPS) / 10_000n : parseUnits("0.5", 6),
  assets: universe.map((s) => mc.stocks[s]!),
};
const steps: [string, () => Promise<CallOutcome>][] = [
  ["adoptCharter", () => sponsorAdoptCharter(ctx, sponsor, charterParams)],
  ["approve tUSDC", () => sponsorApprove(ctx, sponsor, usdc, 2n ** 255n)],
  ...universe.map((s) => [`approve ${s}`, () => sponsorApprove(ctx, sponsor, mc.stocks[s]!, 2n ** 255n)] as [string, () => Promise<CallOutcome>]),
];
const charterTxs: Record<string, Hex> = {};
for (const [what, run] of steps) {
  let r: CallOutcome | undefined;
  for (let attempt = 1; !r; attempt++) {
    try {
      r = await run();
    } catch (e) {
      if (attempt >= 4 || !String(e).includes("InvalidNonce")) throw e;
      console.log(`   ${what}: the node's view of the treasury nonce lagged, trying again`);
      await Bun.sleep(15_000);
    }
  }
  if (!r.ok) throw new Error(`${what} failed: ${r.refusal}  ${r.hash}`);
  charterTxs[what] = r.hash;
  console.log(`   ok  ${what}  ${tx(r.hash)}`);
}
const sealed = await sealTreasury(pc, treasury, sponsor, relayer);
console.log(`   sealed: ${sealed ? `removed ${sealed.removed.join("; ")}  ${tx(sealed.hash)}` : "already sealed"}`);
if (sealed) charterTxs.seal = sealed.hash;
const charterHash = await pc.readContract({ address: mc.settlement, abi: charterSettlementAbi, functionName: "charterHash", args: [treasury] });
summary.charter = { params: { ...charterParams, assets: universe }, hash: charterHash, txs: charterTxs };
console.log(`   NAV floor ${Number(charterParams.navFloorPerShare) / 1e6} USDC/share, ${Number(FLOOR_BPS) / 100} % of the NAV per share at listing`);
await pause();

// ---- 3. The agent decides and trades at the reporter's price
console.log("3. The agent trades under its charter");
const quotes: Market["quotes"] = {};
for (const s of universe) {
  const p = await pc.readContract({ address: mc.feed, abi: vouchPriceFeedAbi, functionName: "priceOf", args: [mc.stocks[s]!] });
  const usd = Number(p.price) / 1e6;
  quotes[s] = { symbol: s, priceUsd: usd, stale: p.stale, history: [{ t: Number(block.timestamp), priceUsd: usd }] };
}
const market: Market = { now: Number(block.timestamp), marketOpen: false, quotes, signals: {} };
const portfolio: Portfolio = { cashUsd: Number(toTreasury) / 1e6, quantities: {} };
const charter: Charter = {
  assets: universe.map((s) => ({ symbol: s, maxWeightPct: charterParams.maxWeightBps / 100 })),
  autoLimitUsd: 1000,
  dailyLimitUsd: 5000,
  spentTodayUsd: 0,
  bandOpenBps: charterParams.bandBpsOpen,
  bandClosedBps: charterParams.bandBpsClosed,
  navFloorPerShareUsd: Number(charterParams.navFloorPerShare) / 1e6,
  expiresAt: Number(charterParams.expiry),
  minCashPct: 10,
};
const decision = strategy.decide(market, portfolio, charter);
if (decision.kind !== "trade") {
  console.log(`   decision: hold - ${decision.reason}  The fleet loop trades from here.`);
  summary.decision = decision;
  if (process.env.GATE_OUT) await Bun.write(process.env.GATE_OUT, JSON.stringify(summary, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 2));
  process.exit(0);
}
console.log(`   decision: ${decision.reason}  (route: ${route(decision, market, portfolio, charter).path})`);
const asset = mc.stocks[decision.symbol]!;
const before = await pc.readContract({ address: asset, abi: erc20Abi, functionName: "balanceOf", args: [treasury] });
const t1 = await agentTrade(ctx, agent, { asset, buy: true, amountIn: parseUnits(decision.notionalUsd.toFixed(6), 6), minAmountOut: 0n });
const got = (await pc.readContract({ address: asset, abi: erc20Abi, functionName: "balanceOf", args: [treasury] })) - before;
const execUsd = got ? decision.notionalUsd / (Number(got) / 1e18) : 0;
console.log(`   ${t1.ok ? "filled" : `FAILED ${t1.refusal}`}: ${(Number(got) / 1e18).toFixed(4)} ${decision.symbol} at ${execUsd.toFixed(4)} vs reporter ${quotes[decision.symbol]!.priceUsd}  ${tx(t1.hash)}`);
if (!t1.ok) throw new Error("the in-charter trade did not fill");
summary.trade = { decision, hash: t1.hash, filled: got.toString(), execUsd, reporterUsd: quotes[decision.symbol]!.priceUsd };

// ---- 4. Refusals
console.log("4. The charter refuses");
const outside = Object.keys(mc.stocks).find((s) => !universe.includes(s))!;
const refusals = [
  { what: `over the ${charter.autoLimitUsd} USDC automatic limit`, run: () => agentTrade(ctx, agent, { asset, buy: true, amountIn: parseUnits("1500", 6), minAmountOut: 0n }) },
  { what: `${outside}, outside the charter`, run: () => agentTrade(ctx, agent, { asset: mc.stocks[outside]!, buy: true, amountIn: parseUnits("100", 6), minAmountOut: 0n }) },
  { what: "the sponsor revoking the settlement's tUSDC allowance", run: () => sponsorApprove(ctx, sponsor, usdc, 0n) },
];
const allowanceBefore = await pc.readContract({ address: usdc, abi: erc20Abi, functionName: "allowance", args: [treasury, mc.settlement] });
summary.refusals = [];
for (const r of refusals) {
  const usdcBefore = await pc.readContract({ address: usdc, abi: erc20Abi, functionName: "balanceOf", args: [treasury] });
  const o = await r.run();
  const usdcAfter = await pc.readContract({ address: usdc, abi: erc20Abi, functionName: "balanceOf", args: [treasury] });
  console.log(`   ${r.what}: ${o.ok ? "ACCEPTED" : `refused with ${o.refusal}`}; treasury USDC moved ${Number(usdcBefore - usdcAfter) / 1e6}  ${tx(o.hash)}`);
  if (o.ok || usdcAfter !== usdcBefore) throw new Error(`refusal did not hold: ${r.what}`);
  (summary.refusals as unknown[]).push({ what: r.what, hash: o.hash, error: o.refusal });
}
const allowanceAfter = await pc.readContract({ address: usdc, abi: erc20Abi, functionName: "allowance", args: [treasury, mc.settlement] });
console.log(`   the settlement's tUSDC allowance: ${allowanceAfter === allowanceBefore ? "unchanged" : "CHANGED"}`);
if (allowanceAfter !== allowanceBefore) throw new Error("the sponsor changed the settlement's allowance");
const nav = await pc.readContract({ address: mc.settlement, abi: charterSettlementAbi, functionName: "navOf", args: [treasury] });
summary.navUsd = Number(nav) / 1e6;
console.log(`Treasury NAV ${Number(nav) / 1e6} USDC. Gate 1 steps all passed.`);
if (process.env.GATE_OUT) await Bun.write(process.env.GATE_OUT, JSON.stringify(summary, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 2));
