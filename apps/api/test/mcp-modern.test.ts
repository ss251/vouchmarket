import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { Client as V1Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport as V1Transport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { MCP_PROTOCOL_VERSION, MCP_TOOLS, MCP_TOOLS_ADDED } from "../src/mcp.ts";
import { TASKS_EXTENSION } from "../src/mcpTasks.ts";
import { examplePreparer, startTestServer, type TestServer } from "./harness.ts";

// The same endpoints as test/mcp.test.ts, spoken to in the 2026-07-28 revision by the v2 SDK's
// Client (server/discover, a _meta envelope on every request, no initialize), plus what that
// revision adds here: an approval gated on the person through multi round-trip elicitation, a
// transaction watch that runs as a Tasks-extension task, and the docs as resources.

const TRADER = "0x5A6B7c8d9E0F1a2B3C4D5e6f7A8B9C0d1e2f3a4b";
const SPONSOR = "0x6F7B40Bdc6BcF6963c84d411bf3388E104A1C1c4";
const MINED = "0x" + "11".repeat(32);
const REVERTED = "0x" + "22".repeat(32);
const UNSEEN = "0x" + "33".repeat(32);
const receipts = new Map<string, { status: "success" | "reverted"; blockNumber: bigint }>([
  [MINED, { status: "success", blockNumber: 12_276_000n }],
  [REVERTED, { status: "reverted", blockNumber: 12_276_001n }],
]);
const chain = {
  receipt: async (hash: string) => {
    const r = receipts.get(hash);
    if (!r) throw new Error(`Transaction receipt with hash "${hash}" could not be found. The Transaction may not be processed on a block yet.`);
    return { ...r, logs: [] };
  },
};
const prepared: unknown[] = [];
const preparer = { ...examplePreparer(), prepareApproval: async (a: unknown, r: unknown) => (prepared.push(r), examplePreparer().prepareApproval(a as never, r as never)) };

let s: TestServer;
const text = (r: unknown) => (r as { content: Array<{ text: string }> }).content[0]!.text;
const structured = (r: unknown) => (r as { structuredContent: Record<string, any> }).structuredContent;

/** A v2 Client pinned to 2026-07-28, answering elicitation with `elicit` when given. */
async function modern(agent: string, o: { elicit?: (params: any) => any; tasks?: boolean } = {}) {
  const capabilities = { ...(o.elicit ? { elicitation: { form: {} } } : {}), ...(o.tasks ? { extensions: { [TASKS_EXTENSION]: {} } } : {}) };
  const client = new Client({ name: "judge", version: "1.0.0" }, { versionNegotiation: { mode: { pin: MCP_PROTOCOL_VERSION } }, capabilities } as never);
  if (o.elicit) client.setRequestHandler("elicitation/create", async (req: any) => o.elicit!(req.params));
  await client.connect(new StreamableHTTPClientTransport(new URL(`${s.base}/mcp/${agent}`)));
  return client;
}

/** One raw 2026-07-28 JSON-RPC request with its standard headers, for the Tasks methods the typed Client does not model. */
async function rpc(agent: string, method: string, params: Record<string, unknown>, name?: string, tasks = true) {
  const _meta = { "io.modelcontextprotocol/protocolVersion": MCP_PROTOCOL_VERSION, "io.modelcontextprotocol/clientInfo": { name: "judge", version: "1.0.0" }, "io.modelcontextprotocol/clientCapabilities": tasks ? { extensions: { [TASKS_EXTENSION]: {} } } : {} };
  const res = await fetch(`${s.base}/mcp/${agent}`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": MCP_PROTOCOL_VERSION, "mcp-method": method, ...(name ? { "mcp-name": name } : {}) },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: { ...params, _meta } }),
  });
  return (await res.json()) as { result?: Record<string, any>; error?: { code: number; message: string } };
}

async function pollTask(agent: string, taskId: string, until: (t: Record<string, any>) => boolean) {
  for (let i = 0; i < 100; i++) {
    const t = (await rpc(agent, "tasks/get", { taskId }, taskId)).result!;
    if (until(t)) return t;
    await Bun.sleep(10);
  }
  throw new Error("the task never got there");
}

beforeAll(() => {
  s = startTestServer({ preparer, chain, rateLimit: { ratePerSecond: 1000, burst: 10_000 }, mcp: { pollMs: 10, maxWaitMs: 60, taskTtlMs: 400 } });
});
afterAll(() => s.stop());

describe("an agent's MCP endpoint in the 2026-07-28 revision", () => {
  test("negotiates 2026-07-28 through server/discover and advertises the Tasks extension", async () => {
    const client = await modern("ai-bull");
    expect(client.getProtocolEra()).toBe("modern");
    expect(client.getServerVersion()?.name).toBe("ai-bull.vouchmarket.eth");
    expect(client.getServerCapabilities()?.extensions).toEqual({ [TASKS_EXTENSION]: {} });
    expect(client.getInstructions()).toContain("never signs");
    await client.close();
  });

  test("serves all eleven read-only tools, and the nine launch tools answer exactly as the REST routes do", async () => {
    const client = await modern("ai-bull");
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([...MCP_TOOLS, ...MCP_TOOLS_ADDED].sort());
    expect(tools.every((t) => t.annotations?.readOnlyHint === true && t.annotations?.destructiveHint === false)).toBe(true);
    const agent = (await (await s.get("/v1/agents/ai-bull")).json()).data;
    expect(structured(await client.callTool({ name: "describe", arguments: {} }))).toMatchObject({ name: agent.name, strategy: agent.strategy });
    expect(structured(await client.callTool({ name: "nav", arguments: {} })).nav).toEqual(agent.nav);
    expect(JSON.parse(text(await client.callTool({ name: "holdings", arguments: {} })))).toEqual((await (await s.get("/v1/agents/ai-bull/holdings")).json()).data);
    expect(JSON.parse(text(await client.callTool({ name: "trades", arguments: { limit: 2 } })))).toEqual((await (await s.get("/v1/agents/ai-bull/trades?limit=2")).json()).data);
    expect(JSON.parse(text(await client.callTool({ name: "refusals", arguments: {} })))).toEqual((await (await s.get("/v1/agents/ai-bull/refusals?limit=20")).json()).data);
    for (const side of ["buy", "sell"] as const) {
      const quote = await client.callTool({ name: `quote_${side}`, arguments: { trader: TRADER, amount: "250", amountIn: side === "buy" ? "usd" : "shares" } });
      expect(quote.isError).toBeFalsy();
      expect(structured(quote).quoteId).toBeString();
      const prep = await client.callTool({ name: `prepare_${side}`, arguments: { quoteId: structured(quote).quoteId } });
      expect(Boolean(prep.isError)).toBe(side === "sell");
    }
    const bad = await client.callTool({ name: "quote_buy", arguments: { trader: "nope", amount: "1", amountIn: "usd" } });
    expect(bad.isError).toBe(true);
    await client.close();
  });

  test("serves the docs and the agent's own records as resources", async () => {
    const client = await modern("fedwatch");
    const { resources } = await client.listResources();
    expect(resources.map((r) => r.uri).sort()).toEqual(["vouchmarket://agents/fedwatch/charter.json", "vouchmarket://agents/fedwatch/context.md", "vouchmarket://docs/api.md", "vouchmarket://docs/llms.txt"]);
    const api = (await client.readResource({ uri: "vouchmarket://docs/api.md" })).contents[0] as { text: string; mimeType: string };
    expect(api.mimeType).toBe("text/markdown");
    expect(api.text).toStartWith("# VouchMarket API");
    const llms = (await client.readResource({ uri: "vouchmarket://docs/llms.txt" })).contents[0] as { text: string };
    expect(llms.text).toContain("llms.txt");
    const agent = (await (await s.get("/v1/agents/fedwatch")).json()).data;
    const context = (await client.readResource({ uri: "vouchmarket://agents/fedwatch/context.md" })).contents[0] as { text: string };
    expect(context.text).toBe(agent.ens.records.text["agent-context"]);
    const charter = (await client.readResource({ uri: "vouchmarket://agents/fedwatch/charter.json" })).contents[0] as { text: string };
    expect(JSON.parse(charter.text)).toEqual(agent.charter);
    await client.close();
  });
});

describe("review_approval: an approval gated on the person through elicitation", () => {
  test("asks the person in the client, and only their answer reaches the prepare route", async () => {
    const asked: any[] = [];
    const client = await modern("ai-bull", { elicit: (p) => (asked.push(p), { action: "accept", content: { decision: "deny" } }) });
    const before = prepared.length;
    const r = await client.callTool({ name: "review_approval", arguments: { approvalId: "apr_7", approver: SPONSOR, decision: "approve" } });
    expect(asked).toHaveLength(1);
    expect(asked[0].mode).toBe("form");
    expect(asked[0].message).toContain("apr_7");
    expect(asked[0].message).toContain("5,000 USDC");
    expect(asked[0].requestedSchema.properties.decision.enum).toEqual(["approve", "deny"]);
    expect(r.isError).toBeFalsy();
    expect(prepared.slice(before)).toEqual([{ decision: "deny", signer: SPONSOR }]);
    expect(structured(r).typedData.primaryType).toBe("MetaTransaction");
    expect(structured(r).next).toContain("/v1/approvals/apr_7/submit");
    await client.close();
  });

  test("a person who declines leaves the approval pending and nothing is prepared", async () => {
    const client = await modern("ai-bull", { elicit: () => ({ action: "decline" }) });
    const before = prepared.length;
    const r = await client.callTool({ name: "review_approval", arguments: { approvalId: "apr_7", approver: SPONSOR } });
    expect(structured(r)).toMatchObject({ approvalId: "apr_7", status: "pending", decided: false });
    expect(prepared.length).toBe(before);
    await client.close();
  });

  test("a client that cannot ask the person gets the question back, then passes the decision", async () => {
    const client = await modern("ai-bull");
    const first = await client.callTool({ name: "review_approval", arguments: { approvalId: "apr_7", approver: SPONSOR } });
    expect(structured(first)).toMatchObject({ decided: false });
    expect(structured(first).question).toContain("Approve or deny?");
    const second = await client.callTool({ name: "review_approval", arguments: { approvalId: "apr_7", approver: SPONSOR, decision: "approve" } });
    expect(structured(second).decision).toBe("approve");
    await client.close();

    const legacy = new V1Client({ name: "judge", version: "1.0.0" });
    await legacy.connect(new V1Transport(new URL(`${s.base}/mcp/ai-bull`)));
    const old = await legacy.callTool({ name: "review_approval", arguments: { approvalId: "apr_7", approver: SPONSOR, decision: "approve" } });
    expect((old.structuredContent as { typedData: unknown }).typedData).toBeDefined();
    await legacy.close();
  });

  test("refuses another agent's approval and a wallet that is not an approver", async () => {
    const client = await modern("ai-bull", { elicit: () => ({ action: "accept", content: { decision: "approve" } }) });
    const other = await client.callTool({ name: "review_approval", arguments: { approvalId: "apr_12", approver: SPONSOR } });
    expect(other.isError).toBe(true);
    expect(text(other)).toContain("belongs to momentum.vouchmarket.eth");
    const stranger = await client.callTool({ name: "review_approval", arguments: { approvalId: "apr_7", approver: TRADER } });
    expect(text(stranger)).toStartWith("not_authorized:");
    const missing = await client.callTool({ name: "review_approval", arguments: { approvalId: "apr_999", approver: SPONSOR } });
    expect(text(missing)).toStartWith("not_found:");
    await client.close();
  });
});

describe("watch_transaction: a long-running watch that runs as a task", () => {
  test("to a client that takes tasks, answers with a task handle that tasks/get completes", async () => {
    receipts.delete(UNSEEN);
    const created = (await rpc("ai-bull", "tools/call", { name: "watch_transaction", arguments: { txHash: UNSEEN } }, "watch_transaction")).result!;
    expect(created).toMatchObject({ resultType: "task", status: "working", pollIntervalMs: 1000 });
    expect(created.taskId).toBeString();
    expect(Date.parse(created.createdAt)).toBeGreaterThan(0);
    const working = (await rpc("ai-bull", "tasks/get", { taskId: created.taskId }, created.taskId)).result!;
    expect(working).toMatchObject({ resultType: "complete", status: "working" });
    receipts.set(UNSEEN, { status: "success", blockNumber: 12_276_002n });
    const done = await pollTask("ai-bull", created.taskId, (t) => t.status === "completed");
    expect(done.result.structuredContent).toMatchObject({ hash: UNSEEN, status: "success", block: 12_276_002 });
    receipts.delete(UNSEEN);
  });

  test("tasks/cancel stops a task, and a task is readable only from the endpoint that made it", async () => {
    const created = (await rpc("ai-bull", "tools/call", { name: "watch_transaction", arguments: { txHash: UNSEEN } }, "watch_transaction")).result!;
    expect((await rpc("fedwatch", "tasks/get", { taskId: created.taskId }, created.taskId)).error?.code).toBe(-32602);
    expect((await rpc("ai-bull", "tasks/get", { taskId: "no-such-task" }, "no-such-task")).error?.code).toBe(-32602);
    expect((await rpc("ai-bull", "tasks/cancel", { taskId: created.taskId }, created.taskId)).result).toMatchObject({ resultType: "complete" });
    expect((await rpc("ai-bull", "tasks/get", { taskId: created.taskId }, created.taskId)).result).toMatchObject({ status: "cancelled" });
  });

  test("a client that did not declare the extension never gets a task: it waits in the call", async () => {
    const plain = (await rpc("ai-bull", "tools/call", { name: "watch_transaction", arguments: { txHash: MINED } }, "watch_transaction", false)).result!;
    expect(plain.resultType).toBe("complete");
    expect(plain.structuredContent).toMatchObject({ status: "success", block: 12_276_000 });
    const client = await modern("ai-bull");
    const pending = await client.callTool({ name: "watch_transaction", arguments: { txHash: UNSEEN, waitSeconds: 0 } });
    expect(structured(pending).status).toBe("pending");
    const reverted = await client.callTool({ name: "watch_transaction", arguments: { txHash: REVERTED } });
    expect(structured(reverted).status).toBe("reverted");
    await client.close();
  });

  test("a 2025-era client waits in the call too, and sees what the market recorded for the transaction", async () => {
    const hash = "0x" + "44".repeat(32);
    s.bus.publish({ type: "ens", time: "2026-12-04T16:30:00Z", agent: "ai-bull.vouchmarket.eth", data: { agent: "ai-bull.vouchmarket.eth", key: "nav", value: "1.02", tx: { hash, block: 12_276_003, url: "https://sepolia.etherscan.io/tx/" + hash } } } as never);
    const legacy = new V1Client({ name: "judge", version: "1.0.0" });
    await legacy.connect(new V1Transport(new URL(`${s.base}/mcp/ai-bull`)));
    const r = await legacy.callTool({ name: "watch_transaction", arguments: { txHash: hash } });
    expect(r.structuredContent).toMatchObject({ hash, status: "success" });
    expect((r.structuredContent as { events: Array<{ type: string }> }).events.map((e) => e.type)).toEqual(["ens"]);
    await legacy.close();
  });
});

describe("GET /v1/transactions/:hash", () => {
  test("reads the receipt and the market's events for a transaction", async () => {
    expect((await (await s.get(`/v1/transactions/${MINED}`)).json()).data).toMatchObject({ hash: MINED, status: "success", block: 12_276_000, events: [] });
    expect((await (await s.get(`/v1/transactions/${UNSEEN}`)).json()).data).toMatchObject({ status: "pending", block: null });
    const bad = await s.get("/v1/transactions/0x1234");
    expect(bad.status).toBe(400);
    expect((await bad.json()).error.code).toBe("bad_request");
  });

  test("an RPC failure is an upstream error, not a pending transaction", async () => {
    const t = startTestServer({ chain: { receipt: async () => Promise.reject(new Error("HTTP request failed: 503")) } });
    const r = await t.get(`/v1/transactions/${MINED}`);
    expect(r.status).toBe(502);
    expect((await r.json()).error.code).toBe("upstream_error");
    t.stop();
  });
});
