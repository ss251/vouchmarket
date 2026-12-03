// The buyer account's payment flows. Path (a) settles at once inside the principal's mandate;
// path (b) is held until the principal approves it (or the owner executes it after the timelock).
// Every call here goes through the governed account, so the account's policy applies first.

import {
  GUARD_CONTROLLER_FUNCTION_SELECTORS as GC,
  TxAction,
  readInnerOutcomes,
  txIdFromReceipt,
  type InnerTxOutcome,
} from "@bloxchain/sdk";
import { basicAccountAbi } from "@bloxchain/sdk/abi";
import { vouchSettlementAbi } from "@agentic-markets/abis";
import type { Invoice, Mandate } from "@agentic-markets/witness";
import {
  encodeAbiParameters,
  encodeFunctionData,
  keccak256,
  stringToBytes,
  zeroAddress,
  type Account,
  type Address,
  type Hex,
  type PublicClient,
  type TransactionReceipt,
} from "viem";
import { walletClient } from "@agentic-markets/ens/env";
import { guard, signMeta } from "./blox.ts";
import { FUNCTIONS, SEL } from "./policy.ts";

export type PoolKey = { currency0: Address; currency1: Address; fee: number; tickSpacing: number; hooks: Address };
/** The zero key: a direct payment, when the account already holds the invoice's token. */
export const DIRECT: PoolKey = { currency0: zeroAddress, currency1: zeroAddress, fee: 0, tickSpacing: 0, hooks: zeroAddress };

const opType = (key: string) => keccak256(stringToBytes(FUNCTIONS.find((f) => f.key === key)!.operationName));
/** Guarded-call gas: 0 forwards all remaining gas to the settlement. */
const INNER_GAS = 0n;
const OUTER_GAS = 15_000_000n;

export type Ctx = { pc: PublicClient; account: Address; settlement: Address; relayer: Account };
export type Outcome = { hash: Hex; receipt: TransactionReceipt; inner: InnerTxOutcome[] };

const params = (inputs: readonly { type: string; components?: readonly unknown[] }[], values: readonly unknown[]) =>
  encodeAbiParameters(inputs as never, values as never);

function fnInputs(name: "payByNameFromCaller" | "payByNameFromCallerUnderMandate") {
  const item = vouchSettlementAbi.find((i) => i.type === "function" && i.name === name);
  if (!item || item.type !== "function") throw new Error(`settlement ABI lacks ${name}`);
  return item.inputs;
}

async function relay(ctx: Ctx, data: Hex): Promise<Outcome> {
  const hash = await walletClient(ctx.relayer).sendTransaction({ account: ctx.relayer, chain: undefined, to: ctx.account, data, gas: OUTER_GAS });
  const receipt = await ctx.pc.waitForTransactionReceipt({ hash });
  return { hash, receipt, inner: readInnerOutcomes(receipt, { address: ctx.account, abi: vouchSettlementAbi }) };
}

/** Path (a): the agent signs one request; the relayer submits it; it settles in the same transaction. */
export async function payUnderMandate(
  ctx: Ctx,
  agent: Account,
  a: { inv: Invoice; poolKey: PoolKey; mandate: Mandate; mandateSig: Hex; maxAmountIn: bigint },
): Promise<Outcome> {
  const g = guard(ctx.pc, ctx.account);
  const meta = await g.createMetaTxParams(ctx.account, SEL.requestAndApprove, TxAction.SIGN_META_REQUEST_AND_APPROVE, 600n, 0n, agent.address);
  const unsigned = await g.generateUnsignedMetaTransactionForNew(
    agent.address,
    ctx.settlement,
    0n,
    INNER_GAS,
    opType("payUnderMandate"),
    SEL.payUnderMandate,
    params(fnInputs("payByNameFromCallerUnderMandate"), [a.inv, a.poolKey, a.mandate, a.mandateSig, a.maxAmountIn]),
    meta,
  );
  const signed = await signMeta(ctx.pc, ctx.account, unsigned, agent);
  return relay(ctx, encodeFunctionData({ abi: basicAccountAbi, functionName: "requestAndApproveExecution", args: [signed as never] }));
}

/** Path (b): the agent files the payment as a held request on-chain. Returns the account's txId. */
export async function requestHeldPayment(
  ctx: Ctx,
  agent: Account,
  a: { inv: Invoice; poolKey: PoolKey; tokenIn: Address; maxAmountIn: bigint },
): Promise<Outcome & { txId: bigint }> {
  const callParams = params(fnInputs("payByNameFromCaller"), [a.inv, a.poolKey, a.tokenIn, a.maxAmountIn]);
  const data = encodeFunctionData({
    abi: basicAccountAbi,
    functionName: "executeWithTimeLock",
    args: [ctx.settlement, 0n, SEL.payReviewed, callParams, INNER_GAS, opType("payReviewed")] as never,
  });
  const hash = await walletClient(agent).sendTransaction({ account: agent, chain: undefined, to: ctx.account, data, gas: 3_000_000n });
  const receipt = await ctx.pc.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error(`held request reverted: ${hash}`);
  const txId = txIdFromReceipt(receipt, { address: ctx.account });
  if (txId === undefined) throw new Error(`no txId in ${hash}`);
  return { hash, receipt, inner: [], txId };
}

/** The principal approves a held payment by signature; the relayer submits it before the timelock ends. */
export async function approveHeldPayment(ctx: Ctx, principal: Account, txId: bigint): Promise<Outcome> {
  const g = guard(ctx.pc, ctx.account);
  const meta = await g.createMetaTxParams(ctx.account, GC.APPROVE_TIMELOCK_EXECUTION_META_SELECTOR, TxAction.SIGN_META_APPROVE, 600n, 0n, principal.address);
  const unsigned = await g.generateUnsignedMetaTransactionForExisting(txId, meta);
  const signed = await signMeta(ctx.pc, ctx.account, unsigned, principal);
  return relay(ctx, encodeFunctionData({ abi: basicAccountAbi, functionName: "approveTimeLockExecutionWithMetaTx", args: [signed as never] }));
}

/** The sentinel cancels a held payment on-chain. */
export async function cancelHeldPayment(ctx: Ctx, sentinel: Account, txId: bigint): Promise<Outcome> {
  const data = encodeFunctionData({ abi: basicAccountAbi, functionName: "cancelTimeLockExecution", args: [txId] as never });
  const hash = await walletClient(sentinel).sendTransaction({ account: sentinel, chain: undefined, to: ctx.account, data, gas: 2_000_000n });
  const receipt = await ctx.pc.waitForTransactionReceipt({ hash });
  return { hash, receipt, inner: readInnerOutcomes(receipt, { address: ctx.account }) };
}

/** The owner's one-time allowance so the settlement can pull the account's tokens. */
export async function approveSettlement(ctx: Ctx, principal: Account, token: Address, amount: bigint): Promise<Outcome> {
  const g = guard(ctx.pc, ctx.account);
  const meta = await g.createMetaTxParams(ctx.account, SEL.requestAndApprove, TxAction.SIGN_META_REQUEST_AND_APPROVE, 600n, 0n, principal.address);
  const unsigned = await g.generateUnsignedMetaTransactionForNew(
    principal.address,
    token,
    0n,
    200_000n,
    opType("approve"),
    SEL.approve,
    encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [ctx.settlement, amount]),
    meta,
  );
  const signed = await signMeta(ctx.pc, ctx.account, unsigned, principal);
  return relay(ctx, encodeFunctionData({ abi: basicAccountAbi, functionName: "requestAndApproveExecution", args: [signed as never] }));
}
