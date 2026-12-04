import type { PublicClient } from "viem";
import { marketState } from "./calendar.ts";
import { client } from "./chain.ts";
import { combine, type Outcome, type PriceReport } from "./combine.ts";
import { defaultSettings, poolsConfig, type PoolsConfig, type Settings } from "./config.ts";
import { readHyperliquid, type FetchLike } from "./hyperliquid.ts";
import { readRobinhood } from "./robinhood.ts";

export { marketState, type MarketState } from "./calendar.ts";
export { combine, type CombineInput, type Outcome, type PriceReport } from "./combine.ts";
export { defaultSettings, poolsConfig, type PoolConfig, type PoolsConfig, type Settings } from "./config.ts";
export { readHyperliquid, type HyperliquidReading } from "./hyperliquid.ts";
export { readRobinhood, type RobinhoodReading } from "./robinhood.ts";

export type ReadOptions = {
  client?: PublicClient;
  fetch?: FetchLike;
  now?: Date;
  settings?: Partial<Settings>;
  pools?: PoolsConfig;
};

async function attempt<T>(run: () => Promise<T>): Promise<Outcome<T>> {
  try {
    return { ok: true, value: await run() };
  } catch (err) {
    return { ok: false, error: (err instanceof Error ? (err as { shortMessage?: string }).shortMessage ?? err.message : String(err)).split("\n")[0] as string };
  }
}

// One report per test stock, in the order of config/pools.json. A source that cannot be read marks that symbol stale; it never throws.
export async function readAll(options: ReadOptions = {}): Promise<PriceReport[]> {
  const settings: Settings = { ...defaultSettings, ...options.settings };
  const cfg = options.pools ?? poolsConfig;
  const pc = options.client ?? client();
  const now = options.now ?? new Date();
  const market = marketState(now, settings);
  return Promise.all(
    cfg.pools.map(async (pool) => {
      const [robinhood, hyperliquid] = await Promise.all([
        attempt(() => readRobinhood(pc, cfg, pool, settings)),
        attempt(() => readHyperliquid(pool, settings, options.fetch)),
      ]);
      return combine({ pool, robinhood, hyperliquid, market, settings, now });
    }),
  );
}
