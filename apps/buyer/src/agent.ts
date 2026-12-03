// Buyer agent for buyer.vouchmarket.eth. One purchase, end to end:
//   1. resolve the seller by ENS name and read its agent records live from ENSv2;
//   2. ask its MCP endpoint (ENSIP-26 agent-endpoint[mcp]) for an invoice;
//   3. check the invoice against the seller's own records (token in its ENSIP-31 preference, amount
//      no more than its published price, not paused, the invoice names this seller);
//   4. pay by name from the governed account: within the mandate if the amount fits its cap
//      (path a), otherwise as a held request for the principal to approve (path b);
//   5. collect what was bought, proving payment with the invoice id and the paying account.
//
//   bun apps/buyer/src/agent.ts <seller name> <name to report on>
//
//   MCP_ENDPOINT overrides the seller's record (for a local seller). SETTLEMENT_ADDRESS, else
//   deployments contracts.VouchSettlement. The mandate is read from MANDATE_FILE (demo-pay.ts mandate).

import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { getAddress, type Address, type Hex } from "viem";
import { contractAddress, readDeployments } from "@agentic-markets/ens/deployments";
import { keyDir, loadAccount, publicClient } from "@agentic-markets/ens/env";
import { decodePaymentPreference } from "@agentic-markets/ens/erc7930";
import { readRecords } from "@agentic-markets/ens/read";
import { COIN_TYPE_ETH } from "@agentic-markets/ens/profiles";
import { explorerTx } from "@agentic-markets/governed/blox";
import { DIRECT, payUnderMandate, requestHeldPayment, type Ctx } from "@agentic-markets/governed/pay";
import type { Invoice, Mandate } from "@agentic-markets/witness";

const [sellerName, subject] = process.argv.slice(2);
if (!sellerName || !subject) throw new Error("usage: agent.ts <seller name> <name to report on>");

const pc = publicClient();
const chainId = BigInt(await pc.getChainId());
const say = (s: string) => console.log(`[buyer] ${s}`);

// 1. Resolve the seller.
const rec = await readRecords(pc, sellerName, {
  coinTypes: [COIN_TYPE_ETH],
  texts: ["agent-context", "agent-endpoint[mcp]", "price"],
  datas: ["payment-preference", "vouch-status"],
});
if (!rec.resolver) throw new Error(`${sellerName} has no resolver`);
const status = rec.datas["vouch-status"];
if (status && status !== "0x" && status !== "0x01") throw new Error(`${sellerName} is paused (vouch-status ${status})`);
const endpoint = process.env.MCP_ENDPOINT ?? rec.texts["agent-endpoint[mcp]"];
if (!endpoint) throw new Error(`${sellerName} publishes no agent-endpoint[mcp]`);
const listPrice = rec.texts.price ? BigInt((JSON.parse(rec.texts.price) as { amount: string }).amount) : undefined;
const pref = (rec.datas["payment-preference"] ?? "0x") as Hex;
const accepted = pref === "0x" ? [] : decodePaymentPreference(pref).filter((a) => a.chainId === chainId && a.token);
say(`${sellerName} resolves to ${rec.addresses["60"]} via ${rec.resolver}`);
say(`context: ${rec.texts["agent-context"] ?? "-"}`);
say(`endpoint ${endpoint}; list price ${listPrice ?? "-"}; accepts ${accepted.map((a) => a.token).join(", ") || "any token"}`);

// 2. Ask for an invoice over MCP.
const mcp = new Client({ name: "buyer.vouchmarket.eth", version: "0.1.0" });
await mcp.connect(new StreamableHTTPClientTransport(new URL(endpoint)));
const text = (r: Awaited<ReturnType<typeof mcp.callTool>>) => ((r.content as { type: string; text: string }[])[0]?.text ?? "");
const quoted = JSON.parse(text(await mcp.callTool({ name: "get_invoice", arguments: { name: subject } }))) as {
  seller: string;
  invoiceId: Hex;
  tokenOut: Address;
  amountOut: string;
  poolId: Hex;
  expiresAt: number;
};
say(`invoice ${quoted.invoiceId}: ${quoted.amountOut} of ${quoted.tokenOut}`);

// 3. Check the invoice against what the seller publishes on ENS.
if (quoted.seller !== sellerName) throw new Error(`invoice names ${quoted.seller}, not ${sellerName}`);
if (accepted.length && !accepted.some((a) => a.token!.toLowerCase() === quoted.tokenOut.toLowerCase()))
  throw new Error(`invoice token ${quoted.tokenOut} is not in ${sellerName}'s payment-preference`);
if (listPrice !== undefined && BigInt(quoted.amountOut) > listPrice)
  throw new Error(`invoice asks ${quoted.amountOut}, above the published price ${listPrice}`);
if (quoted.expiresAt < Date.now() / 1000) throw new Error("invoice already expired");
const inv: Invoice = {
  seller: quoted.seller,
  invoiceId: quoted.invoiceId,
  tokenOut: getAddress(quoted.tokenOut),
  amountOut: BigInt(quoted.amountOut),
  poolId: quoted.poolId,
};

// 4. Pay by name from the governed account.
const gov = (await readDeployments()).governed as { account: Address };
const settlementRaw = (process.env.SETTLEMENT_ADDRESS as Address | undefined) ?? (await contractAddress("VouchSettlement"));
if (!settlementRaw) throw new Error("VouchSettlement is not deployed yet");
const ctx: Ctx = { pc, account: getAddress(gov.account), settlement: getAddress(settlementRaw), relayer: await loadAccount("relayer") };
const agent = await loadAccount("buyer");
const saved = await Bun.file(process.env.MANDATE_FILE ?? join(keyDir(), "mandate.json")).json();
const m = saved.mandate as Record<string, string>;
const mandate: Mandate = {
  principal: m.principal as Address,
  agent: m.agent as Address,
  token: m.token as Address,
  perInvoiceCap: BigInt(m.perInvoiceCap!),
  dailyBudget: BigInt(m.dailyBudget!),
  sellerScope: m.sellerScope!,
  expiry: BigInt(m.expiry!),
  salt: m.salt as Hex,
};

if (inv.amountOut > mandate.perInvoiceCap) {
  const held = await requestHeldPayment(ctx, agent, { inv, poolKey: DIRECT, tokenIn: inv.tokenOut, maxAmountIn: inv.amountOut });
  say(`over the mandate's cap (${mandate.perInvoiceCap}): filed as held request ${held.txId} for the principal (${explorerTx(held.hash)})`);
  say(`principal approves with: bun packages/governed/scripts/demo-pay.ts approve ${held.txId}`);
  await mcp.close();
  process.exit(0);
}
const paid = await payUnderMandate(ctx, agent, { inv, poolKey: DIRECT, mandate, mandateSig: saved.sig, maxAmountIn: inv.amountOut });
const outcome = paid.inner[0];
if (outcome?.statusName !== "COMPLETED") throw new Error(`payment refused on-chain: ${outcome?.failure?.message ?? outcome?.statusName} (${paid.hash})`);
say(`paid by name within the mandate: ${explorerTx(paid.hash)}`);

// 5. Collect.
const delivered = await mcp.callTool({ name: "ens_report", arguments: { invoiceId: inv.invoiceId, payer: ctx.account } });
say(`delivered: ${text(delivered)}`);
await mcp.close();
