// The pool keeper's maths: the sqrt price a v4 pool should sit at for the reporter's price, and the
// swap that moves it there. A swap with a price limit stops exactly at that limit, so the keeper
// offers its whole inventory of the input token and lets the limit decide how much trades.

import type { Address } from "viem";

const Q96 = 2n ** 96n;

export function sqrtBig(n: bigint): bigint {
  if (n < 0n) throw new Error("negative");
  if (n < 2n) return n;
  let x = n;
  let y = (x + 1n) / 2n;
  while (y < x) {
    x = y;
    y = (x + n / x) / 2n;
  }
  return x;
}

/**
 * sqrtPriceX96 for a pool of `stock` against `quote`, where `priceQuote` is quote base units per one
 * whole stock (the feed's unit). v4 prices token1 in token0, in base units.
 */
export function targetSqrtPriceX96(a: {
  stock: Address;
  currency0: Address;
  priceQuote: bigint;
  stockDecimals: number;
}): bigint {
  const unit = 10n ** BigInt(a.stockDecimals);
  const stockIs0 = a.stock.toLowerCase() === a.currency0.toLowerCase();
  // token1 per token0 = num / den, in base units.
  const [num, den] = stockIs0 ? [a.priceQuote, unit] : [unit, a.priceQuote];
  return sqrtBig((num * Q96 * Q96) / den);
}

/** Deviation of the pool from its target, in basis points of price (price = sqrt squared). */
export function deviationBps(current: bigint, target: bigint): number {
  const c = Number(current) / Number(Q96);
  const t = Number(target) / Number(Q96);
  return ((c * c) / (t * t) - 1) * 10_000;
}

export type KeeperSwap = { zeroForOne: boolean; amountSpecified: bigint; sqrtPriceLimitX96: bigint };

/** The swap that brings the pool to `target`, or null within `toleranceBps`. Exact input, all of `inventoryIn`. */
export function planKeeperSwap(a: {
  current: bigint;
  target: bigint;
  toleranceBps: number;
  inventory0: bigint;
  inventory1: bigint;
}): KeeperSwap | null {
  if (Math.abs(deviationBps(a.current, a.target)) <= a.toleranceBps) return null;
  const zeroForOne = a.current > a.target;
  const inventoryIn = zeroForOne ? a.inventory0 : a.inventory1;
  if (inventoryIn === 0n) return null;
  return { zeroForOne, amountSpecified: -inventoryIn, sqrtPriceLimitX96: a.target };
}
