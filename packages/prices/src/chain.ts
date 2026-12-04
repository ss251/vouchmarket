import { createPublicClient, defineChain, fallback, http, type PublicClient, type Transport } from "viem";
import { poolsConfig } from "./config.ts";

export const robinhoodChain = defineChain({
  id: poolsConfig.chainId,
  name: "Robinhood Chain",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: [poolsConfig.rpcs[0] as string] } },
});

export function client(transport?: Transport): PublicClient {
  return createPublicClient({
    chain: robinhoodChain,
    transport: transport ?? fallback(poolsConfig.rpcs.map((url) => http(url, { timeout: 8_000, retryCount: 1 })), { rank: false }),
  });
}
