import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { MCP_TOOLS, MCP_TOOLS_ADDED } from "../src/mcp.ts";
import type { Preparer } from "../src/preparer.ts";
import { startTestServer, type TestServer } from "./harness.ts";

const TRADER = "0x5A6B7c8d9E0F1a2B3C4D5e6f7A8B9C0d1e2f3a4b";
const quotes: unknown[] = [];
const preparer = {
  quote: async (agent: { name: string }, q: { side: string; trader: string }) => {
    quotes.push(q);
    return { quoteId: `q_${q.side}`, agent: agent.name, side: q.side, inUsd: "250.000000", outShares: "240.1", permit: null, approval: null };
  },
  prepareSwap: async ({ quoteId }: { quoteId: string }) => ({
    transactions: [{ step: "swap", to: "0x0000000000000000000000000000000000000001", data: "0x1234", value: "0" }],
    quote: { quoteId, agent: "ai-bull.vouchmarket.eth", side: quoteId === "q_sell" ? "sell" : "buy" },
  }),
} as unknown as Preparer;

let s: TestServer;
let client: Client;
const text = (r: unknown) => ((r as { content: Array<{ text: string }> }).content[0]!.text);

beforeAll(async () => {
  s = startTestServer({ preparer });
  client = new Client({ name: "test", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${s.base}/mcp/ai-bull`)));
});
afterAll(async () => {
  await client.close();
  s.stop();
});

describe("an agent's MCP endpoint, to a 2025-era client (the v1 SDK's Client)", () => {
  test("introduces itself as the agent, on the official SDK's Streamable HTTP transport", () => {
    expect(client.getServerVersion()?.name).toBe("ai-bull.vouchmarket.eth");
    expect(client.getInstructions()).toContain("never signs");
  });

  test("lists exactly the read-only tools: the nine it launched with and the two 2026-07-28 additions", async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([...MCP_TOOLS, ...MCP_TOOLS_ADDED].sort());
    expect(tools.every((t) => t.annotations?.readOnlyHint === true && t.annotations?.destructiveHint === false)).toBe(true);
  });

  test("describe, nav, holdings, trades and refusals answer from the API's own routes", async () => {
    const agent = (await (await s.get("/v1/agents/ai-bull")).json()).data;
    const described = await client.callTool({ name: "describe", arguments: {} });
    expect((described.structuredContent as { name: string }).name).toBe("ai-bull.vouchmarket.eth");
    expect((described.structuredContent as { strategy: unknown }).strategy).toEqual(agent.strategy);
    const nav = await client.callTool({ name: "nav", arguments: {} });
    expect((nav.structuredContent as { nav: unknown }).nav).toEqual(agent.nav);
    const holdings = await client.callTool({ name: "holdings", arguments: {} });
    expect(JSON.parse(text(holdings))).toEqual((await (await s.get("/v1/agents/ai-bull/holdings")).json()).data);
    const trades = await client.callTool({ name: "trades", arguments: { limit: 2 } });
    expect(JSON.parse(text(trades))).toEqual((await (await s.get("/v1/agents/ai-bull/trades?limit=2")).json()).data);
    const refusals = await client.callTool({ name: "refusals", arguments: {} });
    expect(refusals.isError).toBeFalsy();
  });

  test("quote_buy and prepare_buy return a quote and unsigned transactions for the trader's own wallet", async () => {
    const quote = await client.callTool({ name: "quote_buy", arguments: { trader: TRADER, amount: "250", amountIn: "usd" } });
    expect(quote.structuredContent).toMatchObject({ quoteId: "q_buy", side: "buy" });
    expect(quotes.at(-1)).toMatchObject({ trader: TRADER, side: "buy", amountIn: "usd", slippageBps: 50 });
    const prepared = await client.callTool({ name: "prepare_buy", arguments: { quoteId: "q_buy" } });
    expect((prepared.structuredContent as { transactions: unknown[] }).transactions).toEqual([{ step: "swap", to: "0x0000000000000000000000000000000000000001", data: "0x1234", value: "0" }]);
  });

  test("prepare_buy refuses a sell quote, and the API's errors come back as tool errors", async () => {
    const wrong = await client.callTool({ name: "prepare_buy", arguments: { quoteId: "q_sell" } });
    expect(wrong.isError).toBe(true);
    expect(text(wrong)).toStartWith("quote_mismatch:");
    const bad = await client.callTool({ name: "quote_sell", arguments: { trader: TRADER, amount: "5", amountIn: "shares", slippageBps: 9000 } });
    expect(bad.isError).toBe(true);
  });

  test("a hand-written 2025-era POST gets one JSON body, never a stream, as at launch, and no tasks extension", async () => {
    const rpc = async (body: unknown) => {
      const r = await fetch(`${s.base}/mcp/ai-bull`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18" }, body: JSON.stringify(body) });
      expect(r.headers.get("content-type")).toStartWith("application/json");
      return (await r.json()) as { result: Record<string, unknown> };
    };
    const init = await rpc({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "curl", version: "1" } } });
    expect(init.result.capabilities).not.toHaveProperty("extensions");
    const nav = await rpc({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "nav", arguments: {} } });
    expect((nav.result.structuredContent as { name: string }).name).toBe("ai-bull.vouchmarket.eth");
  });

  test("an unknown agent is a 404, and a browser may call it from any origin", async () => {
    expect((await s.post("/mcp/nobody", { jsonrpc: "2.0", id: 1, method: "tools/list" })).status).toBe(404);
    const pre = await fetch(`${s.base}/mcp/ai-bull`, { method: "OPTIONS", headers: { Origin: "https://example.com", "Access-Control-Request-Method": "POST" } });
    expect(pre.status).toBe(204);
    expect(pre.headers.get("access-control-allow-origin")).toBe("*");
    expect(pre.headers.get("access-control-allow-headers")).toContain("Mcp-Protocol-Version");
  });
});
