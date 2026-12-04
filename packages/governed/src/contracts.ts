// Where the agents lane finds C1's market contracts: the `market` key of the deployments file, which
// C1's DeployMarket.s.sol writes (tUSDC, VouchPriceFeed, CharterSettlement, VouchMarket,
// StockPoolHook, each test stock by symbol, and stockPools.<symbol> with its PoolKey and id).

import { getAddress, type Address, type Hex } from "viem";
import { readDeployments } from "@agentic-markets/ens/deployments";

export type StockPool = { currency0: Address; currency1: Address; fee: number; tickSpacing: number; hooks: Address; poolId: Hex };

export type MarketContracts = {
  settlement?: Address;
  feed?: Address;
  market?: Address;
  stockHook?: Address;
  delistingHook?: Address;
  poolManager?: Address;
  quote?: Address;
  keeper?: Address;
  reporter?: Address;
  stocks: Record<string, Address>;
  pools: Record<string, StockPool>;
};

const SYMBOLS = ["tNVDA", "tANT", "tSPCX", "tCOIN", "tSPY"];

const addr = (v: unknown): Address | undefined => {
  if (typeof v === "string" && /^0x[0-9a-fA-F]{40}$/.test(v)) return getAddress(v);
  if (v && typeof v === "object" && "address" in v) return addr((v as { address: unknown }).address);
  return undefined;
};

export async function marketContracts(path?: string): Promise<MarketContracts> {
  const d = await readDeployments(path);
  const m = (d.market as Record<string, unknown> | undefined) ?? {};
  const stocks: Record<string, Address> = {};
  const pools: Record<string, StockPool> = {};
  const rawPools = (m.stockPools as Record<string, Record<string, unknown>> | undefined) ?? {};
  for (const s of SYMBOLS) {
    const a = addr(m[s]);
    if (a) stocks[s] = a;
    const p = rawPools[s];
    if (p)
      pools[s] = {
        currency0: getAddress(p.currency0 as string),
        currency1: getAddress(p.currency1 as string),
        fee: Number(p.fee),
        tickSpacing: Number(p.tickSpacing),
        hooks: getAddress(p.hooks as string),
        poolId: p.poolId as Hex,
      };
  }
  return {
    settlement: addr(m.CharterSettlement),
    feed: addr(m.VouchPriceFeed),
    market: addr(m.VouchMarket),
    stockHook: addr(m.StockPoolHook),
    delistingHook: addr(m.DelistingHook),
    poolManager: addr(m.PoolManager),
    quote: addr(m.tUSDC),
    keeper: addr(m.keeper),
    reporter: addr(m.reporter),
    stocks,
    pools,
  };
}
