import { ContractFunctionRevertedError, getAddress, type PublicClient } from "viem";
import { stateViewAbi, v3PoolAbi } from "./abis.ts";
import type { PoolConfig, PoolsConfig, Settings } from "./config.ts";
import { meanTick, sqrtPriceX96ToPrice, stockIsToken0, stockUsd, tickToPrice, usd6 } from "./math.ts";

export type RobinhoodReading = {
  priceUsd: string;
  kind: "twap-5m" | "spot";
  pool: string;
  version: "v3" | "v4";
  time: string;
  flags: string[];
  inputs: {
    block: string;
    blockTime: string;
    stockIsToken0: boolean;
    tick: number;
    sqrtPriceX96: string;
    windowSeconds?: number;
    tickCumulatives?: [string, string];
    meanTick?: number;
    observationCardinality?: number;
  };
};

// USD per one whole stock token from the pool's own on-chain state. The quote token (USDG) is taken as one US dollar.
export async function readRobinhood(pc: PublicClient, cfg: PoolsConfig, pool: PoolConfig, settings: Settings): Promise<RobinhoodReading> {
  const isToken0 = stockIsToken0(pool.stock.address, cfg.quote.address);
  const [d0, d1] = isToken0 ? [pool.stock.decimals, cfg.quote.decimals] : [cfg.quote.decimals, pool.stock.decimals];
  const usdPerQuote = Number(cfg.quote.usdPerToken);
  const block = await pc.getBlock({ blockTag: "latest" });
  const blockTime = new Date(Number(block.timestamp) * 1000).toISOString();
  const inputs: RobinhoodReading["inputs"] = { block: block.number.toString(), blockTime, stockIsToken0: isToken0, tick: 0, sqrtPriceX96: "0" };

  if (pool.version === "v4") {
    const [sqrtPriceX96, tick] = await pc.readContract({ address: getAddress(cfg.v4.stateView), abi: stateViewAbi, functionName: "getSlot0", args: [pool.pool] });
    Object.assign(inputs, { tick, sqrtPriceX96: sqrtPriceX96.toString() });
    return {
      priceUsd: usd6(stockUsd(sqrtPriceX96ToPrice(sqrtPriceX96, d0, d1), isToken0, usdPerQuote)),
      kind: "spot",
      pool: pool.pool,
      version: "v4",
      time: blockTime,
      flags: ["v4-spot-only: Uniswap v4 pools keep no built-in price history, so this is the pool's spot price, not a time-weighted one"],
      inputs,
    };
  }

  const address = getAddress(pool.pool);
  const window = settings.twapWindowSeconds;
  const slot0 = await pc.readContract({ address, abi: v3PoolAbi, functionName: "slot0" });
  const [sqrtPriceX96, tick, , cardinality] = slot0;
  Object.assign(inputs, { tick, sqrtPriceX96: sqrtPriceX96.toString(), windowSeconds: window, observationCardinality: cardinality });

  try {
    const [[then, latest]] = await pc.readContract({ address, abi: v3PoolAbi, functionName: "observe", args: [[window, 0]] });
    if (then === undefined || latest === undefined) throw new Error("observe returned fewer than two cumulatives");
    const mean = meanTick(then, latest, window);
    Object.assign(inputs, { tickCumulatives: [then.toString(), latest.toString()], meanTick: mean });
    return { priceUsd: usd6(stockUsd(tickToPrice(mean, d0, d1), isToken0, usdPerQuote)), kind: "twap-5m", pool: pool.pool, version: "v3", time: blockTime, flags: [], inputs };
  } catch (err) {
    const revert = err instanceof Error && "walk" in err ? (err as { walk: (fn: (e: unknown) => boolean) => unknown }).walk((e) => e instanceof ContractFunctionRevertedError) : null;
    if (!(revert instanceof ContractFunctionRevertedError)) throw err;
    return {
      priceUsd: usd6(stockUsd(sqrtPriceX96ToPrice(sqrtPriceX96, d0, d1), isToken0, usdPerQuote)),
      kind: "spot",
      pool: pool.pool,
      version: "v3",
      time: blockTime,
      flags: [`twap-unavailable: the pool's oracle holds ${cardinality} observation slot(s) and cannot answer a ${window}-second window (${revert.reason ?? revert.shortMessage}); spot price used`],
      inputs,
    };
  }
}
