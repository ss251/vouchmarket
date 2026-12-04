// ENSIP-28 (ENS Name Owned Accounts): a name lists accounts per chain as data records, and each
// listed account proves consent with an EIP-712 signature stored beside the listing.

import { decodeAbiParameters, encodeAbiParameters, getAddress, hashTypedData, recoverTypedDataAddress, type Account, type Address, type Hex } from "viem";

export const CONSENT_DOMAIN_NAME = "ENS Name Owned Accounts";

export const CONSENT_TYPES = {
  Consent: [
    { name: "node", type: "bytes32" },
    { name: "accountChainId", type: "uint256" },
    { name: "account", type: "address" },
    { name: "expiresAt", type: "uint256" },
  ],
} as const;

export type Consent = { node: Hex; accountChainId: bigint; account: Address; expiresAt: bigint };

/** `accounts[<chain-id>]`: the listing key. */
export const accountsKey = (chainId: bigint | number) => `accounts[${BigInt(chainId).toString()}]`;
/** `accounts[<chain-id>][<account>]`: the proof key, account in lowercase hex. */
export const proofKey = (chainId: bigint | number, account: Address) => `${accountsKey(chainId)}[${account.toLowerCase()}]`;

export function consentTypedData(c: Consent, recordsChainId: number) {
  return {
    domain: { name: CONSENT_DOMAIN_NAME, version: "1", chainId: recordsChainId },
    types: CONSENT_TYPES,
    primaryType: "Consent",
    message: c,
  } as const;
}

export const consentDigest = (c: Consent, recordsChainId: number): Hex => hashTypedData(consentTypedData(c, recordsChainId));

/** The listing value: `abi.encode(address, address, ...)`. */
export function encodeAccounts(accounts: Address[]): Hex {
  return encodeAbiParameters(accounts.map(() => ({ type: "address" })), accounts);
}

/** The proof value: `abi.encode(uint256 expiresAt, bytes signature)`. */
export function encodeProof(expiresAt: bigint, signature: Hex): Hex {
  return encodeAbiParameters([{ type: "uint256" }, { type: "bytes" }], [expiresAt, signature]);
}

/** The listing value back to its accounts: one 32-byte word per address. */
export function decodeAccounts(value: Hex): Address[] {
  const hex = value.slice(2);
  if (hex.length === 0 || hex.length % 64 !== 0) throw new Error("an accounts listing is a whole number of 32-byte words");
  return decodeAbiParameters(Array.from({ length: hex.length / 64 }, () => ({ type: "address" as const })), value).map((a) => getAddress(a as Address));
}

export function decodeProof(value: Hex): { expiresAt: bigint; signature: Hex } {
  const [expiresAt, signature] = decodeAbiParameters([{ type: "uint256" }, { type: "bytes" }], value);
  return { expiresAt, signature };
}

export type ConsentCheck = { account: Address; ok: true; expiresAt: bigint } | { account: Address; ok: false; reason: string };

/** Whether a listed EOA consented to the name: its proof recovers to it, for this node and chain, and has not expired. */
export async function checkConsent(o: { node: Hex; accountChainId: bigint; account: Address; proof: Hex | undefined; recordsChainId: number; nowSeconds: bigint }): Promise<ConsentCheck> {
  if (!o.proof || o.proof === "0x") return { account: o.account, ok: false, reason: "no consent proof" };
  let p: { expiresAt: bigint; signature: Hex };
  try {
    p = decodeProof(o.proof);
  } catch {
    return { account: o.account, ok: false, reason: "an unreadable consent proof" };
  }
  if (p.expiresAt !== 0n && p.expiresAt <= o.nowSeconds) return { account: o.account, ok: false, reason: "consent expired" };
  const c: Consent = { node: o.node, accountChainId: o.accountChainId, account: o.account, expiresAt: p.expiresAt };
  try {
    const signer = await recoverTypedDataAddress({ ...consentTypedData(c, o.recordsChainId), signature: p.signature });
    return getAddress(signer) === getAddress(o.account) ? { account: o.account, ok: true, expiresAt: p.expiresAt } : { account: o.account, ok: false, reason: "the proof was not signed by the account" };
  } catch {
    return { account: o.account, ok: false, reason: "an invalid signature" };
  }
}

/** The listed account signs its consent (an EOA here; contract accounts need ERC-1271). */
export async function signConsent(account: Account, c: Consent, recordsChainId: number): Promise<Hex> {
  if (!account.signTypedData) throw new Error("account cannot sign typed data");
  if (account.address.toLowerCase() !== c.account.toLowerCase()) throw new Error("only the listed account can consent");
  return account.signTypedData(consentTypedData(c, recordsChainId));
}
