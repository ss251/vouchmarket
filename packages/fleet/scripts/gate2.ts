// Gate 2, on a Sepolia fork (or Sepolia itself), after gate1.ts: the agent is delisted, its share
// pool halts, its trading stops, the guardian liquidates its holdings, and every holder redeems at
// the NAV fixed when redemption opens. Anyone may delist only below the charter's NAV floor; above
// it the attempt is refused and the guardian delists. Then the agent marks its ERC-8004 registration
// active: false with a note saying why, and the sentinel removes the agent's ENS name.
// Writes a summary to GATE_OUT. A run stopped part way can be run again: steps already on chain are
// read back instead of sent.
//
//   RPC_URL=http://127.0.0.1:8611 DEPLOYMENTS_FILE=... GATE_OUT=... bun packages/fleet/scripts/gate2.ts ai-bull [--floor-only]
//
// An agent the fleet loop has already delisted below its floor goes straight to liquidation.
// --floor-only refuses to let the guardian delist: the run stops while the agent is above its floor.
// STEP_PAUSE_SECONDS (default 0) waits between steps so each lands on a watching dashboard on its own.

import { BaseError, ContractFunctionRevertedError, encodeAbiParameters, erc20Abi, getAddress, keccak256, namehash, parseEventLogs, zeroAddress, type Account, type Address, type Hex } from "viem";
import { charterSettlementAbi, delistingHookAbi, erc8004IdentityRegistryAbi, erc8004IdentityRegistryAddress, userRegistryAbi, vouchMarketAbi } from "@agentic-markets/abis";
import { readDeployments } from "@agentic-markets/ens/deployments";
import { readRegistrationFile, registrationFile } from "@agentic-markets/ens/erc8004";
import { isLocal, loadAccount, publicClient, walletClient } from "@agentic-markets/ens/env";
import { marketContracts } from "@agentic-markets/governed/contracts";
import { agentTrade, type TreasuryCtx } from "@agentic-markets/governed/treasury";

const label = process.argv[2] ?? "ai-bull";
const floorOnly = process.argv.includes("--floor-only");
const pc = publicClient();
const local = isLocal();
const mc = await marketContracts();
if (!mc.market || !mc.settlement || !mc.quote || !mc.delistingHook) throw new Error("market contracts missing from the deployments file");
const market = mc.market;
const settlement = mc.settlement;
const usdc = mc.quote;
const deployments = await readDeployments();
const gov = deployments.governed as { treasuries: Record<string, { account: Address }> };
const ensSection = deployments.ens as { names: Record<string, { registry: Address; tokenId: string }>; agents?: Record<string, { agentId: string }> };
const ensName = ensSection.names[`${label}.vouchmarket.eth`];
if (!ensName) throw new Error(`${label}.vouchmarket.eth is not in the deployments file`);
const agentId = ensSection.agents?.[`${label}.vouchmarket.eth`]?.agentId;
const treasury = getAddress(gov.treasuries[label]!.account);
const relayer = await loadAccount("relayer");
const guardian = await loadAccount("sentinel");
const anyone = await loadAccount("rogue");
const agent = await loadAccount(`agent-${label}`);
const holders = await Promise.all(["bidder-1", "bidder-2", "bidder-3"].map((r) => loadAccount(r)));
const ctx: TreasuryCtx = { pc, treasury, settlement, relayer };
const tx = (h: Hex) => (local ? h : `https://sepolia.etherscan.io/tx/${h}`);
const usd = (v: bigint) => Number(v) / 1e6;
const summary: Record<string, unknown> = { label, treasury, chain: local ? "sepolia-fork" : "sepolia" };
const PAUSE_MS = local ? 0 : Number(process.env.STEP_PAUSE_SECONDS ?? 0) * 1000;
const pause = () => (PAUSE_MS > 0 ? Bun.sleep(PAUSE_MS) : Promise.resolve());

if (local) for (const a of [guardian, anyone, relayer, agent, ...holders]) await pc.request({ method: "anvil_setBalance" as never, params: [a.address, "0x16345785D8A0000"] as never });

/** Simulates, sends and waits. A public RPC can answer from a node a block behind the last receipt, so a failed simulation is tried again twice, a block apart. */
async function send(account: Account, address: Address, abi: readonly unknown[], functionName: string, args: readonly unknown[]) {
  const wc = walletClient(account);
  const simulate = () => pc.simulateContract({ account, address, abi: abi as never, functionName: functionName as never, args: args as never });
  let sim;
  for (let attempt = 1; ; attempt++) {
    try {
      sim = await simulate();
      break;
    } catch (e) {
      if (attempt >= 3 || local) throw e;
      await Bun.sleep(12_000);
    }
  }
  const { request } = sim;
  const hash = await wc.writeContract(request as never);
  const r = await pc.waitForTransactionReceipt({ hash });
  if (r.status !== "success") throw new Error(`${functionName} reverted  ${hash}`);
  return hash;
}
async function refusal(account: Account, address: Address, abi: readonly unknown[], functionName: string, args: readonly unknown[]) {
  try {
    await pc.simulateContract({ account, address, abi: abi as never, functionName: functionName as never, args: args as never });
    return null;
  } catch (e) {
    const rev = e instanceof BaseError ? e.walk((x) => x instanceof ContractFunctionRevertedError) : null;
    return rev instanceof ContractFunctionRevertedError ? (rev.data?.errorName ?? rev.signature ?? "reverted") : (e as Error).message.split("\n")[0]!;
  }
}

const share = await pc.readContract({ address: market, abi: vouchMarketAbi, functionName: "shareOfNode", args: [namehash(`${label}.vouchmarket.eth`)] });
const listing = await pc.readContract({ address: market, abi: vouchMarketAbi, functionName: "listingOf", args: [share] });
const nav = await pc.readContract({ address: market, abi: vouchMarketAbi, functionName: "navPerShare", args: [share] });
console.log(`${label}: share ${share}, NAV per share ${usd(nav)} USDC, delisted ${listing.delisted}`);

// ---- 1. Delisting
console.log("1. Delisting");
const early = listing.delisted ? null : await refusal(anyone, market, vouchMarketAbi, "delist", [share]);
let reason: "nav_floor" | "guardian";
let delistTx: Hex;
let delistNav = nav;
if (listing.delisted) {
  const node = namehash(`${label}.vouchmarket.eth`);
  const [ev] = await pc.getContractEvents({ address: market, abi: vouchMarketAbi, eventName: "Delisted", args: { node }, fromBlock: (await pc.getBlockNumber()) - 50_000n });
  if (!ev) throw new Error("delisted, but no Delisted event in the last 50,000 blocks");
  delistTx = ev.transactionHash;
  delistNav = ev.args.navPerShare!;
  reason = ev.args.reason === 1 ? "nav_floor" : "guardian";
} else if (early && floorOnly) {
  throw new Error(`${label} is above its floor (${early}); --floor-only leaves it listed`);
} else if (early) {
  console.log(`   anyone's delist refused: ${early}`);
  delistTx = await send(guardian, market, vouchMarketAbi, "delist", [share]);
  reason = "guardian";
} else {
  delistTx = await send(anyone, market, vouchMarketAbi, "delist", [share]);
  reason = "nav_floor";
}
console.log(`   delisted by ${reason === "guardian" ? "the guardian" : "anyone, below the NAV floor"} at ${usd(delistNav)} USDC/share  ${tx(delistTx)}`);
const after = await pc.readContract({ address: market, abi: vouchMarketAbi, functionName: "listingOf", args: [share] });
const k = after.sharePool;
const poolId = keccak256(
  encodeAbiParameters(
    [{ type: "address" }, { type: "address" }, { type: "uint24" }, { type: "int24" }, { type: "address" }],
    [k.currency0, k.currency1, k.fee, k.tickSpacing, k.hooks],
  ),
);
const poolHalted = await pc.readContract({ address: mc.delistingHook, abi: delistingHookAbi, functionName: "halted", args: [poolId] });
const treasuryHalted = await pc.readContract({ address: settlement, abi: charterSettlementAbi, functionName: "halted", args: [treasury] });
console.log(`   share pool ${poolId} halted: ${poolHalted}; treasury trading halted: ${treasuryHalted}`);
if (!poolHalted || !treasuryHalted) throw new Error("delisting did not halt the pool and the treasury");
summary.delisting = { share, reason, navPerShareUsd: usd(delistNav), tx: delistTx, anyoneRefused: early, poolId };
await pause();

// ---- 2. Trading and redemption stay shut until liquidation
console.log("2. Trading stops");
const reopened = after.redemptionOpen;
const held = Object.entries(mc.stocks);
const holdings: [string, Address, bigint][] = [];
for (const [symbol, asset] of held) {
  const b = await pc.readContract({ address: asset, abi: erc20Abi, functionName: "balanceOf", args: [treasury] });
  if (b > 0n) holdings.push([symbol, asset, b]);
}
const firstAsset = holdings[0]?.[1] ?? Object.values(mc.stocks)[0]!;
if (reopened) console.log("   redemption is already open: an earlier run got past this step");
else {
  const t = await agentTrade(ctx, agent, { asset: firstAsset, buy: true, amountIn: 10_000_000n, minAmountOut: 0n });
  console.log(`   the agent's trade: ${t.ok ? "ACCEPTED" : `refused with ${t.refusal}`}  ${tx(t.hash)}`);
  if (t.ok) throw new Error("a delisted treasury traded");
  const shut = await refusal(anyone, market, vouchMarketAbi, "openRedemption", [share]);
  console.log(holdings.length ? `   redemption before liquidation: ${shut ? `refused with ${shut}` : "OPEN"}` : "   the holdings are already sold, so redemption may open");
  if (holdings.length && !shut) throw new Error("redemption opened before liquidation");
  summary.halted = { tradeTx: t.hash, tradeRefusal: t.refusal, redemptionRefusal: shut };
  await pause();
}

// ---- 3. Liquidation and redemption
console.log("3. The guardian liquidates; holders redeem");
const liquidations: { symbol: string; amount: string; tx: Hex }[] = [];
for (const [symbol, asset, amount] of holdings) {
  const h = await send(guardian, settlement, charterSettlementAbi, "liquidate", [treasury, asset, 0n]);
  liquidations.push({ symbol, amount: amount.toString(), tx: h });
  console.log(`   sold ${(Number(amount) / 1e18).toFixed(4)} ${symbol}  ${tx(h)}`);
}
if (liquidations.length) await pause();
let openTx: Hex;
let pot: bigint;
let outstanding: bigint;
if (reopened) {
  const [ev] = await pc.getContractEvents({ address: market, abi: vouchMarketAbi, eventName: "RedemptionOpened", args: { node: after.node }, fromBlock: (await pc.getBlockNumber()) - 50_000n });
  if (!ev) throw new Error("redemption is open, but no RedemptionOpened event in the last 50,000 blocks");
  openTx = ev.transactionHash;
  pot = ev.args.pot!;
  outstanding = ev.args.outstandingShares!;
} else {
  openTx = await send(anyone, market, vouchMarketAbi, "openRedemption", [share]);
  const { logs } = await pc.getTransactionReceipt({ hash: openTx });
  ({ pot, outstandingShares: outstanding } = parseEventLogs({ abi: vouchMarketAbi, eventName: "RedemptionOpened", logs })[0]!.args);
}
const opened = await pc.readContract({ address: market, abi: vouchMarketAbi, functionName: "listingOf", args: [share] });
if (!reopened) await pause();
console.log(`   redemption open: pot ${usd(pot)} USDC (treasury and pool position) over ${(Number(outstanding) / 1e18).toFixed(2)} shares = ${usd(opened.payoutPerShare)} USDC/share  ${tx(openTx)}`);
const redemptions: { holder: Address; shares: string; payoutUsd: number; tx: Hex }[] = [];
for (const h of holders) {
  const bal = await pc.readContract({ address: share, abi: erc20Abi, functionName: "balanceOf", args: [h.address] });
  if (bal === 0n) continue;
  await send(h, share, erc20Abi, "approve", [market, bal]);
  const rh = await send(h, market, vouchMarketAbi, "redeem", [share, bal]);
  const { blockNumber: at } = await pc.getTransactionReceipt({ hash: rh });
  const pro = await pc.readContract({ address: market, abi: vouchMarketAbi, functionName: "listingOf", args: [share], blockNumber: at - 1n });
  const usdcAt = (blockNumber: bigint) => pc.readContract({ address: usdc, abi: erc20Abi, functionName: "balanceOf", args: [h.address], blockNumber });
  const paid = (await usdcAt(at)) - (await usdcAt(at - 1n));
  const left = await pc.readContract({ address: share, abi: erc20Abi, functionName: "balanceOf", args: [h.address], blockNumber: at });
  console.log(`   ${h.address} redeemed ${(Number(bal) / 1e18).toFixed(2)} shares for ${usd(paid)} USDC; shares left ${left}  ${tx(rh)}`);
  if (left !== 0n || paid !== (bal * pro.potLeft) / pro.sharesLeft || paid < (bal * opened.payoutPerShare) / 10n ** 18n) throw new Error("redemption did not pay its pro-rata part of the pot fixed at opening");
  redemptions.push({ holder: h.address, shares: bal.toString(), payoutUsd: usd(paid), tx: rh });
}
summary.redemption = { liquidations, potUsd: usd(pot), outstanding: outstanding.toString(), payoutPerShareUsd: usd(opened.payoutPerShare), openTx, redemptions };
await pause();

// ---- 4. The agent marks its ERC-8004 registration inactive; the sentinel removes the name
console.log("4. The agent's registry entry goes inactive and the sentinel removes its name");
if (agentId) {
  const current = await pc.readContract({ address: erc8004IdentityRegistryAddress, abi: erc8004IdentityRegistryAbi, functionName: "tokenURI", args: [BigInt(agentId)] });
  const file = readRegistrationFile(current);
  if (!file) throw new Error(`ERC-8004 agent ${agentId}'s file is not a data URI this script wrote`);
  if (file.delisting) console.log(`   ERC-8004 agent ${agentId} already reads active: false`);
  else {
    const charter = await pc.readContract({ address: settlement, abi: charterSettlementAbi, functionName: "charterOf", args: [treasury] });
    const delistBlock = await pc.getTransactionReceipt({ hash: delistTx });
    const { timestamp } = await pc.getBlock({ blockNumber: delistBlock.blockNumber });
    const delisting = {
      date: new Date(Number(timestamp) * 1000).toISOString().slice(0, 10),
      reason,
      navPerShareUsd: usd(delistNav),
      ...(reason === "nav_floor" ? { floorUsd: usd(charter.navFloorPerShare) } : {}),
      payoutPerShareUsd: usd(opened.payoutPerShare),
      tx: delistTx,
    };
    const uri = registrationFile({ chainId: await pc.getChainId(), agentId, name: file.name, description: file.description, web: file.services.find((s) => s.name === "web")?.endpoint, mcp: file.services.find((s) => s.name === "MCP")?.endpoint, delisting });
    const h = await send(agent, erc8004IdentityRegistryAddress, erc8004IdentityRegistryAbi, "setAgentURI", [BigInt(agentId), uri]);
    const { blockNumber } = await pc.getTransactionReceipt({ hash: h });
    const back = readRegistrationFile(await pc.readContract({ address: erc8004IdentityRegistryAddress, abi: erc8004IdentityRegistryAbi, functionName: "tokenURI", args: [BigInt(agentId)], blockNumber }));
    console.log(`   ERC-8004 agent ${agentId}: active ${back?.active}; "${back?.description.split(". Its name")[0]}"  ${tx(h)}`);
    if (back?.active !== false) throw new Error("the registration file still reads active");
    summary.registry = { agentId, tx: h, active: false, delisting };
    await pause();
  }
} else console.log(`   ${label} has no ERC-8004 registration in the deployments file`);
const ownerNow = await pc.readContract({ address: ensName.registry, abi: userRegistryAbi, functionName: "findOwner", args: [label] });
const unregisterTx = ownerNow === zeroAddress ? null : await send(guardian, ensName.registry, userRegistryAbi, "unregister", [BigInt(ensName.tokenId)]);
const readAt = unregisterTx ? (await pc.getTransactionReceipt({ hash: unregisterTx })).blockNumber : undefined;
const [owner, resolver] = await Promise.all([
  pc.readContract({ address: ensName.registry, abi: userRegistryAbi, functionName: "findOwner", args: [label], blockNumber: readAt }),
  pc.readContract({ address: ensName.registry, abi: userRegistryAbi, functionName: "getResolver", args: [label], blockNumber: readAt }),
]);
console.log(`   ${label}.vouchmarket.eth unregistered: owner ${owner}, resolver ${resolver}  ${unregisterTx ? tx(unregisterTx) : "(an earlier run)"}`);
if (owner !== zeroAddress || resolver !== zeroAddress) throw new Error("the name still resolves after unregister");
summary.nameRemoved = { name: `${label}.vouchmarket.eth`, tx: unregisterTx };
console.log(`NAV per share at delisting ${usd(delistNav)}; paid ${usd(opened.payoutPerShare)} per share. Gate 2 steps all passed.`);
if (process.env.GATE_OUT) await Bun.write(process.env.GATE_OUT, JSON.stringify(summary, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 2));
