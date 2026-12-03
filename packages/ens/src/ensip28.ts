// ENSIP-28 (ENS Name Owned Accounts): a name lists accounts per chain as data records, and each
// listed account proves consent with an EIP-712 signature stored beside the listing.

import { encodeAbiParameters, hashTypedData, type Account, type Address, type Hex } from "viem";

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

/** The listed account signs its consent (an EOA here; contract accounts need ERC-1271). */
export async function signConsent(account: Account, c: Consent, recordsChainId: number): Promise<Hex> {
  if (!account.signTypedData) throw new Error("account cannot sign typed data");
  if (account.address.toLowerCase() !== c.account.toLowerCase()) throw new Error("only the listed account can consent");
  return account.signTypedData(consentTypedData(c, recordsChainId));
}
