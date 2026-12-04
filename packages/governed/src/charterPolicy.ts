// The policy each agent treasury runs, as data. configure-treasuries.ts applies it per agent.
// Boundary: CharterSettlement enforces what a trade may be (assets, limits, weights, price band,
// expiry) and holds big trades for the guardian; this account decides who may call it at all.
//
//   agent key   may only sign trade and requestTrade on the settlement. No transfer, no approve.
//   sponsor     (the account owner) signs the one-time charter adoption and token allowances; it
//               holds no grant that moves funds. The allowance grants are for setup only: once the
//               settlement holds its allowances, sealing removes them, so nobody can revoke the
//               settlement's allowance or approve another spender under this policy.
//               Limitation: Bloxchain role-config batches support only one-shot meta approval, with
//               no time-delay path, so the sponsor, as owner, could re-grant itself approve or
//               transfer in one signed transaction. It is public (RoleConfig events) but immediate.
//   relayer     (broadcaster) submits signed requests and pays gas; signs nothing.

import { GUARD_CONTROLLER_FUNCTION_SELECTORS as GC, TxAction } from "@bloxchain/sdk";
import { CHARTER_TUPLE } from "@agentic-markets/abis";
import type { Hex } from "viem";
import { selectorOf } from "./blox.ts";

const charterTypes = CHARTER_TUPLE.replace(/ [a-zA-Z]+(?=[,)])/g, "");

export const TRADE_SIG = "trade(address,bool,uint256,uint256)";
export const REQUEST_TRADE_SIG = "requestTrade(address,bool,uint128,uint128)";
export const ADOPT_CHARTER_SIG = `adoptCharter(${charterTypes})`;
export const APPROVE_SIG = "approve(address,uint256)";
export const TRANSFER_SIG = "transfer(address,uint256)";

export const CSEL = {
  trade: selectorOf(TRADE_SIG),
  requestTrade: selectorOf(REQUEST_TRADE_SIG),
  adoptCharter: selectorOf(ADOPT_CHARTER_SIG),
  approve: selectorOf(APPROVE_SIG),
  transfer: selectorOf(TRANSFER_SIG),
  requestAndApprove: GC.REQUEST_AND_APPROVE_EXECUTION_SELECTOR,
} as const;

const A = TxAction;
const ONE_SHOT = [A.SIGN_META_REQUEST_AND_APPROVE, A.EXECUTE_META_REQUEST_AND_APPROVE];

export type CharterFunction = {
  key: keyof typeof CSEL;
  signature: string;
  operationName: string;
  supported: TxAction[];
  /** settlement: the CharterSettlement; tokens: the quote token and every charter asset. */
  target: "settlement" | "tokens";
};

export const CHARTER_FUNCTIONS: CharterFunction[] = [
  { key: "trade", signature: TRADE_SIG, operationName: "CHARTER_TRADE", supported: ONE_SHOT, target: "settlement" },
  { key: "requestTrade", signature: REQUEST_TRADE_SIG, operationName: "CHARTER_REQUEST_TRADE", supported: ONE_SHOT, target: "settlement" },
  { key: "adoptCharter", signature: ADOPT_CHARTER_SIG, operationName: "CHARTER_ADOPT", supported: ONE_SHOT, target: "settlement" },
  { key: "approve", signature: APPROVE_SIG, operationName: "VOUCH_TOKEN_APPROVE", supported: ONE_SHOT, target: "tokens" },
];

/** setupOnly: removed by sealing once the setup that needed it is done. */
export type CharterGrant = { selector: Hex; actions: TxAction[]; why: string; setupOnly?: true };
export type CharterRole = { name: string; protected: boolean; wallet?: "agent"; grants: CharterGrant[] };

export const CHARTER_ROLES: CharterRole[] = [
  {
    name: "TRADER_AGENT",
    protected: false,
    wallet: "agent",
    grants: [
      { selector: CSEL.requestAndApprove, actions: [A.SIGN_META_REQUEST_AND_APPROVE], why: "sign one-shot requests" },
      { selector: CSEL.trade, actions: [A.SIGN_META_REQUEST_AND_APPROVE], why: "trade inside the automatic limit (path a)" },
      { selector: CSEL.requestTrade, actions: [A.SIGN_META_REQUEST_AND_APPROVE], why: "file a big trade for the guardian (path b)" },
    ],
  },
  {
    name: "OWNER_ROLE",
    protected: true,
    grants: [
      { selector: CSEL.adoptCharter, actions: [A.SIGN_META_REQUEST_AND_APPROVE], why: "adopt the charter, once" },
      { selector: CSEL.approve, actions: [A.SIGN_META_REQUEST_AND_APPROVE], why: "let the settlement move the treasury's tokens", setupOnly: true },
    ],
  },
  {
    name: "BROADCASTER_ROLE",
    protected: true,
    grants: [
      { selector: CSEL.trade, actions: [A.EXECUTE_META_REQUEST_AND_APPROVE], why: "submit the agent's signed trade" },
      { selector: CSEL.requestTrade, actions: [A.EXECUTE_META_REQUEST_AND_APPROVE], why: "submit the agent's signed held request" },
      { selector: CSEL.adoptCharter, actions: [A.EXECUTE_META_REQUEST_AND_APPROVE], why: "submit the sponsor's signed charter" },
      // Kept after sealing, like transfer: a refused allowance then names the signer that lacks permission.
      { selector: CSEL.approve, actions: [A.EXECUTE_META_REQUEST_AND_APPROVE], why: "submit the sponsor's signed allowance" },
      // Execute step only: nobody may sign a transfer, so a refused withdrawal names the signer
      // that lacks permission (the sponsor or the agent) rather than stopping at the relayer.
      { selector: CSEL.transfer, actions: [A.EXECUTE_META_REQUEST_AND_APPROVE], why: "submit only; nobody may sign a transfer" },
    ],
  },
];

/** The policy after sealing: every setup-only grant removed. */
export const SEALED_CHARTER_ROLES: CharterRole[] = CHARTER_ROLES.map((r) => ({ ...r, grants: r.grants.filter((g) => !g.setupOnly) }));

/** The grants sealing removes, by role. */
export const SETUP_ONLY_GRANTS = CHARTER_ROLES.flatMap((r) => r.grants.filter((g) => g.setupOnly).map((g) => ({ role: r.name, ...g })));
