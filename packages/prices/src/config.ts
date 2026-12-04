import pools from "../config/pools.json" with { type: "json" };
import settings from "../config/settings.json" with { type: "json" };
import type { Address, Hex } from "viem";

export type PoolConfig = {
  testSymbol: string;
  name: string;
  stockSymbol: string;
  version: "v3" | "v4";
  pool: Hex;
  feeBps: number;
  stock: { address: Address; decimals: number };
  hyperliquid: { coin: string; scale: string; note?: string } | null;
};

export type PoolsConfig = {
  chainId: number;
  chain: string;
  rpcs: string[];
  v4: { poolManager: Address; stateView: Address };
  quote: { symbol: string; address: Address; decimals: number; usdPerToken: string };
  pools: PoolConfig[];
};

export type Settings = {
  marginBps: number;
  maxAgeSeconds: { robinhood: number; hyperliquid: number };
  twapWindowSeconds: number;
  bandBps: { open: number; closed: number };
  market: {
    timeZone: string;
    open: string;
    close: string;
    earlyClose: string;
    holidays: string[];
    earlyCloseDays: string[];
  };
  hyperliquidUrl: string;
};

export const poolsConfig = pools as PoolsConfig;
export const defaultSettings = settings as Settings;
