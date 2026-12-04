// An agent's IPO through VouchMarket and Uniswap's Liquidity Launchpad: the sponsor lists the agent
// (its shares go into a Continuous Clearing Auction whose raise is paid to the agent's treasury),
// bidders bid through Permit2, and after the auction anyone migrates it, which seeds the share pool.

import {
  erc20Abi,
  maxUint256,
  parseAbi,
  parseEventLogs,
  type Account,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import { continuousClearingAuctionAbi, lbpStrategyAbi, vouchMarketAbi } from "@agentic-markets/abis";
import { walletClient } from "@agentic-markets/ens/env";
import { nodeOf } from "@agentic-markets/ens/names";

export const PERMIT2: Address = "0x000000000022D473030F116dDEE9F6B43aC78BA3";
export const LBP_STRATEGY: Address = "0x95434E898Af471945Cab33D5064d2aC1A6Ba2000";
const Q96 = 2n ** 96n;
export const POSITION_MANAGER: Address = "0x429ba70129df741B2Ca2a85BC3A2a3328e5c09b4";
const permit2AllowanceAbi = parseAbi(["function approve(address token, address spender, uint160 amount, uint48 expiration)"]);

/** $1 per 18-decimal share in 6-decimal USDC, as a Q96 price snapped to a 1 % grid (C1's convention). */
export function floorPriceQ96(usd = 1): { floor: bigint; tick: bigint } {
  const tick = Q96 / 10n ** 12n / 100n;
  return { floor: tick * BigInt(Math.round(usd * 100)), tick };
}

/** Q96 auction price to USDC per whole share. */
export const q96ToUsd = (p: bigint) => Number((p * 10n ** 18n) / Q96) / 1e6;

export type IpoPlan = {
  label: string;
  parent: string;
  treasury: Address;
  supply: bigint;
  reservedForLP: bigint;
  blocks: number;
  floorUsd: number;
  lpRateMps: number;
};

/** Sends and waits. writeContract throws before broadcasting when its gas estimate fails, which a node a
 *  block behind the last receipt can cause, so a throw is tried again twice, a block apart. */
async function send(pc: PublicClient, account: Account, req: { address: Address; abi: readonly unknown[]; functionName: string; args: readonly unknown[] }) {
  const wc = walletClient(account);
  let hash: Hex | undefined;
  for (let attempt = 1; !hash; attempt++) {
    try {
      hash = await wc.writeContract({ ...req, account, chain: wc.chain } as never);
    } catch (e) {
      if (attempt >= 3) throw e;
      await new Promise((r) => setTimeout(r, 12_000));
    }
  }
  const r = await pc.waitForTransactionReceipt({ hash });
  if (r.status !== "success") throw new Error(`${req.functionName} reverted: ${hash}`);
  return r;
}

export async function listAgent(pc: PublicClient, sponsor: Account, market: Address, p: IpoPlan) {
  const name = `${p.label}.${p.parent}`;
  const start = (await pc.getBlockNumber()) + 2n;
  const end = start + BigInt(p.blocks);
  const { floor, tick } = floorPriceQ96(p.floorUsd);
  // 3.5 % of supply per block over the first blocks-1 blocks, the rest in the last block (C1's shape).
  const per = 350_000n;
  const first = BigInt(p.blocks - 1);
  const last = 10_000_000n - per * first;
  const steps = (`0x${((per << 40n) | first).toString(16).padStart(16, "0")}${((last << 40n) | 1n).toString(16).padStart(16, "0")}`) as Hex;
  const params = {
    node: nodeOf(name),
    ensName: name,
    name: `${p.label} shares`,
    symbol: p.label.toUpperCase(),
    treasury: p.treasury,
    totalSupply: p.supply,
    reservedForLP: p.reservedForLP,
    startBlock: start,
    endBlock: end,
    migrationBlock: end + 1n,
    floorPrice: floor,
    auctionTickSpacing: tick,
    requiredCurrencyRaised: 0n,
    auctionSteps: steps,
    lpRateMps: p.lpRateMps,
    poolFee: 3000,
    poolTickSpacing: 60,
    salt: nodeOf(name),
  };
  const r = await send(pc, sponsor, { address: market, abi: vouchMarketAbi, functionName: "list", args: [params] });
  const [ev] = parseEventLogs({ abi: vouchMarketAbi, eventName: "AgentListed", logs: r.logs });
  if (!ev) throw new Error("no AgentListed event");
  const a = ev.args as { share: Address; auction: Address; poolId: Hex };
  return { share: a.share, auction: a.auction, poolId: a.poolId, startBlock: start, endBlock: end, floor, tick, listTx: r.transactionHash };
}

/** A public RPC can simulate on a node a block behind the last receipt (the auction not yet open, an
 *  allowance not yet seen), so the bid's simulation is tried again twice, a block apart. */
export async function bid(pc: PublicClient, bidder: Account, usdc: Address, auction: Address, maxPriceQ96: bigint, amount: bigint) {
  const allowance = await pc.readContract({ address: usdc, abi: erc20Abi, functionName: "allowance", args: [bidder.address, PERMIT2] });
  if (allowance < amount) await send(pc, bidder, { address: usdc, abi: erc20Abi, functionName: "approve", args: [PERMIT2, maxUint256] });
  await send(pc, bidder, { address: PERMIT2, abi: permit2AllowanceAbi, functionName: "approve", args: [usdc, auction, 2n ** 160n - 1n, 2 ** 48 - 1] });
  const simulate = () =>
    pc.simulateContract({ account: bidder, address: auction, abi: continuousClearingAuctionAbi, functionName: "submitBid", args: [maxPriceQ96, amount, bidder.address, "0x"] });
  let bidId: bigint | undefined;
  for (let attempt = 1; bidId === undefined; attempt++) {
    try {
      bidId = (await simulate()).result as bigint;
    } catch (e) {
      if (attempt >= 3) throw e;
      await new Promise((r) => setTimeout(r, 12_000));
    }
  }
  const r = await send(pc, bidder, { address: auction, abi: continuousClearingAuctionAbi, functionName: "submitBid", args: [maxPriceQ96, amount, bidder.address, "0x"] });
  return { hash: r.transactionHash, bidId };
}

/** Migrates the auction into the share pool through VouchMarket.migrate, which refuses to run
 *  without the gas a migration needs (LBPStrategy would otherwise catch an out-of-gas and pay the
 *  raise to the treasury with no pool). The DelistingHook records the pool positions the strategy
 *  mints to VouchMarket in that call, so they count towards NAV and pay out at redemption; this
 *  reads them back and fails loudly if none was recorded. */
export async function migrate(pc: PublicClient, caller: Account, _auction: Address, market: Address, share: Address) {
  const r = await send(pc, caller, { address: market, abi: vouchMarketAbi, functionName: "migrate", args: [share] });
  const positions = [...(await pc.readContract({ address: market, abi: vouchMarketAbi, functionName: "positionsOf", args: [share], blockNumber: r.blockNumber }))];
  if (positions.length === 0) throw new Error(`migrate ${r.transactionHash} recorded no share pool position`);
  return { transactionHash: r.transactionHash, positions };
}

type CheckpointLink = { clearingPrice: bigint; next: bigint };

/**
 * The lastFullyFilledCheckpointBlock hint for exitPartiallyFilledBid: walking the auction's checkpoints
 * from the bid's start block, the last one whose clearing price is strictly below the bid's max price.
 * Returns null when the bid was never fully filled at any checkpoint.
 */
export async function lastFullyFilledCheckpoint(read: (block: bigint) => Promise<CheckpointLink>, startBlock: bigint, maxPrice: bigint): Promise<bigint | null> {
  let block = startBlock;
  let cp = await read(block);
  if (cp.clearingPrice >= maxPrice) return null;
  for (;;) {
    const next = await read(cp.next);
    if (next.clearingPrice >= maxPrice || cp.next === block) return block;
    block = cp.next;
    cp = next;
  }
}

export type BidExit = { bidId: bigint; owner: Address; how: "exitBid" | "exitPartiallyFilledBid" | "already exited"; exitTx: Hex | null; claimTx: Hex | null; tokensFilled: bigint };

/**
 * Exits a bid after its auction and claims its shares for the bid's owner (anyone may send both). A bid
 * above the final clearing price exits whole; a bid at exactly the clearing price was filled only in part
 * and exits through exitPartiallyFilledBid with the checkpoint hint above. A bid already exited is only
 * claimed. A bid below the clearing price was outbid and is left alone.
 */
export async function settleBid(pc: PublicClient, caller: Account, auction: Address, bidId: bigint): Promise<BidExit | null> {
  const at = (functionName: string, args: readonly unknown[] = []) => pc.readContract({ address: auction, abi: continuousClearingAuctionAbi, functionName: functionName as never, args: args as never });
  const bid = (await at("bids", [bidId])) as { startBlock: bigint; exitedBlock: bigint; maxPrice: bigint; owner: Address; tokensFilled: bigint };
  const clearing = (await at("clearingPrice")) as bigint;
  let how: BidExit["how"] = "already exited";
  let exitTx: Hex | null = null;
  if (bid.exitedBlock === 0n) {
    if (bid.maxPrice < clearing) return null;
    if (bid.maxPrice > clearing) {
      how = "exitBid";
      exitTx = (await send(pc, caller, { address: auction, abi: continuousClearingAuctionAbi, functionName: "exitBid", args: [bidId] })).transactionHash;
    } else {
      const read = async (block: bigint) => (await at("checkpoints", [block])) as CheckpointLink;
      const hint = await lastFullyFilledCheckpoint(read, bid.startBlock, bid.maxPrice);
      if (hint === null) throw new Error(`bid ${bidId} at the clearing price has no fully filled checkpoint from block ${bid.startBlock}`);
      how = "exitPartiallyFilledBid";
      exitTx = (await send(pc, caller, { address: auction, abi: continuousClearingAuctionAbi, functionName: "exitPartiallyFilledBid", args: [bidId, hint, 0n] })).transactionHash;
    }
  }
  const exited = exitTx ? ((await pc.readContract({ address: auction, abi: continuousClearingAuctionAbi, functionName: "bids", args: [bidId], blockNumber: (await pc.getTransactionReceipt({ hash: exitTx })).blockNumber })) as { tokensFilled: bigint }) : bid;
  const claimTx = exited.tokensFilled > 0n ? (await send(pc, caller, { address: auction, abi: continuousClearingAuctionAbi, functionName: "claimTokens", args: [bidId] })).transactionHash : null;
  return { bidId, owner: bid.owner, how, exitTx, claimTx, tokensFilled: exited.tokensFilled };
}
