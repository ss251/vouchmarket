// Reads every pool in config/pools.json straight from Robinhood Chain and prints what the chain says:
// token order, symbols, decimals, fee, liquidity, slot0, oracle cardinality and the token's uiMultiplier.
// Read only. Run it again whenever the pool list changes.
//
//   bun packages/prices/scripts/verify-pools.ts

import { poolsConfig } from "../src/config.ts";
import { client } from "../src/chain.ts";
import { erc20Abi, v3PoolAbi, stateViewAbi, scaledUiAbi } from "../src/abis.ts";

const pc = client();
const out: Record<string, unknown> = {};
for (const p of poolsConfig.pools) {
  const stock = p.stock.address;
  const quote = poolsConfig.quote.address;
  const [symbol, decimals] = await Promise.all([
    pc.readContract({ address: stock, abi: erc20Abi, functionName: "symbol" }),
    pc.readContract({ address: stock, abi: erc20Abi, functionName: "decimals" }),
  ]);
  const [qsymbol, qdecimals] = await Promise.all([
    pc.readContract({ address: quote, abi: erc20Abi, functionName: "symbol" }),
    pc.readContract({ address: quote, abi: erc20Abi, functionName: "decimals" }),
  ]);
  const uiMultiplier = await pc.readContract({ address: stock, abi: scaledUiAbi, functionName: "uiMultiplier" }).then((v) => v.toString(), () => null);
  const row: Record<string, unknown> = { testSymbol: p.testSymbol, version: p.version, stock: { symbol, decimals, uiMultiplier }, quote: { symbol: qsymbol, decimals: qdecimals } };
  if (p.version === "v3") {
    const pool = p.pool as `0x${string}`;
    const [token0, token1, fee, liquidity, slot0] = await Promise.all([
      pc.readContract({ address: pool, abi: v3PoolAbi, functionName: "token0" }),
      pc.readContract({ address: pool, abi: v3PoolAbi, functionName: "token1" }),
      pc.readContract({ address: pool, abi: v3PoolAbi, functionName: "fee" }),
      pc.readContract({ address: pool, abi: v3PoolAbi, functionName: "liquidity" }),
      pc.readContract({ address: pool, abi: v3PoolAbi, functionName: "slot0" }),
    ]);
    row.token0 = token0;
    row.token1 = token1;
    row.fee = fee;
    row.liquidity = liquidity.toString();
    row.tick = slot0[1];
    row.observationCardinality = slot0[3];
    row.stockIsToken0 = token0.toLowerCase() === stock.toLowerCase();
    row.matchesConfig = [token0, token1].map((a) => a.toLowerCase()).sort().join() === [stock, quote].map((a) => a.toLowerCase()).sort().join();
  } else {
    const [slot0, liquidity] = await Promise.all([
      pc.readContract({ address: poolsConfig.v4.stateView, abi: stateViewAbi, functionName: "getSlot0", args: [p.pool as `0x${string}`] }),
      pc.readContract({ address: poolsConfig.v4.stateView, abi: stateViewAbi, functionName: "getLiquidity", args: [p.pool as `0x${string}`] }),
    ]);
    row.tick = slot0[1];
    row.lpFee = slot0[3];
    row.liquidity = liquidity.toString();
  }
  out[p.testSymbol] = row;
}
console.log(JSON.stringify(out, null, 2));
