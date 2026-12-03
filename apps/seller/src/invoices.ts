// Invoices this seller issues, and the check that one was paid by name to this seller.

import { vouchSettlementAbi } from "@agentic-markets/abis";
import { nodeOf } from "@agentic-markets/ens/names";
import { getAddress, keccak256, toHex, zeroHash, type Address, type Hex, type PublicClient } from "viem";

export type IssuedInvoice = {
  seller: string;
  invoiceId: Hex;
  tokenOut: Address;
  amountOut: string;
  poolId: Hex;
  /** Unix seconds after which the seller no longer honours this invoice. */
  expiresAt: number;
  /** What the invoice buys. */
  item: { tool: string; args: Record<string, unknown> };
  /** How to pay: the settlement and the functions that accept this invoice. */
  payWith: { chainId: number; settlement: Address | null; functions: string[] };
};

const TTL_SECONDS = 15 * 60;

export class InvoiceBook {
  private readonly issued = new Map<Hex, IssuedInvoice>();
  constructor(
    private readonly seller: string,
    private readonly chainId: number,
    private readonly settlement: Address | null,
  ) {}

  issue(tokenOut: Address, amountOut: bigint, item: IssuedInvoice["item"]): IssuedInvoice {
    const invoiceId = keccak256(toHex(`${this.seller}/${crypto.randomUUID()}`));
    const inv: IssuedInvoice = {
      seller: this.seller,
      invoiceId,
      tokenOut: getAddress(tokenOut),
      amountOut: amountOut.toString(),
      poolId: zeroHash,
      expiresAt: Math.floor(Date.now() / 1000) + TTL_SECONDS,
      item,
      payWith: {
        chainId: this.chainId,
        settlement: this.settlement,
        functions: ["payByName", "payByNameUnderMandate", "payByNameFromCaller", "payByNameFromCallerUnderMandate"],
      },
    };
    this.issued.set(invoiceId, inv);
    return inv;
  }

  get(invoiceId: Hex): IssuedInvoice | undefined {
    return this.issued.get(invoiceId);
  }
}

export type PaymentCheck = { paid: true; tx: Hex; payee: Address } | { paid: false; reason: string };

/**
 * True when VouchSettlement recorded `invoiceId` as settled for `payer` and a PaidByName event shows
 * at least the invoiced amount of the invoiced token reaching the seller's name.
 */
export async function checkPaid(pc: PublicClient, settlement: Address | null, inv: IssuedInvoice, payer: Address): Promise<PaymentCheck> {
  if (!settlement) return { paid: false, reason: "this seller has no settlement configured yet" };
  const settled = await pc.readContract({
    address: settlement,
    abi: vouchSettlementAbi,
    functionName: "settledInvoices",
    args: [payer, inv.invoiceId],
  });
  if (!settled) return { paid: false, reason: "no settlement recorded for this payer and invoice" };
  const latest = await pc.getBlockNumber();
  const logs = await pc.getContractEvents({
    address: settlement,
    abi: vouchSettlementAbi,
    eventName: "PaidByName",
    args: { node: nodeOf(inv.seller), payer },
    fromBlock: latest > 5_000n ? latest - 5_000n : 0n,
    toBlock: latest,
  });
  const match = logs.find(
    (l) =>
      l.args.invoiceId === inv.invoiceId &&
      l.args.tokenOut?.toLowerCase() === inv.tokenOut.toLowerCase() &&
      (l.args.amountOut ?? 0n) >= BigInt(inv.amountOut),
  );
  if (!match) return { paid: false, reason: "settled, but no matching PaidByName event in the last 5000 blocks" };
  return { paid: true, tx: match.transactionHash, payee: match.args.resolvedPayee! };
}
