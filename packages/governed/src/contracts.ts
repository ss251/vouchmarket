// Where the agents lane finds C1's market contracts: the `contracts` key of the deployments file,
// which C1's deploy script writes. Names follow C1's deploy script; missing ones are undefined.

import { getAddress, type Address } from "viem";
import { readDeployments } from "@agentic-markets/ens/deployments";

export type MarketContracts = {
  settlement?: Address;
  feed?: Address;
  market?: Address;
  quote?: Address;
  stocks: Record<string, Address>;
};

const addr = (v: unknown): Address | undefined => {
  if (typeof v === "string" && /^0x[0-9a-fA-F]{40}$/.test(v)) return getAddress(v);
  if (v && typeof v === "object" && "address" in v) return addr((v as { address: unknown }).address);
  return undefined;
};

export async function marketContracts(): Promise<MarketContracts> {
  const c = ((await readDeployments()).contracts as Record<string, unknown> | undefined) ?? {};
  const stocks: Record<string, Address> = {};
  for (const [symbol, v] of Object.entries((c.stocks as Record<string, unknown> | undefined) ?? {})) {
    const a = addr(v);
    if (a) stocks[symbol] = a;
  }
  return {
    settlement: addr(c.CharterSettlement),
    feed: addr(c.VouchPriceFeed),
    market: addr(c.VouchMarket),
    quote: addr(c.quote) ?? addr(c.QuoteToken) ?? addr(c.USDC),
    stocks,
  };
}
