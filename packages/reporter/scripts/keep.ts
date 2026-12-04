// The pool keeper: holds each Sepolia test-stock pool at the reporter's on-chain price by swapping
// from its own inventory through StockPoolHook.keeperSwap, with the target as the price limit.
//
//   bun packages/reporter/scripts/keep.ts --once
//   bun packages/reporter/scripts/keep.ts --every 30
//
// Addresses come from the `market` key of the deployments file (DEPLOYMENTS_FILE for a fork).

import { erc20Abi, maxUint256, parseAbi, type Address } from "viem";
import { stockPoolHookAbi, vouchPriceFeedAbi } from "@agentic-markets/abis";
import { hideRpcUrls, loadAccount, publicClient, walletClient } from "@agentic-markets/ens/env";
import { marketContracts } from "@agentic-markets/governed/contracts";
import { deviationBps, planKeeperSwap, targetSqrtPriceX96 } from "../src/keeper.ts";

/** Uniswap v4 StateView on Sepolia (developers.uniswap.org deployments). */
const STATE_VIEW: Address = (process.env.V4_STATE_VIEW as Address) ?? "0xE1Dd9c3fA50EDB962E442f60DfBc432e24537E4C";
const stateViewAbi = parseAbi(["function getSlot0(bytes32 poolId) view returns (uint160 sqrtPriceX96, int24 tick, uint24 protocolFee, uint24 lpFee)"]);
const TOLERANCE_BPS = Number(process.env.KEEPER_TOLERANCE_BPS ?? 10);

const args = process.argv.slice(2);
const every = Number(args[args.indexOf("--every") + 1]) || 0;
const once = args.includes("--once") || !every;

const pc = publicClient();
const keeper = await loadAccount("keeper");
const wc = walletClient(keeper);
const mc = await marketContracts();
if (!mc.stockHook || !mc.feed) throw new Error("No StockPoolHook or VouchPriceFeed in the deployments file's market key.");
const hook = mc.stockHook;
const feed = mc.feed;

async function ensureAllowance(token: Address) {
  const a = await pc.readContract({ address: token, abi: erc20Abi, functionName: "allowance", args: [keeper.address, hook] });
  if (a > 2n ** 200n) return;
  const hash = await wc.writeContract({ account: keeper, chain: wc.chain, address: token, abi: erc20Abi, functionName: "approve", args: [hook, maxUint256] });
  await pc.waitForTransactionReceipt({ hash });
  console.log(`  approved the hook for ${token}`);
}

async function round() {
  for (const [symbol, pool] of Object.entries(mc.pools)) {
    const stock = mc.stocks[symbol]!;
    const p = await pc.readContract({ address: feed, abi: vouchPriceFeedAbi, functionName: "priceOf", args: [stock] });
    if (p.price === 0n || p.stale) {
      console.log(`  ${symbol}: no fresh price; left alone`);
      continue;
    }
    const [current] = await pc.readContract({ address: STATE_VIEW, abi: stateViewAbi, functionName: "getSlot0", args: [pool.poolId] });
    const target = targetSqrtPriceX96({ stock, currency0: pool.currency0, priceQuote: p.price, stockDecimals: 18 });
    const [inv0, inv1] = await Promise.all(
      [pool.currency0, pool.currency1].map((t) => pc.readContract({ address: t, abi: erc20Abi, functionName: "balanceOf", args: [keeper.address] })),
    );
    const swap = planKeeperSwap({ current, target, toleranceBps: TOLERANCE_BPS, inventory0: inv0!, inventory1: inv1! });
    const dev = deviationBps(current, target).toFixed(1);
    if (!swap) {
      console.log(`  ${symbol}: ${dev} bps from ${Number(p.price) / 1e6}; within tolerance`);
      continue;
    }
    await ensureAllowance(swap.zeroForOne ? pool.currency0 : pool.currency1);
    const key = { currency0: pool.currency0, currency1: pool.currency1, fee: pool.fee, tickSpacing: pool.tickSpacing, hooks: pool.hooks };
    const hash = await wc.writeContract({ account: keeper, chain: wc.chain, address: hook, abi: stockPoolHookAbi, functionName: "keeperSwap", args: [key, swap] });
    const r = await pc.waitForTransactionReceipt({ hash });
    const [after] = await pc.readContract({ address: STATE_VIEW, abi: stateViewAbi, functionName: "getSlot0", args: [pool.poolId] });
    console.log(`  ${symbol}: ${dev} bps -> ${deviationBps(after, target).toFixed(1)} bps from ${Number(p.price) / 1e6} ${r.status} ${hash}`);
  }
}

for (;;) {
  try {
    console.log(new Date().toISOString());
    await round();
  } catch (e) {
    console.error(`round failed: ${hideRpcUrls((e as Error).message)}`);
    if (once) process.exit(1);
  }
  if (once) break;
  await Bun.sleep(every * 1000);
}
