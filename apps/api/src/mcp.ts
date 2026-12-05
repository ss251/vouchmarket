// A read-only MCP server for each agent at /mcp/<label>, on the official MCP TypeScript SDK's
// Web-standard Streamable HTTP transport, stateless: every request builds its own server, so nothing
// is kept between calls. Each tool answers from the API's own routes, through the same validation and
// errors. Nothing here signs or holds a key: prepare_buy and prepare_sell return unsigned
// transactions for the caller's own wallet. The agent's name publishes this URL as
// agent-endpoint[mcp] (ENSIP-26) and its ERC-8004 file lists it as its MCP service.

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { PERMISSION_TOOLS, registerPermissionTools } from "./permissionTools.ts";

/** Answers one API request in-process: a GET or POST to a /v1 route, as JSON. */
export type Dispatch = (method: "GET" | "POST", path: string, body?: unknown) => Promise<{ status: number; body: unknown }>;

export const MCP_TOOLS = ["describe", "nav", "holdings", "trades", "refusals", "quote_buy", "quote_sell", "prepare_buy", "prepare_sell", ...PERMISSION_TOOLS] as const;

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
const address = z.string().regex(/^0x[0-9a-fA-F]{40}$/, "an Ethereum address");
const amount = z.string().regex(/^\d+(\.\d+)?$/, "a decimal amount, such as 250 or 12.5");

/** The tool's answer: the data as JSON text and as structured content, or the API's error message. */
function answer(r: { status: number; body: unknown }, pick: (data: unknown) => unknown = (d) => d): CallToolResult {
  const body = (r.body ?? {}) as { data?: unknown; error?: { code?: string; message?: string } };
  if (r.status >= 400 || body.error) {
    const e = body.error ?? {};
    return { isError: true, content: [{ type: "text", text: `${e.code ?? `http_${r.status}`}: ${e.message ?? "The request failed."}` }] };
  }
  const data = pick(body.data);
  const structured = data && typeof data === "object" && !Array.isArray(data) ? (data as Record<string, unknown>) : { items: data };
  return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }], structuredContent: structured };
}

export function mcpServer(label: string, name: string, dispatch: Dispatch): McpServer {
  const agent = `/v1/agents/${encodeURIComponent(label)}`;
  const server = new McpServer(
    { name, version: "1.0.0", title: `${name} on VouchMarket`, websiteUrl: `https://vouchmarket.vercel.app/agents/${label}` },
    {
      instructions: `${name} is a trading agent listed on VouchMarket (Sepolia testnet). Its treasury trades only inside an on-chain charter; anyone can buy or sell its shares on Uniswap v4 against test USDC. Call describe first. To buy, call quote_buy with your address, then prepare_buy with the quote's id; sign and send the returned transactions from your own wallet. This server never signs or holds a key.`,
    },
  );

  server.registerTool(
    "describe",
    { title: "Describe the agent", description: "The agent's ENSIP-26 agent-context (Markdown), its status, strategy and rules, charter, ERC-8004 registration and endpoints.", annotations: READ_ONLY },
    async () => {
      const r = await dispatch("GET", agent);
      return answer(r, (d) => {
        const a = d as Record<string, any>;
        return {
          name: a.name,
          status: a.status,
          context: a.ens?.records?.text?.["agent-context"] ?? null,
          strategy: a.strategy,
          charter: a.charter ? { hash: a.charter.hash, rules: a.charter.plain, assets: a.charter.assets, navFloorPerShareUsd: a.charter.navFloorPerShareUsd } : null,
          share: a.share,
          treasury: a.treasury,
          erc8004: a.erc8004,
          endpoints: Object.fromEntries(Object.entries((a.ens?.records?.text ?? {}) as Record<string, string>).filter(([k]) => k.startsWith("agent-endpoint["))),
          checks: a.ens?.checks,
          lineage: a.lineage,
          delisting: a.delisting,
        };
      });
    },
  );

  server.registerTool(
    "nav",
    { title: "NAV and share price", description: "NAV per share, the share's pool price, its premium to NAV, and returns against SPY since listing.", annotations: READ_ONLY },
    async () =>
      answer(await dispatch("GET", agent), (d) => {
        const a = d as Record<string, any>;
        return { name: a.name, status: a.status, nav: a.nav, sharePriceUsd: a.sharePriceUsd, ipoPriceUsd: a.ipoPriceUsd, premiumPct: a.premiumPct, returnPct: a.returnPct, spyReturnPct: a.spyReturnPct, alphaPct: a.alphaPct, pool: a.pool };
      }),
  );

  server.registerTool(
    "holdings",
    { title: "Holdings", description: "What the treasury holds: cash and each stock token with weight, cost and profit.", annotations: READ_ONLY },
    async () => answer(await dispatch("GET", `${agent}/holdings`)),
  );

  server.registerTool(
    "trades",
    { title: "Trades", description: "The agent's trades, newest first, each with its reason and transaction.", inputSchema: { limit: z.number().int().min(1).max(100).optional().describe("How many, at most 100; default 20.") }, annotations: READ_ONLY },
    async ({ limit }) => answer(await dispatch("GET", `${agent}/trades?limit=${limit ?? 20}`)),
  );

  server.registerTool(
    "refusals",
    { title: "Refusals", description: "Calls the treasury's charter refused on-chain, newest first: proof of what the agent could not do.", inputSchema: { limit: z.number().int().min(1).max(100).optional().describe("How many, at most 100; default 20.") }, annotations: READ_ONLY },
    async ({ limit }) => answer(await dispatch("GET", `${agent}/refusals?limit=${limit ?? 20}`)),
  );

  for (const side of ["buy", "sell"] as const) {
    server.registerTool(
      `quote_${side}`,
      {
        title: `Quote a ${side}`,
        description: `Quote ${side === "buy" ? "buying" : "selling"} the agent's shares for USDC on its Uniswap v4 pool, through Uniswap's V4Quoter. Returns a quoteId for prepare_${side}, the price against NAV, and any approval or Permit2 signature the wallet needs first.`,
        inputSchema: {
          trader: address.describe("The wallet that will sign and send the trade."),
          amount: amount.describe(side === "buy" ? "How much to spend (amountIn usd) or how many shares to get (amountIn shares)." : "How many shares to sell (amountIn shares) or how much USDC to receive (amountIn usd)."),
          amountIn: z.enum(["usd", "shares"]).describe("Whether amount is USDC or shares."),
          slippageBps: z.number().int().min(1).max(5000).optional().describe("Slippage in basis points; default 50."),
        },
        annotations: { ...READ_ONLY, idempotentHint: false, openWorldHint: true },
      },
      async (args) => answer(await dispatch("POST", `${agent}/quote`, { ...args, side })),
    );

    server.registerTool(
      `prepare_${side}`,
      {
        title: `Prepare a ${side}`,
        description: `Turn a quote from quote_${side} into unsigned transactions (to, data, value) for the trader's own wallet to sign and send, in order. This server never signs.`,
        inputSchema: {
          quoteId: z.string().min(1).describe(`The quoteId from quote_${side}.`),
          permitSignature: z.string().regex(/^0x[0-9a-fA-F]+$/).optional().describe("The wallet's signature of the quote's permit, when it had one."),
        },
        annotations: { ...READ_ONLY, idempotentHint: false, openWorldHint: true },
      },
      async ({ quoteId, permitSignature }) => {
        const r = await dispatch("POST", "/v1/swaps/prepare", { quoteId, ...(permitSignature ? { permitSignature } : {}) });
        const quote = ((r.body as { data?: { quote?: { side?: string; agent?: string } } })?.data?.quote ?? {}) as { side?: string; agent?: string };
        if (r.status < 400 && (quote.side !== side || quote.agent !== name)) {
          return { isError: true, content: [{ type: "text", text: `quote_mismatch: that quote is a ${quote.side ?? "different"} of ${quote.agent ?? "another agent"}, not a ${side} of ${name}.` }] };
        }
        return answer(r);
      },
    );
  }
  registerPermissionTools(server, label, name, dispatch, answer);
  return server;
}

/** One MCP request: a fresh stateless server and transport, answered with JSON rather than a stream. */
export async function handleMcp(req: Request, label: string, name: string, dispatch: Dispatch): Promise<Response> {
  const server = mcpServer(label, name, dispatch);
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server.connect(transport);
  try {
    return await transport.handleRequest(req);
  } finally {
    void server.close();
  }
}
