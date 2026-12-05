// The readers an agent uses to check a prepared buy before it signs: they must give back exactly what the
// encoders put in, and refuse anything else.

import { describe, expect, test } from "bun:test";
import { parseUnits, type Address } from "viem";
import { BATCH_DEFAULT_MODE, readSelfBatch, selfBatchCalldata, tokenTransfer } from "../src/execute.ts";
import { readRouterPaidSwap, routerPaidSwapCalldata, type PoolKey } from "../src/router.ts";
import { DELEGATION_MANAGER, UNIVERSAL_ROUTER } from "../src/sepolia.ts";

const TUSDC: Address = "0xe9a5187Feb5C50EA57C0CD22B8Bb1c44aC08a71A";
const SHARE: Address = "0x303A3D49aDe0186A2e75679Db9aeF2Bf0225c3A3";
const PRINCIPAL: Address = "0x6F7B40Bdc6BcF6963c84d411bf3388E104A1C1c4";
const key: PoolKey = { currency0: SHARE, currency1: TUSDC, fee: 3000, tickSpacing: 60, hooks: "0x451d47f0Cb17096ecf516BA0E2B0CFBc8fC02880" };

describe("reading back a prepared buy", () => {
  test("the batch is the redemption then one router swap", () => {
    const calls = readSelfBatch(selfBatchCalldata([{ target: DELEGATION_MANAGER, value: 0n, callData: "0x1234" }, { target: UNIVERSAL_ROUTER, value: 0n, callData: "0x5678" }]));
    expect(calls.map((c) => [c.target, c.callData])).toEqual([[DELEGATION_MANAGER, "0x1234"], [UNIVERSAL_ROUTER, "0x5678"]]);
  });

  test("the swap names the principal as the recipient and the router as the payer", () => {
    const data = routerPaidSwapCalldata({ key, tokenIn: TUSDC, tokenOut: SHARE, amountIn: parseUnits("20", 6), minAmountOut: parseUnits("14", 18), recipient: PRINCIPAL, deadline: 1_800_000_000 });
    expect(readRouterPaidSwap(data)).toMatchObject({ key, tokenIn: TUSDC, tokenOut: SHARE, amountIn: parseUnits("20", 6), minAmountOut: parseUnits("14", 18), recipient: PRINCIPAL, deadline: 1_800_000_000 });
  });

  test("anything that is not that shape is refused", () => {
    expect(() => readSelfBatch("0xdeadbeef")).toThrow();
    expect(readSelfBatch(selfBatchCalldata([tokenTransfer(TUSDC, PRINCIPAL, 1n)])).length).toBe(1);
    expect(() => readRouterPaidSwap(selfBatchCalldata([tokenTransfer(TUSDC, PRINCIPAL, 1n)]))).toThrow();
    expect(BATCH_DEFAULT_MODE).toStartWith("0x01");
  });
});
