import { hashTypedData, type Account, type Address, type Hex, type TypedDataDefinition } from "viem";

/**
 * The spending mandate a principal signs once for its buyer agent
 * (`VouchSettlement.payByNameUnderMandate`). Types follow spec/2026-12-03-c1-contract-interfaces.md.
 */
export type Mandate = {
  principal: Address;
  agent: Address;
  /**
   * Whose tokens pay, signed so a mandate cannot switch its funding source: the principal for
   * payByNameUnderMandate, the agent (a smart account) for payByNameFromCallerUnderMandate.
   */
  payer: Address;
  /** Token the payments are funded with; amounts below are in its units. */
  token: Address;
  perInvoiceCap: bigint;
  dailyBudget: bigint;
  /** `""` allows any seller; `"vouchmarket.eth"` allows that name and names below it. */
  sellerScope: string;
  expiry: bigint;
  salt: Hex;
};

export const MANDATE_TYPES = {
  Mandate: [
    { name: "principal", type: "address" },
    { name: "agent", type: "address" },
    { name: "payer", type: "address" },
    { name: "token", type: "address" },
    { name: "perInvoiceCap", type: "uint256" },
    { name: "dailyBudget", type: "uint256" },
    { name: "sellerScope", type: "string" },
    { name: "expiry", type: "uint64" },
    { name: "salt", type: "bytes32" },
  ],
} as const;

export function settlementDomain(chainId: number, settlement: Address) {
  return { name: "VouchSettlement", version: "1", chainId, verifyingContract: settlement } as const;
}

export function mandateTypedData(m: Mandate, chainId: number, settlement: Address) {
  return {
    domain: settlementDomain(chainId, settlement),
    types: MANDATE_TYPES,
    primaryType: "Mandate",
    message: m,
  } as const satisfies TypedDataDefinition<typeof MANDATE_TYPES, "Mandate">;
}

/** The EIP-712 digest; equals VouchSettlement.hashMandate(m) and keys `mandateSpent`. */
export function mandateDigest(m: Mandate, chainId: number, settlement: Address): Hex {
  return hashTypedData(mandateTypedData(m, chainId, settlement));
}

export async function signMandate(account: Account, m: Mandate, chainId: number, settlement: Address): Promise<Hex> {
  if (!account.signTypedData) throw new Error("account cannot sign typed data");
  if (account.address.toLowerCase() !== m.principal.toLowerCase())
    throw new Error("only the mandate's principal may sign it");
  return account.signTypedData(mandateTypedData(m, chainId, settlement));
}
