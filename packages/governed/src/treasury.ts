// Calls through an agent's governed treasury. Each call is a Bloxchain meta-transaction: the signer
// (agent or sponsor) signs, the relayer submits and pays gas, and the account's policy decides first.
// A call the policy or the charter refuses still lands on-chain as a transaction, so every refusal
// has a hash to show.

import { GUARD_CONTROLLER_FUNCTION_SELECTORS as GC, TxAction, readInnerOutcomes, type InnerTxOutcome } from "@bloxchain/sdk";
import { basicAccountAbi } from "@bloxchain/sdk/abi";
import { charterSettlementAbi } from "@agentic-markets/abis";
import { walletClient } from "@agentic-markets/ens/env";
import {
  BaseError,
  decodeErrorResult,
  parseAbi,
  encodeAbiParameters,
  erc20Abi,
  encodeFunctionData,
  keccak256,
  stringToBytes,
  type Abi,
  type Account,
  type Address,
  type Hex,
  type PublicClient,
  type TransactionReceipt,
} from "viem";
import { guard, signMeta } from "./blox.ts";
import { CHARTER_FUNCTIONS, CSEL } from "./charterPolicy.ts";

export type TreasuryCtx = { pc: PublicClient; treasury: Address; settlement: Address; relayer: Account };
export type CallOutcome = { hash: Hex; receipt: TransactionReceipt; inner: InnerTxOutcome[]; ok: boolean; refusal?: string };

const OUTER_GAS = 15_000_000n;
/** EngineBlox errors a refused request reverts with, for naming them. */
const BLOX_ERRORS = parseAbi([
  "error SignerNotAuthorized(address signer)",
  "error NoPermission(address caller)",
  "error RestrictedOwner(address caller)",
  "error RestrictedBroadcaster(address caller)",
  "error InvalidNonce(uint256 provided, uint256 expected)",
]);
const opType = (key: string) => {
  const f = CHARTER_FUNCTIONS.find((x) => x.key === key);
  return keccak256(stringToBytes(f ? f.operationName : "TRANSFER"));
};

function inputsOf(abi: Abi, name: string) {
  const item = abi.find((i) => i.type === "function" && i.name === name);
  if (!item || item.type !== "function") throw new Error(`ABI lacks ${name}`);
  return item.inputs;
}

/** Signs one guarded call as `signer` and has the relayer submit it. */
export function guardedCall(
  ctx: TreasuryCtx,
  signer: Account,
  call: { target: Address; selector: Hex; opKey: string; params: Hex; innerGas?: bigint },
): Promise<CallOutcome> {
  return retryOnStaleNonce(() => sendGuarded(ctx, signer, call), () => Bun.sleep(12_000));
}

/**
 * A read just after a send can reach an RPC node a block behind, so the meta request is signed with
 * the nonce the treasury has just used and the account refuses it with InvalidNonce before running
 * anything. Signs and sends again on fresh state, at most `tries` times; every other outcome returns.
 */
export async function retryOnStaleNonce(send: () => Promise<CallOutcome>, wait: () => Promise<void>, tries = 3): Promise<CallOutcome> {
  for (let attempt = 1; ; attempt++) {
    const outcome = await send();
    if (outcome.ok || !outcome.refusal?.startsWith("InvalidNonce(") || attempt >= tries) return outcome;
    await wait();
  }
}

async function sendGuarded(
  ctx: TreasuryCtx,
  signer: Account,
  call: { target: Address; selector: Hex; opKey: string; params: Hex; innerGas?: bigint },
): Promise<CallOutcome> {
  const g = guard(ctx.pc, ctx.treasury);
  const meta = await g.createMetaTxParams(ctx.treasury, CSEL.requestAndApprove, TxAction.SIGN_META_REQUEST_AND_APPROVE, 600n, 0n, signer.address);
  const unsigned = await g.generateUnsignedMetaTransactionForNew(
    signer.address,
    call.target,
    0n,
    call.innerGas ?? 0n,
    opType(call.opKey),
    call.selector,
    call.params,
    meta,
  );
  const signed = await signMeta(ctx.pc, ctx.treasury, unsigned, signer);
  const data = encodeFunctionData({ abi: basicAccountAbi, functionName: "requestAndApproveExecution", args: [signed as never] });
  const hash = await walletClient(ctx.relayer).sendTransaction({ account: ctx.relayer, chain: undefined, to: ctx.treasury, data, gas: OUTER_GAS });
  const receipt = await ctx.pc.waitForTransactionReceipt({ hash });
  const inner = receipt.status === "success" ? readInnerOutcomes(receipt, { address: ctx.treasury, abi: charterSettlementAbi as Abi }) : [];
  const ok = receipt.status === "success" && inner.length > 0 && inner.every((o) => o.statusName === "COMPLETED");
  const failed = inner.find((o) => o.statusName === "FAILED");
  const refusal = ok ? undefined : failed ? explain(failed.failure) : await outerRevert(ctx, data, receipt.blockNumber);
  return { hash, receipt, inner, ok, refusal };
}

function explain(e: unknown): string {
  const x = e as { errorName?: string; name?: string; args?: readonly unknown[]; message?: string } | undefined;
  if (!x) return "failed";
  const name = x.errorName ?? x.name ?? x.message ?? "failed";
  return x.args?.length ? `${name}(${x.args.map(String).join(", ")})` : name;
}

/** Replays a reverted outer call at its block to name the account's own error. */
async function outerRevert(ctx: TreasuryCtx, data: Hex, block: bigint): Promise<string> {
  try {
    await ctx.pc.call({ account: ctx.relayer.address, to: ctx.treasury, data, blockNumber: block - 1n });
    return "reverted";
  } catch (e) {
    const hit = e instanceof BaseError ? e.walk((x) => typeof (x as { data?: unknown }).data === "string") : undefined;
    const raw = (hit as { data?: Hex } | undefined)?.data;
    if (!raw) return (e as { shortMessage?: string }).shortMessage ?? "reverted";
    try {
      const d = decodeErrorResult({ abi: [...(basicAccountAbi as Abi), ...BLOX_ERRORS], data: raw });
      return `${d.errorName}(${(d.args ?? []).map(String).join(", ")})`;
    } catch {
      return raw.slice(0, 10);
    }
  }
}

const enc = (name: string, values: readonly unknown[]) =>
  encodeAbiParameters(inputsOf(charterSettlementAbi as Abi, name) as never, values as never);

/** Path a: the agent trades inside the automatic limit. */
export function agentTrade(ctx: TreasuryCtx, agent: Account, t: { asset: Address; buy: boolean; amountIn: bigint; minAmountOut: bigint }) {
  return guardedCall(ctx, agent, { target: ctx.settlement, selector: CSEL.trade, opKey: "trade", params: enc("trade", [t.asset, t.buy, t.amountIn, t.minAmountOut]) });
}

/** Path b: the agent files a big trade for the guardian to approve on the settlement. */
export function agentRequestTrade(ctx: TreasuryCtx, agent: Account, t: { asset: Address; buy: boolean; amountIn: bigint; minAmountOut: bigint }) {
  return guardedCall(ctx, agent, { target: ctx.settlement, selector: CSEL.requestTrade, opKey: "requestTrade", params: enc("requestTrade", [t.asset, t.buy, t.amountIn, t.minAmountOut]) });
}

export type CharterParams = {
  guardian: Address;
  expiry: bigint;
  maxTradeQuote: bigint;
  dailyLimitQuote: bigint;
  maxWeightBps: number;
  bandBpsOpen: number;
  bandBpsClosed: number;
  maxPriceAge: number;
  navFloorPerShare: bigint;
  assets: Address[];
};

/** The sponsor adopts the treasury's charter, once. */
export function sponsorAdoptCharter(ctx: TreasuryCtx, sponsor: Account, c: CharterParams) {
  return guardedCall(ctx, sponsor, { target: ctx.settlement, selector: CSEL.adoptCharter, opKey: "adoptCharter", params: enc("adoptCharter", [c]) });
}

/** The sponsor lets the settlement pull one token from the treasury. */
export function sponsorApprove(ctx: TreasuryCtx, sponsor: Account, token: Address, amount: bigint) {
  return guardedCall(ctx, sponsor, {
    target: token,
    selector: CSEL.approve,
    opKey: "approve",
    params: encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [ctx.settlement, amount]),
    innerGas: 200_000n,
  });
}

/** A transfer out of the treasury, signed by anyone. The policy grants nobody this, so it is refused. */
export function attemptTransfer(ctx: TreasuryCtx, signer: Account, token: Address, to: Address, amount: bigint) {
  return guardedCall(ctx, signer, {
    target: token,
    selector: CSEL.transfer,
    opKey: "transfer",
    params: encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [to, amount]),
    innerGas: 200_000n,
  });
}

export async function balanceOf(pc: PublicClient, token: Address, who: Address): Promise<bigint> {
  return pc.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [who] });
}
