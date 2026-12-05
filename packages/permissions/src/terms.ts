// What a granted permission allows, read from its caveats rather than from what the wallet says it
// granted: the caveats are what the DelegationManager enforces. A MetaMask ERC-20 allowance or
// periodic permission is an ERC20PeriodTransferEnforcer caveat (an allowance is one endless
// period), ValueLte(0), the delegator's NonceEnforcer nonce, and, for an expiry rule, a
// TimestampEnforcer caveat. Any other caveat can only narrow the grant, so the cap and expiry read
// here are upper bounds of what the session account can do.

import { getAddress, hexToBigInt, maxUint256, slice, size, type Address, type Hex } from "viem";
import type { Caveat } from "./delegation.ts";
import { ENFORCERS } from "./sepolia.ts";

export interface GrantTerms {
  /** "allowance": one total cap; "periodic": the cap renews every period. */
  kind: "allowance" | "periodic";
  token: Address;
  /** Raw token units: the total for an allowance, per period for a periodic grant. */
  amount: bigint;
  /** Seconds per period; null for an allowance. */
  periodSeconds: number | null;
  /** Unix seconds from which transfers may start. */
  startTime: number;
  /** Unix seconds after which the delegation no longer redeems; null when it has no expiry. */
  expiry: number | null;
  /** Only these accounts may redeem, when the grant names them. */
  redeemers: Address[] | null;
  /** The delegator's NonceEnforcer nonce; bumping it revokes every grant signed under it. */
  nonce: bigint | null;
  /** Caveats this code does not interpret; each can only restrict the grant further. */
  otherEnforcers: Address[];
}

export class GrantTermsError extends Error {}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** Reads the grant from a delegation's caveats, or throws GrantTermsError when it is not an ERC-20 grant. */
export function decodeGrantTerms(caveats: readonly Caveat[], enforcers: Record<keyof typeof ENFORCERS, Address> = ENFORCERS): GrantTerms {
  const of = (name: keyof typeof ENFORCERS) => caveats.filter((c) => same(c.enforcer, enforcers[name]));
  const period = of("ERC20PeriodTransferEnforcer");
  if (period.length !== 1) throw new GrantTermsError("The permission is not an ERC-20 allowance or periodic grant: it needs exactly one ERC20PeriodTransferEnforcer caveat.");
  const terms = period[0]!.terms;
  if (size(terms) !== 116) throw new GrantTermsError("The ERC20PeriodTransferEnforcer terms must be 116 bytes.");
  const token = getAddress(slice(terms, 0, 20));
  const amount = hexToBigInt(slice(terms, 20, 52));
  const duration = hexToBigInt(slice(terms, 52, 84));
  const start = hexToBigInt(slice(terms, 84, 116));
  if (amount === 0n) throw new GrantTermsError("The permission allows no tokens.");

  const value = of("ValueLteEnforcer");
  if (value.length === 0 || value.some((c) => size(c.terms) !== 32 || hexToBigInt(c.terms) !== 0n)) {
    throw new GrantTermsError("The permission must carry ValueLte(0), so it can never move ETH.");
  }

  let expiry: number | null = null;
  let after = 0;
  for (const c of of("TimestampEnforcer")) {
    if (size(c.terms) !== 32) throw new GrantTermsError("TimestampEnforcer terms must be 32 bytes.");
    const a = Number(hexToBigInt(slice(c.terms, 0, 16)));
    const b = Number(hexToBigInt(slice(c.terms, 16, 32)));
    after = Math.max(after, a);
    if (b !== 0) expiry = expiry === null ? b : Math.min(expiry, b);
  }

  let redeemers: Address[] | null = null;
  for (const c of of("RedeemerEnforcer")) {
    const n = size(c.terms) / 20;
    const list = Array.from({ length: n }, (_, i) => getAddress(slice(c.terms, i * 20, i * 20 + 20)));
    redeemers = redeemers === null ? list : redeemers.filter((r) => list.some((l) => same(l, r)));
  }

  const nonces = of("NonceEnforcer");
  const nonce = nonces.length > 0 && size(nonces[0]!.terms) === 32 ? hexToBigInt(nonces[0]!.terms) : null;

  const known = Object.values(enforcers).map((a) => a.toLowerCase());
  return {
    kind: duration === maxUint256 ? "allowance" : "periodic",
    token,
    amount,
    periodSeconds: duration === maxUint256 ? null : Number(duration),
    startTime: Math.max(Number(start), after),
    expiry,
    redeemers,
    nonce,
    otherEnforcers: caveats.map((c) => c.enforcer).filter((e) => !known.includes(e.toLowerCase())),
  };
}

/** The ERC20PeriodTransferEnforcer caveat's terms, which its `getAvailableAmount` view takes. */
export function periodTerms(caveats: readonly Caveat[], enforcer: Address = ENFORCERS.ERC20PeriodTransferEnforcer): Hex {
  const c = caveats.find((x) => same(x.enforcer, enforcer));
  if (!c) throw new GrantTermsError("No ERC20PeriodTransferEnforcer caveat.");
  return c.terms;
}

export const periodEnforcerAbi = [
  { type: "function", name: "getAvailableAmount", stateMutability: "view", inputs: [{ name: "_delegationHash", type: "bytes32" }, { name: "_delegationManager", type: "address" }, { name: "_terms", type: "bytes" }], outputs: [{ name: "availableAmount_", type: "uint256" }, { name: "isNewPeriod_", type: "bool" }, { name: "currentPeriod_", type: "uint256" }] },
] as const;

export const nonceEnforcerAbi = [
  { type: "function", name: "currentNonce", stateMutability: "view", inputs: [{ name: "delegationManager", type: "address" }, { name: "delegator", type: "address" }], outputs: [{ type: "uint256" }] },
] as const;
