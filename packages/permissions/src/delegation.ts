// ERC-7710 delegations as the Delegation Framework encodes them, with viem only, so the dashboard
// can use this file without the MetaMask SDK. test/delegation.test.ts checks every encoder here
// against @metamask/smart-accounts-kit, and the fork test checks the hash against the
// DelegationManager itself.

import { decodeAbiParameters, encodeAbiParameters, encodeFunctionData, getAddress, hashStruct, hashTypedData, type Address, type Hex } from "viem";

export interface Caveat {
  enforcer: Address;
  terms: Hex;
  args: Hex;
}

export interface Delegation {
  delegate: Address;
  delegator: Address;
  authority: Hex;
  caveats: Caveat[];
  salt: bigint;
  signature: Hex;
}

/** The authority of a delegation that is not a re-delegation. */
export const ROOT_AUTHORITY: Hex = "0xffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff";

const caveatTuple = {
  type: "tuple",
  components: [
    { name: "enforcer", type: "address" },
    { name: "terms", type: "bytes" },
    { name: "args", type: "bytes" },
  ],
} as const;

export const delegationTuple = {
  type: "tuple",
  components: [
    { name: "delegate", type: "address" },
    { name: "delegator", type: "address" },
    { name: "authority", type: "bytes32" },
    { name: "caveats", type: "tuple[]", components: caveatTuple.components },
    { name: "salt", type: "uint256" },
    { name: "signature", type: "bytes" },
  ],
} as const;

const delegationArray = [{ ...delegationTuple, type: "tuple[]" }] as const;

/** A permission context is the ABI encoding of the delegation chain, leaf first. */
export function decodeContext(context: Hex): Delegation[] {
  const [chain] = decodeAbiParameters(delegationArray, context);
  return chain.map((d) => ({
    delegate: getAddress(d.delegate),
    delegator: getAddress(d.delegator),
    authority: d.authority,
    caveats: d.caveats.map((c) => ({ enforcer: getAddress(c.enforcer), terms: c.terms, args: c.args })),
    salt: d.salt,
    signature: d.signature,
  }));
}

export function encodeContext(chain: readonly Delegation[]): Hex {
  return encodeAbiParameters(delegationArray, [chain.map((d) => ({ ...d, caveats: d.caveats.map((c) => ({ ...c })) }))]);
}

export const DELEGATION_TYPES = {
  Delegation: [
    { name: "delegate", type: "address" },
    { name: "delegator", type: "address" },
    { name: "authority", type: "bytes32" },
    { name: "caveats", type: "Caveat[]" },
    { name: "salt", type: "uint256" },
  ],
  Caveat: [
    { name: "enforcer", type: "address" },
    { name: "terms", type: "bytes" },
  ],
} as const;

const structOf = (d: Omit<Delegation, "signature">) => ({
  delegate: d.delegate,
  delegator: d.delegator,
  authority: d.authority,
  caveats: d.caveats.map((c) => ({ enforcer: c.enforcer, terms: c.terms })),
  salt: d.salt,
});

/** The delegation hash the DelegationManager keys its state by (`getDelegationHash`). */
export function hashDelegation(d: Omit<Delegation, "signature">): Hex {
  return hashStruct({ data: structOf(d), primaryType: "Delegation", types: DELEGATION_TYPES });
}

/** The EIP-712 typed data a delegator signs. */
export function delegationTypedData(d: Omit<Delegation, "signature">, chainId: number, delegationManager: Address) {
  return {
    domain: { name: "DelegationManager", version: "1", chainId, verifyingContract: delegationManager },
    types: DELEGATION_TYPES,
    primaryType: "Delegation" as const,
    message: structOf(d),
  };
}

/** The digest the delegator's ERC-1271 `isValidSignature` is asked about. */
export function delegationDigest(d: Omit<Delegation, "signature">, chainId: number, delegationManager: Address): Hex {
  return hashTypedData(delegationTypedData(d, chainId, delegationManager));
}

export const delegationManagerAbi = [
  { type: "function", name: "redeemDelegations", stateMutability: "nonpayable", inputs: [{ name: "_permissionContexts", type: "bytes[]" }, { name: "_modes", type: "bytes32[]" }, { name: "_executionCallDatas", type: "bytes[]" }], outputs: [] },
  { type: "function", name: "disableDelegation", stateMutability: "nonpayable", inputs: [{ ...delegationTuple, name: "_delegation" }], outputs: [] },
  { type: "function", name: "disabledDelegations", stateMutability: "view", inputs: [{ name: "delegationHash", type: "bytes32" }], outputs: [{ type: "bool" }] },
  { type: "function", name: "getDelegationHash", stateMutability: "pure", inputs: [{ ...delegationTuple, name: "_input" }], outputs: [{ type: "bytes32" }] },
  { type: "event", name: "RedeemedDelegation", inputs: [{ name: "rootDelegator", type: "address", indexed: true }, { name: "redeemer", type: "address", indexed: true }, { ...delegationTuple, name: "delegation", indexed: false }] },
  { type: "event", name: "DisabledDelegation", inputs: [{ name: "delegationHash", type: "bytes32", indexed: true }, { name: "delegator", type: "address", indexed: true }, { name: "delegate", type: "address", indexed: true }, { ...delegationTuple, name: "delegation", indexed: false }] },
  { type: "error", name: "CannotUseADisabledDelegation", inputs: [] },
  { type: "error", name: "InvalidDelegate", inputs: [] },
  { type: "error", name: "InvalidDelegator", inputs: [] },
  { type: "error", name: "InvalidERC1271Signature", inputs: [] },
] as const;

/** The principal's own revocation: `disableDelegation`, which only the delegator itself may send. */
export function disableDelegationCalldata(d: Delegation): Hex {
  return encodeFunctionData({ abi: delegationManagerAbi, functionName: "disableDelegation", args: [{ ...d, caveats: d.caveats.map((c) => ({ ...c })) }] });
}

export const erc1271Abi = [
  { type: "function", name: "isValidSignature", stateMutability: "view", inputs: [{ name: "_hash", type: "bytes32" }, { name: "_signature", type: "bytes" }], outputs: [{ type: "bytes4" }] },
] as const;

export const ERC1271_MAGIC: Hex = "0x1626ba7e";
