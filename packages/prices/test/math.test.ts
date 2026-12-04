import { describe, expect, test } from "bun:test";
import { bpsBetween, meanTick, sqrtPriceX96ToPrice, stockIsToken0, stockUsd, tickToPrice, usd6 } from "../src/math.ts";

describe("tick to price", () => {
  test("tick 0 is one raw unit per raw unit, scaled by the decimals", () => {
    expect(tickToPrice(0, 18, 18)).toBe(1);
    expect(tickToPrice(0, 18, 6)).toBe(1e12);
    expect(tickToPrice(0, 6, 18)).toBe(1e-12);
  });

  test("stock is token1 (USDG is token0): the pool prices USDG in stock, so USD per stock is the inverse", () => {
    // Recorded tNVDA pool: USDG is token0, NVDA token1, mean tick 226639 -> NVDA per USDG, so USD per NVDA is the inverse.
    const nvdaPerUsdg = tickToPrice(226639, 6, 18);
    expect(nvdaPerUsdg).toBeCloseTo(1 / 143.77567, 6);
    expect(usd6(stockUsd(nvdaPerUsdg, false, 1))).toBe("143.775670");
  });

  test("stock is token0 (SPCX): the price is read as is", () => {
    const usdgPerSpcx = tickToPrice(-227206, 18, 6);
    expect(usd6(stockUsd(usdgPerSpcx, true, 1))).toBe("135.850779");
  });

  test("a quote worth other than one dollar scales the result", () => {
    expect(stockUsd(100, true, 0.998)).toBeCloseTo(99.8, 9);
    expect(stockUsd(100, false, 0.998)).toBeCloseTo(0.00998, 9);
  });

  test("sqrt price: 2^96 is a price of one before decimals", () => {
    expect(sqrtPriceX96ToPrice(2n ** 96n, 18, 18)).toBe(1);
    expect(sqrtPriceX96ToPrice(2n ** 96n, 18, 6)).toBe(1e12);
  });

  test("recorded v4 SPY spot, stock is currency0", () => {
    const price = sqrtPriceX96ToPrice(2144003324891203053703951n, 18, 6);
    expect(usd6(stockUsd(price, true, 1))).toBe("732.304565");
    expect(price).toBeCloseTo(tickToPrice(-210359, 18, 6), 1);
  });
});

describe("token order", () => {
  test("the lower address is token0", () => {
    expect(stockIsToken0("0x4a0e65a3eccec6dbe60ae065f2e7bb85fae35eea", "0x5fc5360d0400a0fd4f2af552add042d716f1d168")).toBe(true);
    expect(stockIsToken0("0xd0601ce157db5bdc3162bbac2a2c8af5320d9eec", "0x5fc5360d0400a0fd4f2af552add042d716f1d168")).toBe(false);
  });
});

describe("mean tick", () => {
  test("divides the cumulative difference by the window", () => {
    expect(meanTick(1000n, 1000n + 300n * 226639n, 300)).toBe(226639);
  });

  test("rounds toward negative infinity when the difference is negative and inexact", () => {
    expect(meanTick(0n, -301n, 300)).toBe(-2);
    expect(meanTick(0n, -300n, 300)).toBe(-1);
    expect(meanTick(0n, 301n, 300)).toBe(1);
  });

  test("recorded SPCX cumulatives give -227206, not -227205", () => {
    expect(meanTick(-2622193811388n, -2622261972915n, 300)).toBe(-227206);
  });

  test("recorded NVDA cumulatives", () => {
    expect(meanTick(2618045735498n, 2618113727291n, 300)).toBe(226639);
  });
});

test("basis points between two prices, relative to the first", () => {
  expect(bpsBetween(100, 101.5)).toBeCloseTo(150, 9);
  expect(bpsBetween(100, 99)).toBeCloseTo(100, 9);
});
