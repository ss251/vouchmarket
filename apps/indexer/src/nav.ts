import { STATE_VIEW, stateViewAbi, vouchMarketAbi, vouchPriceFeedAbi } from "@agentic-markets/api/abi";
import { parseAbiItem, type Hex } from "viem";

/** Uniswap v4's Swap: a trade in a listing's share pool moves its share price, so the indexer samples that block. */
export const swapEvent = parseAbiItem("event Swap(bytes32 indexed id, address indexed sender, int128 amount0, int128 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick, uint24 fee)");

/** Multicall3, at the same address on Sepolia as on every chain. */
export const MULTICALL3 = "0xcA11bde05977b3631167028862bE2a173976CA11" as const;

/** One NAV sample's reads; null where the read reverts (a delisted share's NAV, a pool without a price). */
export interface NavReading {
  navPerShare: bigint | null;
  sqrtPriceX96: bigint | null;
  spyPrice: bigint | null;
}

type Call = { address: Hex; abi: readonly unknown[]; functionName: string; args: readonly unknown[] };
type Reader = { multicall(args: { contracts: Call[]; allowFailure: true; blockNumber: bigint; multicallAddress: Hex }): Promise<Array<{ status: "success"; result: unknown } | { status: "failure"; error: unknown }>> };

/**
 * What the API's history points are made of, for every listing at once, read at `blockNumber` exactly as the
 * API reads them at its head: the market's NAV per share for each share, each share pool's slot0 price through
 * the StateView, and tSPY's feed price. One eth_call through Multicall3; a sub-call that reverts is null.
 */
export async function readNav(client: Reader, contracts: { market: Hex; feed: Hex; spy: Hex | null }, listings: ReadonlyArray<{ share: Hex; poolId: Hex }>, blockNumber: bigint): Promise<NavReading[]> {
  if (listings.length === 0) return [];
  const calls: Call[] = listings.flatMap((l) => [
    { address: contracts.market, abi: vouchMarketAbi, functionName: "navPerShare", args: [l.share] },
    { address: STATE_VIEW, abi: stateViewAbi, functionName: "getSlot0", args: [l.poolId] },
  ]);
  if (contracts.spy) calls.push({ address: contracts.feed, abi: vouchPriceFeedAbi, functionName: "priceOf", args: [contracts.spy] });
  const results = await client.multicall({ contracts: calls, allowFailure: true, blockNumber, multicallAddress: MULTICALL3 });
  const value = <T>(i: number) => (results[i]?.status === "success" ? (results[i] as { result: T }).result : null);
  const spy = contracts.spy ? value<{ price: bigint }>(calls.length - 1) : null;
  return listings.map((_, i) => {
    const slot0 = value<readonly [bigint, number, number, number]>(2 * i + 1);
    return { navPerShare: value<bigint>(2 * i), sqrtPriceX96: slot0 ? slot0[0] : null, spyPrice: spy ? spy.price : null };
  });
}
