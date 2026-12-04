import type { PoolConfig, Settings } from "./config.ts";
import { usd6 } from "./math.ts";

export type HyperliquidReading = {
  priceUsd: string;
  time: string;
  coin: string;
  inputs: { bestBid: string; bestAsk: string; scale: string };
};

export type FetchLike = (url: string, init: { method: "POST"; headers: Record<string, string>; body: string; signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

type L2Book = { coin: string; time: number; levels: [{ px: string }[], { px: string }[]] };

// Mid of the best bid and best ask on the symbol's Hyperliquid market, scaled to one test token. Null when the symbol has no market there.
export async function readHyperliquid(pool: PoolConfig, settings: Settings, fetchFn: FetchLike = fetch as unknown as FetchLike): Promise<HyperliquidReading | null> {
  if (!pool.hyperliquid) return null;
  const { coin, scale } = pool.hyperliquid;
  const res = await fetchFn(settings.hyperliquidUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ type: "l2Book", coin }),
    signal: AbortSignal.timeout(8_000),
  });
  if (!res.ok) throw new Error(`Hyperliquid answered ${res.status} for ${coin}`);
  const book = (await res.json()) as L2Book | null;
  const bid = book?.levels?.[0]?.[0]?.px;
  const ask = book?.levels?.[1]?.[0]?.px;
  if (!book || !bid || !ask) throw new Error(`Hyperliquid returned no book for ${coin}`);
  const mid = ((Number(bid) + Number(ask)) / 2) * Number(scale);
  return { priceUsd: usd6(mid), time: new Date(book.time).toISOString(), coin, inputs: { bestBid: bid, bestAsk: ask, scale } };
}
