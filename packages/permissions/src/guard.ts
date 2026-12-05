// What an agent checks before it signs a prepared buy, as one function an agent can call and a test can
// drive: the transaction is this permission's redemption of exactly what the swap spends, followed by one
// router swap that pays the principal, and any authorization is MetaMask's own implementation. Anything
// else is refused with the reason, so a compromised or mistyped preparer cannot use the session key's code
// or the principal's permission for something else.

import { decodeFunctionData, erc20Abi, parseUnits, type Address } from "viem";
import { decodeContext, hashDelegation } from "./delegation.ts";
import { readRedemption, readSelfBatch } from "./execute.ts";
import { readRouterPaidSwap } from "./router.ts";
import { DELEGATION_MANAGER, STATELESS_DELEGATOR, UNIVERSAL_ROUTER } from "./sepolia.ts";
import type { PermissionBuyPrepared } from "./types.ts";

/** What the agent knows about the permission it is spending: what the API says is left, and whose it is. */
export interface BuyGrant {
  principal: Address;
  token: Address;
  tokenSymbol: string;
  remainingUsd: string;
  /** The permission's id, so the redemption can be checked to be this one. */
  id: string;
}

export interface PreparedBuy {
  prepared: PermissionBuyPrepared;
  grant: BuyGrant;
  /** The session account the agent signs with. */
  session: Address;
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const message = (e: unknown) => String((e as Error)?.message ?? e);

/** Null when the prepared buy is exactly what this agent expects to sign, else why it is not. */
export function checkPreparedBuy({ prepared: p, grant, session }: PreparedBuy): string | null {
  if (p.authorization && !same(p.authorization.contractAddress, STATELESS_DELEGATOR)) {
    return `the prepared authorization would delegate this key's code to ${p.authorization.contractAddress}, not MetaMask's StatelessDeleGator`;
  }
  if (!same(p.transaction.to, session)) return `the prepared transaction is to ${p.transaction.to}, not to this session account`;
  if (p.transaction.value !== "0") return `the prepared transaction carries ${p.transaction.value} wei, not nothing`;

  let calls;
  try {
    calls = readSelfBatch(p.transaction.data);
  } catch (e) {
    return message(e);
  }
  const redeem = calls[0];
  const swapCall = calls[1];
  if (calls.length !== 2 || !redeem || !swapCall) return "the prepared transaction is not one redemption and one swap";
  if (!same(redeem.target, DELEGATION_MANAGER)) return `the first call goes to ${redeem.target}, not the DelegationManager`;
  if (redeem.value !== 0n) return "the redemption would send ETH";
  if (!same(swapCall.target, UNIVERSAL_ROUTER)) return `the second call goes to ${swapCall.target}, not Uniswap's Universal Router`;

  let transfer;
  try {
    const { contexts, execution } = readRedemption(redeem.callData);
    const context = contexts[0];
    if (!context || !same(hashDelegation(decodeContext(context)[0]!), grant.id)) return "the redemption is not for this permission";
    if (!same(execution.target, grant.token)) return `the permission would move ${execution.target}, not ${grant.tokenSymbol}`;
    if (execution.value !== 0n) return "the permission's call would send ETH";
    transfer = decodeFunctionData({ abi: erc20Abi, data: execution.callData });
  } catch (e) {
    return message(e);
  }
  if (transfer.functionName !== "transfer") return `the permission's call is ${transfer.functionName}, not a transfer`;
  const [paidTo, paidAmount] = transfer.args as [Address, bigint];
  if (!same(paidTo, UNIVERSAL_ROUTER)) return `the permission would pay ${paidTo}, not the buy's router`;

  let swap;
  try {
    swap = readRouterPaidSwap(swapCall.callData);
  } catch (e) {
    return message(e);
  }
  if (!same(swap.tokenIn, grant.token)) return `the swap spends ${swap.tokenIn}, not ${grant.tokenSymbol}`;
  if (same(swap.tokenOut, grant.token)) return `the swap would pay out ${grant.tokenSymbol} itself`;
  if (!same(swap.recipient, grant.principal)) return `the swap would send the shares to ${swap.recipient}, not the principal`;
  if (swap.amountIn !== paidAmount) return `the redemption would move ${paidAmount}, but the swap spends ${swap.amountIn}`;
  if (swap.amountIn > parseUnits(grant.remainingUsd, 6)) return `the swap spends ${swap.amountIn}, more than the ${grant.remainingUsd} ${grant.tokenSymbol} the permission has left`;
  return null;
}
