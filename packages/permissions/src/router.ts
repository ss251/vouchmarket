// A Uniswap v4 exact-in swap through the Universal Router that pays from the router's own balance
// and sends the output to a named recipient: SWAP_EXACT_IN_SINGLE, SETTLE with payerIsUser false,
// TAKE to the recipient. Run straight after the principal's permission moves the input into the
// router, in the same transaction, nobody but the recipient ever holds the bought shares.

import { encodeAbiParameters, encodeFunctionData, encodePacked, type Address, type Hex } from "viem";

export interface PoolKey {
  currency0: Address;
  currency1: Address;
  fee: number;
  tickSpacing: number;
  hooks: Address;
}

const V4_SWAP = "0x10";
const SWAP_EXACT_IN_SINGLE = 0x06;
const SETTLE = 0x0b;
const TAKE = 0x0e;
/** TAKE's amount 0 means the whole open credit (ActionConstants.OPEN_DELTA). */
const OPEN_DELTA = 0n;

const poolKeyComponents = [
  { name: "currency0", type: "address" },
  { name: "currency1", type: "address" },
  { name: "fee", type: "uint24" },
  { name: "tickSpacing", type: "int24" },
  { name: "hooks", type: "address" },
] as const;

export const universalRouterAbi = [
  { type: "function", name: "execute", stateMutability: "payable", inputs: [{ name: "commands", type: "bytes" }, { name: "inputs", type: "bytes[]" }, { name: "deadline", type: "uint256" }], outputs: [] },
] as const;

export interface RouterPaidSwap {
  key: PoolKey;
  tokenIn: Address;
  tokenOut: Address;
  amountIn: bigint;
  minAmountOut: bigint;
  recipient: Address;
  /** Unix seconds. */
  deadline: number;
}

export function routerPaidSwapCalldata(s: RouterPaidSwap): Hex {
  const zeroForOne = s.tokenIn.toLowerCase() === s.key.currency0.toLowerCase();
  const swap = encodeAbiParameters(
    [{ type: "tuple", components: [{ name: "poolKey", type: "tuple", components: poolKeyComponents }, { name: "zeroForOne", type: "bool" }, { name: "amountIn", type: "uint128" }, { name: "amountOutMinimum", type: "uint128" }, { name: "hookData", type: "bytes" }] }],
    [{ poolKey: s.key, zeroForOne, amountIn: s.amountIn, amountOutMinimum: s.minAmountOut, hookData: "0x" }],
  );
  const settle = encodeAbiParameters([{ type: "address" }, { type: "uint256" }, { type: "bool" }], [s.tokenIn, s.amountIn, false]);
  const take = encodeAbiParameters([{ type: "address" }, { type: "address" }, { type: "uint256" }], [s.tokenOut, s.recipient, OPEN_DELTA]);
  const input = encodeAbiParameters([{ type: "bytes" }, { type: "bytes[]" }], [encodePacked(["uint8", "uint8", "uint8"], [SWAP_EXACT_IN_SINGLE, SETTLE, TAKE]), [swap, settle, take]]);
  return encodeFunctionData({ abi: universalRouterAbi, functionName: "execute", args: [V4_SWAP, [input], BigInt(s.deadline)] });
}
