import { describe, expect, test } from "bun:test";
import { deviationBps, planKeeperSwap, sqrtBig, targetSqrtPriceX96 } from "../src/keeper.ts";

const STOCK = "0x1000000000000000000000000000000000000001" as const;
const USDC = "0x2000000000000000000000000000000000000002" as const;
const Q96 = 2n ** 96n;

describe("keeper maths", () => {
  test("integer square root", () => {
    for (const n of [0n, 1n, 2n, 15n, 16n, 17n, 10n ** 40n + 7n]) {
      const r = sqrtBig(n);
      expect(r * r <= n && (r + 1n) * (r + 1n) > n).toBe(true);
    }
  });
  test("stock as token0: price of 150 USDC is 150e6 quote units per 1e18 stock units", () => {
    const sp = targetSqrtPriceX96({ stock: STOCK, currency0: STOCK, priceQuote: 150_000_000n, stockDecimals: 18 });
    const p = (Number(sp) / Number(Q96)) ** 2;
    expect(p).toBeCloseTo(150e6 / 1e18, 20);
  });
  test("stock as token1 inverts", () => {
    const sp = targetSqrtPriceX96({ stock: STOCK, currency0: USDC, priceQuote: 150_000_000n, stockDecimals: 18 });
    const p = (Number(sp) / Number(Q96)) ** 2;
    expect(p / (1e18 / 150e6)).toBeCloseTo(1, 9);
  });
  test("deviation in basis points", () => {
    const t = targetSqrtPriceX96({ stock: STOCK, currency0: STOCK, priceQuote: 100_000_000n, stockDecimals: 18 });
    const c = targetSqrtPriceX96({ stock: STOCK, currency0: STOCK, priceQuote: 101_000_000n, stockDecimals: 18 });
    expect(deviationBps(c, t)).toBeCloseTo(100, 3);
  });
  test("plans a swap toward the target and none within tolerance", () => {
    const t = targetSqrtPriceX96({ stock: STOCK, currency0: STOCK, priceQuote: 100_000_000n, stockDecimals: 18 });
    const hi = targetSqrtPriceX96({ stock: STOCK, currency0: STOCK, priceQuote: 103_000_000n, stockDecimals: 18 });
    const lo = targetSqrtPriceX96({ stock: STOCK, currency0: STOCK, priceQuote: 97_000_000n, stockDecimals: 18 });
    expect(planKeeperSwap({ current: hi, target: t, toleranceBps: 10, inventory0: 5n, inventory1: 7n })).toEqual({ zeroForOne: true, amountSpecified: -5n, sqrtPriceLimitX96: t });
    expect(planKeeperSwap({ current: lo, target: t, toleranceBps: 10, inventory0: 5n, inventory1: 7n })).toEqual({ zeroForOne: false, amountSpecified: -7n, sqrtPriceLimitX96: t });
    expect(planKeeperSwap({ current: t, target: t, toleranceBps: 10, inventory0: 5n, inventory1: 7n })).toBeNull();
  });
});
