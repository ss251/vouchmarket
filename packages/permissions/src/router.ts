// A Uniswap v4 exact-in swap through the Universal Router that pays from the router's own balance
// and sends the output to a named recipient: SWAP_EXACT_IN_SINGLE, SETTLE with payerIsUser false,
// TAKE to the recipient. Run straight after the principal's permission moves the input into the
// router, in the same transaction, nobody but the recipient ever holds the bought shares.

import { decodeAbiParameters, decodeFunctionData, encodeAbiParameters, encodeFunctionData, encodePacked, type Address, type Hex } from "viem";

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

/** Reads back a `routerPaidSwapCalldata` call, so an agent can check a prepared swap before it signs it. */
export function readRouterPaidSwap(data: Hex): RouterPaidSwap {
  const [commands, inputs, deadline] = decodeFunctionData({ abi: universalRouterAbi, data }).args as [Hex, readonly Hex[], bigint];
  if (commands !== V4_SWAP || !inputs[0]) throw new Error("The prepared transaction is not a Uniswap v4 swap.");
  const [actions, params] = decodeAbiParameters([{ type: "bytes" }, { type: "bytes[]" }], inputs[0]) as unknown as [Hex, readonly Hex[]];
  const steps = (actions.slice(2).match(/../g) ?? []).map((h) => parseInt(h, 16));
  if (steps.length !== 3 || steps[0] !== SWAP_EXACT_IN_SINGLE || steps[1] !== SETTLE || steps[2] !== TAKE) throw new Error("The swap is not SWAP_EXACT_IN_SINGLE, SETTLE, TAKE.");
  const swapType = { type: "tuple", components: [{ name: "poolKey", type: "tuple", components: poolKeyComponents }, { name: "zeroForOne", type: "bool" }, { name: "amountIn", type: "uint128" }, { name: "amountOutMinimum", type: "uint128" }, { name: "hookData", type: "bytes" }] } as const;
  const [swap] = decodeAbiParameters([swapType], params[0]!) as unknown as [{ poolKey: PoolKey; zeroForOne: boolean; amountIn: bigint; amountOutMinimum: bigint }];
  const [tokenIn, amountIn, payerIsUser] = decodeAbiParameters([{ type: "address" }, { type: "uint256" }, { type: "bool" }], params[1]!) as unknown as [Address, bigint, boolean];
  const [tokenOut, recipient, takeAmount] = decodeAbiParameters([{ type: "address" }, { type: "address" }, { type: "uint256" }], params[2]!) as unknown as [Address, Address, bigint];
  if (payerIsUser || takeAmount !== OPEN_DELTA) throw new Error("The swap does not settle from the router's balance or does not take the whole output.");
  return { key: swap.poolKey, tokenIn, tokenOut, amountIn, minAmountOut: swap.amountOutMinimum, recipient, deadline: Number(deadline) };
}
