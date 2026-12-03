// Seller agent endpoint for seller.vouchmarket.eth. It sells an ENS record report per request.
//
//   POST /api/mcp     MCP (streamable HTTP, stateless). Tools: get_invoice (free), ens_report (paid).
//   GET  /api/report  Plain HTTP. Unpaid: 402 with the invoice as JSON. Paid: 200 with the report.
//                     Proof of payment: headers `X-Vouch-Invoice: <invoiceId>` and `X-Vouch-Payer: <address>`.
//
// Price and accepted token come from the seller's own ENS records (`price`, `payment-preference`),
// read on every quote, so a change by pricing.vouchmarket.eth applies at once. Payment is checked
// against VouchSettlement: the invoice is settled for the payer and a PaidByName event reached this
// seller's name. This is the pay-with-any-token pattern with a 402 answer; it does not claim to be
// an x402 or MPP implementation.
//
//   SELLER_NAME (default seller.vouchmarket.eth)  PORT (default 8787)
//   SETTLEMENT_ADDRESS, else deployments contracts.VouchSettlement

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { getAddress, isAddress, isHex, type Address, type Hex } from "viem";
import { z } from "zod";
import { ensTestUsdcAddress } from "@agentic-markets/abis";
import { contractAddress } from "@agentic-markets/ens/deployments";
import { publicClient } from "@agentic-markets/ens/env";
import { decodePaymentPreference, preferredAssetOn } from "@agentic-markets/ens/erc7930";
import { readRecords } from "@agentic-markets/ens/read";
import { COIN_TYPE_ETH } from "@agentic-markets/ens/profiles";
import { InvoiceBook, checkPaid, type IssuedInvoice } from "./invoices.ts";

const SELLER = process.env.SELLER_NAME ?? "seller.vouchmarket.eth";
const PORT = Number(process.env.PORT ?? 8787);
const pc = publicClient();
const chainId = await pc.getChainId();
const settlementRaw = (process.env.SETTLEMENT_ADDRESS as Address | undefined) ?? (await contractAddress("VouchSettlement"));
const settlement = settlementRaw ? getAddress(settlementRaw) : null;
const book = new InvoiceBook(SELLER, chainId, settlement);

/** The seller's live terms, from its own ENS records. */
async function terms(): Promise<{ tokenOut: Address; amountOut: bigint; paused: boolean }> {
  const r = await readRecords(pc, SELLER, { coinTypes: [], texts: ["price"], datas: ["payment-preference", "vouch-status"] });
  const pref = r.datas["payment-preference"] as Hex | undefined;
  const asset = pref && pref !== "0x" ? preferredAssetOn(decodePaymentPreference(pref), BigInt(chainId)) : undefined;
  if (!r.texts.price) throw new Error(`${SELLER} publishes no price record`);
  const price = JSON.parse(r.texts.price) as { amount: string };
  const status = r.datas["vouch-status"];
  return {
    tokenOut: getAddress(asset?.token ?? ensTestUsdcAddress),
    amountOut: BigInt(price.amount),
    paused: Boolean(status && status !== "0x" && status !== "0x01"),
  };
}

async function quote(name: string): Promise<IssuedInvoice> {
  const t = await terms();
  if (t.paused) throw new Error(`${SELLER} is paused by its sentinel`);
  return book.issue(t.tokenOut, t.amountOut, { tool: "ens_report", args: { name } });
}

/** What the buyer pays for: the name's resolver and core records, read live from ENSv2. */
async function report(name: string) {
  const r = await readRecords(pc, name, {
    coinTypes: [COIN_TYPE_ETH],
    texts: ["description", "url", "agent-context", "agent-endpoint[mcp]", "price"],
    datas: ["payment-preference", "vouch-status"],
  });
  return { name, resolver: r.resolver, address: r.addresses["60"] || null, texts: r.texts, datas: r.datas, readAt: new Date().toISOString() };
}

type Proof = { invoiceId: Hex; payer: Address };
async function paidReport(proof: Proof) {
  const inv = book.get(proof.invoiceId);
  if (!inv) return { ok: false as const, status: 404, body: { error: "unknown invoice" } };
  if (inv.expiresAt < Date.now() / 1000) return { ok: false as const, status: 410, body: { error: "invoice expired", invoice: inv } };
  const check = await checkPaid(pc, settlement, inv, proof.payer);
  if (!check.paid) return { ok: false as const, status: 402, body: { error: check.reason, invoice: inv } };
  return { ok: true as const, status: 200, body: { paidIn: check.tx, report: await report(String(inv.item.args.name)) } };
}

function mcpServer(): McpServer {
  const server = new McpServer({ name: SELLER, version: "0.1.0" });
  server.registerTool(
    "get_invoice",
    {
      description: `Quote an ENS record report from ${SELLER}. Returns an invoice to pay by name through VouchSettlement.`,
      inputSchema: { name: z.string().describe("ENS name to report on, for example seller.vouchmarket.eth") },
    },
    async ({ name }) => ({ content: [{ type: "text", text: JSON.stringify(await quote(name)) }] }),
  );
  server.registerTool(
    "ens_report",
    {
      description: "Paid: the name's resolver and records read live from ENSv2. Pass the invoiceId you paid and the paying address.",
      inputSchema: {
        invoiceId: z.string().describe("invoiceId from get_invoice"),
        payer: z.string().describe("address that paid: the buyer's governed account or its own key"),
      },
    },
    async ({ invoiceId, payer }) => {
      if (!isHex(invoiceId) || !isAddress(payer)) return { isError: true, content: [{ type: "text", text: "invoiceId must be hex and payer an address" }] };
      const res = await paidReport({ invoiceId, payer: getAddress(payer) });
      return { isError: !res.ok, content: [{ type: "text", text: JSON.stringify(res.body) }] };
    },
  );
  return server;
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body, null, 2), { status, headers: { "content-type": "application/json", ...headers } });

Bun.serve({
  port: PORT,
  async fetch(req) {
    const url = new URL(req.url);
    try {
      if (url.pathname === "/api/mcp") {
        const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
        await mcpServer().connect(transport);
        return transport.handleRequest(req);
      }
      if (url.pathname === "/api/report") {
        const invoiceId = req.headers.get("x-vouch-invoice");
        const payer = req.headers.get("x-vouch-payer");
        if (invoiceId && payer && isHex(invoiceId) && isAddress(payer)) {
          const res = await paidReport({ invoiceId, payer: getAddress(payer) });
          return json(res.status, res.body);
        }
        const name = url.searchParams.get("name");
        if (!name) return json(400, { error: "pass ?name=<ens name>" });
        const inv = await quote(name);
        return json(402, { error: "payment required", invoice: inv }, { "x-vouch-invoice": inv.invoiceId });
      }
      if (url.pathname === "/") return json(200, { seller: SELLER, chainId, settlement, mcp: "/api/mcp", http: "/api/report?name=" });
      return json(404, { error: "not found" });
    } catch (e) {
      return json(500, { error: e instanceof Error ? e.message : String(e) });
    }
  },
});
console.log(`${SELLER} listening on :${PORT} (settlement ${settlement ?? "not configured"})`);
