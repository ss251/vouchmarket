import {
  hashStruct,
  hashTypedData,
  type Account,
  type Address,
  type Hex,
  type TypedDataDefinition,
} from "viem";
import { permit2Address } from "@agentic-markets/abis";

/**
 * The invoice a buyer agent pays with `VouchSettlement.payByName`, signed as a Permit2 witness.
 * Types follow spec/2026-12-03-c1-contract-interfaces.md (C1's VouchSettlement is the source of
 * truth): the seller is a dotted ENS name, never an address.
 */
export type Invoice = {
  /** Normalised dotted ENS name, for example `seller.vouchmarket.eth`. */
  seller: string;
  invoiceId: Hex;
  tokenOut: Address;
  amountOut: bigint;
  /** v4 PoolId of the VouchHook pool, or zero for a direct payment in `tokenOut`. */
  poolId: Hex;
};

export const INVOICE_TYPES = {
  Invoice: [
    { name: "seller", type: "string" },
    { name: "invoiceId", type: "bytes32" },
    { name: "tokenOut", type: "address" },
    { name: "amountOut", type: "uint256" },
    { name: "poolId", type: "bytes32" },
  ],
} as const;

/** Exactly the string VouchSettlement passes to Permit2 (`WITNESS_TYPE_STRING()`). */
export const INVOICE_WITNESS_TYPE_STRING =
  "Invoice witness)Invoice(string seller,bytes32 invoiceId,address tokenOut,uint256 amountOut,bytes32 poolId)TokenPermissions(address token,uint256 amount)";

export const PERMIT_WITNESS_TYPES = {
  PermitWitnessTransferFrom: [
    { name: "permitted", type: "TokenPermissions" },
    { name: "spender", type: "address" },
    { name: "nonce", type: "uint256" },
    { name: "deadline", type: "uint256" },
    { name: "witness", type: "Invoice" },
  ],
  TokenPermissions: [
    { name: "token", type: "address" },
    { name: "amount", type: "uint256" },
  ],
  ...INVOICE_TYPES,
} as const;

export type InvoicePermit = {
  /** Token the buyer pays with, and the most the payment may pull (quote plus slippage). */
  permitted: { token: Address; amount: bigint };
  /** VouchSettlement. */
  spender: Address;
  /** Permit2 unordered nonce; use `randomPermit2Nonce()`. */
  nonce: bigint;
  deadline: bigint;
  witness: Invoice;
};

export function permit2Domain(chainId: number, verifyingContract: Address = permit2Address) {
  return { name: "Permit2", chainId, verifyingContract } as const;
}

/** The EIP-712 struct hash of an invoice; equals VouchSettlement.hashInvoice(inv). */
export function hashInvoice(inv: Invoice): Hex {
  return hashStruct({ data: inv, primaryType: "Invoice", types: INVOICE_TYPES });
}

export function invoicePermitTypedData(permit: InvoicePermit, chainId: number) {
  return {
    domain: permit2Domain(chainId),
    types: PERMIT_WITNESS_TYPES,
    primaryType: "PermitWitnessTransferFrom",
    message: permit,
  } as const satisfies TypedDataDefinition<typeof PERMIT_WITNESS_TYPES, "PermitWitnessTransferFrom">;
}

/** The digest Permit2 recovers the buyer from. */
export function invoicePermitDigest(permit: InvoicePermit, chainId: number): Hex {
  return hashTypedData(invoicePermitTypedData(permit, chainId));
}

/** Signs the permit with a local account (the buyer agent's key). */
export async function signInvoicePermit(account: Account, permit: InvoicePermit, chainId: number): Promise<Hex> {
  if (!account.signTypedData) throw new Error("account cannot sign typed data");
  return account.signTypedData(invoicePermitTypedData(permit, chainId));
}

/**
 * A random Permit2 unordered nonce. Permit2 tracks nonces as bits in 256-bit words, so a random
 * 248-bit value avoids collisions without reading `nonceBitmap` first.
 */
export function randomPermit2Nonce(): bigint {
  const bytes = crypto.getRandomValues(new Uint8Array(31));
  return BigInt(`0x${Buffer.from(bytes).toString("hex")}`);
}

/** Struct shape VouchSettlement.payByName expects for its `permit` argument. */
export function permitArg(permit: InvoicePermit) {
  return {
    permitted: permit.permitted,
    nonce: permit.nonce,
    deadline: permit.deadline,
  };
}
