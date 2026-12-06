// A read-only MCP server for each agent at /mcp/<label>, on the official MCP TypeScript SDK v2
// (@modelcontextprotocol/server). One endpoint serves both protocol eras from the same factory:
// the 2026-07-28 revision (stateless: server/discover and a _meta envelope on every request, no
// initialize) and 2025-era clients (initialize, answered with JSON as since launch), each request
// from a fresh instance, so nothing is kept between calls except the handles of watch_transaction
// tasks. Each tool answers from the API's own routes, through the same validation and errors.
// Nothing here signs or holds a key: prepare_buy, prepare_sell and review_approval return unsigned
// transactions or typed data for the caller's own wallet. The agent's name publishes this URL as agent-endpoint[mcp] (ENSIP-26) and
// its ERC-8004 file lists it as its MCP service.

import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
  acceptedContent,
  CLIENT_CAPABILITIES_META_KEY,
  createMcpHandler,
  inputRequired,
  inputResponse,
  isLegacyRequest,
  McpServer,
  WebStandardStreamableHTTPServerTransport,
  type CallToolResult,
  type InputRequiredResult,
  type McpHttpHandler,
} from "@modelcontextprotocol/server";
import { z } from "zod";
import { DASHBOARD_ORIGIN } from "./config.ts";
import { PERMISSION_TOOLS, registerPermissionTools } from "./permissionTools.ts";
import { installTasks, takesTasks, TASKS_EXTENSION, TaskStore } from "./mcpTasks.ts";

/** Answers one API request in-process: a GET or POST to a /v1 route, as JSON. */
export type Dispatch = (method: "GET" | "POST", path: string, body?: unknown) => Promise<{ status: number; body: unknown }>;

/** The nine tools every agent's endpoint has served since launch; their names, inputs and answers do not change. */
export const MCP_TOOLS = ["describe", "nav", "holdings", "trades", "refusals", "quote_buy", "quote_sell", "prepare_buy", "prepare_sell"] as const;
/** Tools added with the 2026-07-28 features: an approval gated on the human through elicitation, and a long-running watch that runs as a task; then the principal-granted permission tools. */
export const MCP_TOOLS_ADDED = ["review_approval", "watch_transaction", ...PERMISSION_TOOLS] as const;
export const MCP_PROTOCOL_VERSION = "2026-07-28";

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
const address = z.string().regex(/^0x[0-9a-fA-F]{40}$/, "an Ethereum address");
const amount = z.string().regex(/^\d+(\.\d+)?$/, "a decimal amount, such as 250 or 12.5");
const txHash = z.string().regex(/^0x[0-9a-fA-F]{64}$/, "a 32-byte transaction hash");
const REPO_ROOT = resolve(import.meta.dir, "../../..");

/** The docs this server serves as resources: the agent-facing index and the REST reference. */
export const DOC_RESOURCES = [
  { name: "llms-txt", uri: "vouchmarket://docs/llms.txt", file: "web/public/llms.txt", mimeType: "text/plain", title: "VouchMarket for agents (llms.txt)", description: "The agent-facing index: the MCP endpoints and their tools, the REST and x402 routes, what a refusal means, and the ERC-8004 and ENS records.", fallback: "https://vouchmarket.vercel.app/llms.txt" },
  { name: "api-reference", uri: "vouchmarket://docs/api.md", file: "docs/api.md", mimeType: "text/markdown", title: "REST API reference", description: "Every /v1 route with its parameters, objects, errors and the live stream.", fallback: "https://github.com/ss251/vouchmarket/blob/main/docs/api.md" },
] as const;

export interface McpOptions {
  /** How often watch_transaction asks the API again; 3 s by default. */
  pollMs?: number;
  /** The longest watch_transaction waits inside one request when the client takes no tasks; 25 s by default. */
  maxWaitMs?: number;
  /** How long a watch_transaction task keeps polling before it completes as still pending; 10 minutes by default. */
  taskTtlMs?: number;
  /** Reads a doc file; tests replace it. */
  readDoc?: (file: string) => Promise<string>;
  sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** The tool's answer: the data as JSON text and as structured content, or the API's error message. */
function answer(r: { status: number; body: unknown }, pick: (data: unknown) => unknown = (d) => d): CallToolResult {
  const body = (r.body ?? {}) as { data?: unknown; error?: { code?: string; message?: string } };
  if (r.status >= 400 || body.error) return failure(body.error?.code ?? `http_${r.status}`, body.error?.message ?? "The request failed.");
  const data = pick(body.data);
  const structured = data && typeof data === "object" && !Array.isArray(data) ? (data as Record<string, unknown>) : { items: data };
  return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }], structuredContent: structured };
}

const failure = (code: string, message: string): CallToolResult => ({ isError: true, content: [{ type: "text", text: `${code}: ${message}` }] });
const done = (data: Record<string, unknown>): CallToolResult => ({ content: [{ type: "text", text: JSON.stringify(data, null, 2) }], structuredContent: data });

type Approval = { id: string; kind: string; agent: string; status: string; role: string; approvers: string[]; summary?: string; expiresAt: string; trade?: { side: string; symbol: string; notionalUsd: string; reason: string } | null };

/** One line a person can decide on: what the agent wants and why it was held. */
function approvalQuestion(a: Approval, name: string): string {
  const what = a.trade ? `${a.trade.side} ${a.trade.symbol} for ${Number(a.trade.notionalUsd).toLocaleString("en-US")} USDC. ${a.trade.reason}` : (a.summary ?? `a ${a.kind}`);
  return `${name} asks its ${a.role} to decide approval ${a.id}: ${what} Approve or deny? The decision takes effect only when your own wallet signs it.`;
}

const DECISION = z.object({ decision: z.enum(["approve", "deny"]).meta({ title: "Decision", description: "Approve or deny this held action" }) });

/** Waits until the API has the transaction mined (or recorded by the indexer), or until the deadline; never longer than the deadline. */
async function watch(dispatch: Dispatch, hash: string, deadline: number, o: Required<Pick<McpOptions, "pollMs" | "sleep">>, signal?: AbortSignal): Promise<CallToolResult> {
  for (;;) {
    const r = await dispatch("GET", `/v1/transactions/${hash}`);
    const data = (r.body as { data?: { status?: string } } | null)?.data;
    if (r.status >= 400 || !data) return answer(r);
    if (data.status !== "pending" || Date.now() + o.pollMs > deadline || signal?.aborted) return answer(r);
    await o.sleep(o.pollMs);
  }
}

export interface McpContext {
  era: "legacy" | "modern";
  tasks: TaskStore;
  options: McpOptions;
}

export function mcpServer(label: string, name: string, dispatch: Dispatch, ctx: McpContext = { era: "legacy", tasks: new TaskStore(), options: {} }): McpServer {
  const agent = `/v1/agents/${encodeURIComponent(label)}`;
  const o = { pollMs: ctx.options.pollMs ?? 3000, maxWaitMs: ctx.options.maxWaitMs ?? 25_000, taskTtlMs: ctx.options.taskTtlMs ?? 600_000, sleep: ctx.options.sleep ?? defaultSleep, readDoc: ctx.options.readDoc ?? ((file: string) => readFile(resolve(REPO_ROOT, file), "utf8")) };
  const server = new McpServer(
    { name, version: "1.1.0", title: `${name} on VouchMarket`, websiteUrl: `${DASHBOARD_ORIGIN}/agents/${label}` },
    {
      instructions: `${name} is a trading agent listed on VouchMarket (Sepolia testnet). Its treasury trades only inside an on-chain charter; anyone can buy or sell its shares on Uniswap v4 against test USDC. Call describe first. To buy, call quote_buy with your address, then prepare_buy with the quote's id; sign and send the returned transactions from your own wallet, then call watch_transaction with the hash. An approver decides a held action with review_approval. The docs are resources (vouchmarket://docs/llms.txt, vouchmarket://docs/api.md). This server never signs or holds a key.`,
    },
  );
  if (ctx.era === "modern") installTasks(server, ctx.tasks, label);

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

  const limit = z.object({ limit: z.number().int().min(1).max(100).optional().describe("How many, at most 100; default 20.") });
  server.registerTool(
    "trades",
    { title: "Trades", description: "The agent's trades, newest first, each with its reason and transaction.", inputSchema: limit, annotations: READ_ONLY },
    async ({ limit }) => answer(await dispatch("GET", `${agent}/trades?limit=${limit ?? 20}`)),
  );

  server.registerTool(
    "refusals",
    { title: "Refusals", description: "Calls the treasury's charter refused on-chain, newest first: proof of what the agent could not do.", inputSchema: limit, annotations: READ_ONLY },
    async ({ limit }) => answer(await dispatch("GET", `${agent}/refusals?limit=${limit ?? 20}`)),
  );

  for (const side of ["buy", "sell"] as const) {
    server.registerTool(
      `quote_${side}`,
      {
        title: `Quote a ${side}`,
        description: `Quote ${side === "buy" ? "buying" : "selling"} the agent's shares for USDC on its Uniswap v4 pool, through Uniswap's V4Quoter. Returns a quoteId for prepare_${side}, the price against NAV, and any approval or Permit2 signature the wallet needs first.`,
        inputSchema: z.object({
          trader: address.describe("The wallet that will sign and send the trade."),
          amount: amount.describe(side === "buy" ? "How much to spend (amountIn usd) or how many shares to get (amountIn shares)." : "How many shares to sell (amountIn shares) or how much USDC to receive (amountIn usd)."),
          amountIn: z.enum(["usd", "shares"]).describe("Whether amount is USDC or shares."),
          slippageBps: z.number().int().min(1).max(5000).optional().describe("Slippage in basis points; default 50."),
        }),
        annotations: { ...READ_ONLY, idempotentHint: false, openWorldHint: true },
      },
      async (args) => answer(await dispatch("POST", `${agent}/quote`, { ...args, side })),
    );

    server.registerTool(
      `prepare_${side}`,
      {
        title: `Prepare a ${side}`,
        description: `Turn a quote from quote_${side} into unsigned transactions (to, data, value) for the trader's own wallet to sign and send, in order. This server never signs.`,
        inputSchema: z.object({
          quoteId: z.string().min(1).describe(`The quoteId from quote_${side}.`),
          permitSignature: z.string().regex(/^0x[0-9a-fA-F]+$/).optional().describe("The wallet's signature of the quote's permit, when it had one."),
        }),
        annotations: { ...READ_ONLY, idempotentHint: false, openWorldHint: true },
      },
      async ({ quoteId, permitSignature }) => {
        const r = await dispatch("POST", "/v1/swaps/prepare", { quoteId, ...(permitSignature ? { permitSignature } : {}) });
        const quote = ((r.body as { data?: { quote?: { side?: string; agent?: string } } })?.data?.quote ?? {}) as { side?: string; agent?: string };
        if (r.status < 400 && (quote.side !== side || quote.agent !== name)) {
          return failure("quote_mismatch", `that quote is a ${quote.side ?? "different"} of ${quote.agent ?? "another agent"}, not a ${side} of ${name}.`);
        }
        return answer(r);
      },
    );
  }
  registerPermissionTools(server, label, name, dispatch, answer);

  server.registerTool(
    "review_approval",
    {
      title: "Review a held action",
      description: `Decide a pending charter approval of ${name} (a trade above its automatic limit, or a liquidation) as one of its approvers. On clients that support elicitation the server asks the person to approve or deny; elsewhere pass decision. Returns the EIP-712 typed data the approver's own wallet signs, then POST /v1/approvals/{id}/submit relays it. This server never signs.`,
      inputSchema: z.object({
        approvalId: z.string().regex(/^apr_\d+$/, "an approval id such as apr_7").describe("The approval's id, from describe's trades or GET /v1/approvals."),
        approver: address.describe("The approver's wallet, one of the approval's approvers."),
        decision: z.enum(["approve", "deny"]).optional().describe("Only for clients without elicitation; a client that can ask the person is always asked."),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ approvalId, approver, decision }, toolCtx): Promise<CallToolResult | InputRequiredResult> => {
      const got = await dispatch("GET", `/v1/approvals/${approvalId}`);
      if (got.status >= 400) return answer(got);
      const approval = (got.body as { data: Approval }).data;
      if (approval.agent !== name) return failure("not_found", `Approval ${approval.id} belongs to ${approval.agent}, not ${name}.`);
      if (approval.status !== "pending") return done({ approvalId: approval.id, status: approval.status, decided: true, message: `Approval ${approval.id} is already ${approval.status}.` });
      if (!approval.approvers.some((a) => a.toLowerCase() === approver.toLowerCase())) return failure("not_authorized", `${approver} holds no ${approval.role} role on this treasury.`);

      let chosen = decision;
      const caps = (toolCtx.mcpReq.envelope as Record<string, { elicitation?: unknown } | undefined> | undefined)?.[CLIENT_CAPABILITIES_META_KEY];
      const canAsk = ctx.era === "modern" && Boolean(caps?.elicitation);
      if (canAsk) {
        const view = inputResponse(toolCtx.mcpReq.inputResponses, "decision");
        if (view.kind === "elicit" && view.action !== "accept") return done({ approvalId: approval.id, status: "pending", decided: false, message: `The ${approval.role} ${view.action === "decline" ? "declined to decide" : "cancelled"}; approval ${approval.id} stays pending.` });
        const answered = acceptedContent(toolCtx.mcpReq.inputResponses, "decision", DECISION);
        if (!answered) return inputRequired({ inputRequests: { decision: inputRequired.elicit({ message: approvalQuestion(approval, name), requestedSchema: DECISION }) } });
        chosen = answered.decision;
      }
      if (!chosen) return done({ approvalId: approval.id, status: "pending", decided: false, question: approvalQuestion(approval, name), message: "This client cannot ask the approver; call review_approval again with decision approve or deny once the approver has chosen." });
      const prepared = await dispatch("POST", `/v1/approvals/${approval.id}/prepare`, { decision: chosen, signer: approver });
      return answer(prepared, (d) => ({ ...(d as Record<string, unknown>), next: `Sign typedData with the approver's wallet (eth_signTypedData_v4), then POST /v1/approvals/${approval.id}/submit with decision, signer and signature.` }));
    },
  );

  server.registerTool(
    "watch_transaction",
    {
      title: "Watch a transaction",
      description: "Wait until a transaction you sent (a trade, bid, claim, redeem or approval) is mined, and return its status with what the market recorded for it. On clients that support the MCP Tasks extension (io.modelcontextprotocol/tasks) it runs as a task you poll with tasks/get; elsewhere it waits up to waitSeconds and returns pending if the chain has not mined it yet.",
      inputSchema: z.object({
        txHash: txHash.describe("The transaction hash your wallet returned."),
        waitSeconds: z.number().int().min(0).max(25).optional().describe("Without tasks: the longest to wait in this call, 25 at most; default 25."),
      }),
      annotations: READ_ONLY,
    },
    async ({ txHash: hash, waitSeconds }, toolCtx) => {
      if (ctx.era === "modern" && takesTasks(toolCtx.mcpReq.envelope)) {
        const record = ctx.tasks.start({ label, tool: "watch_transaction", ttlMs: o.taskTtlMs, pollIntervalMs: Math.max(1000, o.pollMs), run: (signal) => watch(dispatch, hash, Date.now() + o.taskTtlMs, o, signal) });
        return { resultType: "task", ...ctx.tasks.task(record) } as unknown as CallToolResult;
      }
      return watch(dispatch, hash, Date.now() + Math.min(o.maxWaitMs, (waitSeconds ?? 25) * 1000), o, toolCtx.mcpReq.signal);
    },
  );

  for (const doc of DOC_RESOURCES) {
    server.registerResource(doc.name, doc.uri, { title: doc.title, description: doc.description, mimeType: doc.mimeType }, async (uri) => {
      const text = await o.readDoc(doc.file).catch(() => `This document is published at ${doc.fallback}.`);
      return { contents: [{ uri: uri.href, mimeType: doc.mimeType, text }] };
    });
  }
  server.registerResource(
    "agent-context",
    `vouchmarket://agents/${label}/context.md`,
    { title: `${name} agent-context`, description: "The agent's ENSIP-26 agent-context text record, as Markdown.", mimeType: "text/markdown" },
    async (uri) => {
      const r = await dispatch("GET", agent);
      const text = ((r.body as { data?: { ens?: { records?: { text?: Record<string, string> } } } } | null)?.data?.ens?.records?.text?.["agent-context"]) ?? `${name} publishes no agent-context record yet.`;
      return { contents: [{ uri: uri.href, mimeType: "text/markdown", text }] };
    },
  );
  server.registerResource(
    "charter",
    `vouchmarket://agents/${label}/charter.json`,
    { title: `${name} charter`, description: "The charter the treasury's settlement enforces on every trade: its hash, rules, assets and NAV floor.", mimeType: "application/json" },
    async (uri) => {
      const r = await dispatch("GET", `${agent}/charter`);
      return { contents: [{ uri: uri.href, mimeType: "application/json", text: JSON.stringify((r.body as { data?: unknown } | null)?.data ?? r.body, null, 2) }] };
    },
  );
  return server;
}

/** The MCP endpoints of every agent: one SDK handler per agent, built on first use, and the tasks they share. */
export class McpEndpoints {
  private readonly handlers = new Map<string, McpHttpHandler>();
  readonly tasks: TaskStore;

  constructor(
    private readonly dispatch: Dispatch,
    private readonly options: McpOptions = {},
  ) {
    this.tasks = new TaskStore();
  }

  /** One MCP request for the agent: a 2026-07-28 request through the SDK's handler, or a 2025-era one answered as launch did. */
  async handle(req: Request, label: string, name: string): Promise<Response> {
    if (await isLegacyRequest(req)) return this.legacy(req, label, name);
    let handler = this.handlers.get(name);
    if (!handler) {
      handler = createMcpHandler(() => mcpServer(label, name, this.dispatch, { era: "modern", tasks: this.tasks, options: this.options }), { legacy: "reject" });
      this.handlers.set(name, handler);
    }
    return handler.fetch(req);
  }

  /** A 2025-era request: a fresh stateless server and transport, answered with JSON rather than a stream, as since launch. */
  private async legacy(req: Request, label: string, name: string): Promise<Response> {
    const server = mcpServer(label, name, this.dispatch, { era: "legacy", tasks: this.tasks, options: this.options });
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    await server.connect(transport);
    try {
      return await transport.handleRequest(req);
    } finally {
      void server.close();
    }
  }

  async close(): Promise<void> {
    this.tasks.close();
    await Promise.all([...this.handlers.values()].map((h) => h.close()));
  }
}

export { TASKS_EXTENSION };
