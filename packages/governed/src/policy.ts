// The buyer agent's account policy, as data. configure-policy.ts applies it; the README and the
// readiness check read the same table. Agreed boundary (firstmate 007/008): VouchSettlement keeps
// the name-level rules and the mandate's caps; this account decides who may act, which calls are
// possible, and which payments wait for the principal.

import { GUARD_CONTROLLER_FUNCTION_SELECTORS as GC, TxAction } from "@bloxchain/sdk";
import type { Address, Hex } from "viem";
import { selectorOf } from "./blox.ts";

const INVOICE = "(string,bytes32,address,uint256,bytes32)";
const POOL_KEY = "(address,address,uint24,int24,address)";
const MANDATE = "(address,address,address,address,uint256,uint256,string,uint64,bytes32)";

/** Path (a): pays within the principal's signed mandate and settles at once. */
export const PAY_UNDER_MANDATE_SIG = `payByNameFromCallerUnderMandate(${INVOICE},${POOL_KEY},${MANDATE},bytes,uint256)`;
/** Path (b): no mandate, so the request waits for the principal's approval. */
export const PAY_REVIEWED_SIG = `payByNameFromCaller(${INVOICE},${POOL_KEY},address,uint256)`;
/** Names the account's mandate principal on the settlement, once, under the owner's authority. */
export const SET_PRINCIPAL_SIG = "setAccountPrincipal(address)";
export const APPROVE_SIG = "approve(address,uint256)";
export const TRANSFER_SIG = "transfer(address,uint256)";

export const SEL = {
  payUnderMandate: selectorOf(PAY_UNDER_MANDATE_SIG),
  payReviewed: selectorOf(PAY_REVIEWED_SIG),
  setPrincipal: selectorOf(SET_PRINCIPAL_SIG),
  approve: selectorOf(APPROVE_SIG),
  transfer: selectorOf(TRANSFER_SIG),
  executeWithTimeLock: GC.EXECUTE_WITH_TIMELOCK_SELECTOR,
  requestAndApprove: GC.REQUEST_AND_APPROVE_EXECUTION_SELECTOR,
  approveTimeLock: GC.APPROVE_TIMELOCK_EXECUTION_SELECTOR,
  cancelTimeLock: GC.CANCEL_TIMELOCK_EXECUTION_SELECTOR,
  approveMeta: GC.APPROVE_TIMELOCK_EXECUTION_META_SELECTOR,
  cancelMeta: GC.CANCEL_TIMELOCK_EXECUTION_META_SELECTOR,
} as const;

const A = TxAction;

export type FunctionSpec = {
  key: string;
  signature: string;
  operationName: string;
  supported: TxAction[];
  /** Contract the account may call with this selector; resolved at apply time. */
  target: "settlement" | "paymentToken";
};

export const FUNCTIONS: FunctionSpec[] = [
  {
    key: "payUnderMandate",
    signature: PAY_UNDER_MANDATE_SIG,
    operationName: "VOUCH_PAY_UNDER_MANDATE",
    supported: [A.SIGN_META_REQUEST_AND_APPROVE, A.EXECUTE_META_REQUEST_AND_APPROVE],
    target: "settlement",
  },
  {
    key: "payReviewed",
    signature: PAY_REVIEWED_SIG,
    operationName: "VOUCH_PAY_REVIEWED",
    supported: [
      A.EXECUTE_TIME_DELAY_REQUEST,
      A.EXECUTE_TIME_DELAY_APPROVE,
      A.EXECUTE_TIME_DELAY_CANCEL,
      A.SIGN_META_APPROVE,
      A.SIGN_META_CANCEL,
      A.EXECUTE_META_APPROVE,
      A.EXECUTE_META_CANCEL,
    ],
    target: "settlement",
  },
  {
    key: "setPrincipal",
    signature: SET_PRINCIPAL_SIG,
    operationName: "VOUCH_SET_PRINCIPAL",
    supported: [A.SIGN_META_REQUEST_AND_APPROVE, A.EXECUTE_META_REQUEST_AND_APPROVE],
    target: "settlement",
  },
  {
    key: "approve",
    signature: APPROVE_SIG,
    operationName: "VOUCH_TOKEN_APPROVE",
    supported: [A.SIGN_META_REQUEST_AND_APPROVE, A.EXECUTE_META_REQUEST_AND_APPROVE],
    target: "paymentToken",
  },
];

export type Grant = { selector: Hex; actions: TxAction[]; handlers?: Hex[]; needs?: "settlement"; why: string };
export type RoleSpec = { name: string; protected: boolean; wallet?: "buyer" | "sentinel"; maxWallets?: bigint; grants: Grant[] };

/**
 * Grants on top of what BasicAccount installs. The protected roles already hold the controller
 * handler steps (owner: request, approve, cancel and the three signing steps; broadcaster: the
 * three meta execute steps), so only the external selectors are added for them.
 */
export const ROLES: RoleSpec[] = [
  {
    name: "BUYER_AGENT",
    protected: false,
    wallet: "buyer",
    maxWallets: 1n,
    grants: [
      { selector: SEL.requestAndApprove, actions: [A.SIGN_META_REQUEST_AND_APPROVE], why: "sign a one-shot request (path a)" },
      { selector: SEL.executeWithTimeLock, actions: [A.EXECUTE_TIME_DELAY_REQUEST], why: "file a held request (path b)" },
      { selector: SEL.payUnderMandate, actions: [A.SIGN_META_REQUEST_AND_APPROVE], needs: "settlement", why: "pay within the mandate" },
      { selector: SEL.payReviewed, actions: [A.EXECUTE_TIME_DELAY_REQUEST], needs: "settlement", why: "request only; never approve" },
    ],
  },
  {
    name: "VOUCH_SENTINEL",
    protected: false,
    wallet: "sentinel",
    maxWallets: 1n,
    grants: [
      { selector: SEL.cancelTimeLock, actions: [A.EXECUTE_TIME_DELAY_CANCEL], why: "cancel a held payment on-chain" },
      { selector: SEL.cancelMeta, actions: [A.SIGN_META_CANCEL], why: "sign a cancellation for the relayer" },
      {
        selector: SEL.payReviewed,
        actions: [A.EXECUTE_TIME_DELAY_CANCEL, A.SIGN_META_CANCEL],
        needs: "settlement",
        why: "cancel held payments only",
      },
    ],
  },
  {
    name: "OWNER_ROLE",
    protected: true,
    grants: [
      { selector: SEL.approve, actions: [A.SIGN_META_REQUEST_AND_APPROVE], why: "one-time allowance for the settlement" },
      { selector: SEL.setPrincipal, actions: [A.SIGN_META_REQUEST_AND_APPROVE], needs: "settlement", why: "name the principal whose mandates bind this account" },
      {
        selector: SEL.payReviewed,
        actions: [A.EXECUTE_TIME_DELAY_APPROVE, A.EXECUTE_TIME_DELAY_CANCEL, A.SIGN_META_APPROVE, A.SIGN_META_CANCEL],
        needs: "settlement",
        why: "approve or cancel held payments (signed at once, or on-chain after the day)",
      },
    ],
  },
  {
    name: "BROADCASTER_ROLE",
    protected: true,
    grants: [
      { selector: SEL.approve, actions: [A.EXECUTE_META_REQUEST_AND_APPROVE], why: "submit the owner's signed allowance" },
      { selector: SEL.setPrincipal, actions: [A.EXECUTE_META_REQUEST_AND_APPROVE], needs: "settlement", why: "submit the owner's signed principal registration" },
      // Execute step only: no role may sign a transfer, so this lets a refused transfer name the
      // signer that lacks permission (the agent) rather than stopping at the relayer.
      { selector: SEL.transfer, actions: [A.EXECUTE_META_REQUEST_AND_APPROVE], why: "submit only; nobody may sign a transfer" },
      { selector: SEL.payUnderMandate, actions: [A.EXECUTE_META_REQUEST_AND_APPROVE], needs: "settlement", why: "submit the agent's signed payment" },
      { selector: SEL.payReviewed, actions: [A.EXECUTE_META_APPROVE, A.EXECUTE_META_CANCEL], needs: "settlement", why: "submit the principal's signed approval or a cancellation" },
    ],
  },
];

export type PolicyTargets = { settlement?: Address; paymentToken: Address };
