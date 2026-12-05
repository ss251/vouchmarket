import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ADDED_TOOLS, ENS_RECORDS, ERC8004_REGISTRY, MARKET_REGISTRY, MCP_RESOURCES, MCP_TOOLS, PUBLIC_API, REFUSAL_CODES, UNIVERSAL_RESOLVER, X402 } from "./agent-docs";
import { ERROR_CODES } from "./api-types";

// public/llms.txt and the /agents page are written by hand; these checks hold them to the API's own
// tool list, route table, record keys and addresses, so a new tool or route cannot go undocumented.
const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const llms = read("../public/llms.txt");
const mcpSource = read("../../apps/api/src/mcp.ts");
const routesSource = read("../../apps/api/src/routes.ts");

function apiTools(): string[] {
  const list = /export const MCP_TOOLS = \[([^\]]*)\]/.exec(mcpSource)?.[1];
  if (!list) throw new Error("MCP_TOOLS not found in apps/api/src/mcp.ts; update this test to read the tool list from where it moved.");
  return [...list.matchAll(/"([a-z_]+)"/g)].map((m) => m[1]!);
}

function apiRoutes(): string[] {
  const found = [...routesSource.matchAll(/method: "(GET|POST)",\s*path: "([^"]+)"/g)].map((m) => `${m[1]} ${m[2]}`);
  if (found.length < 30) throw new Error(`found only ${found.length} routes in apps/api/src/routes.ts; update this test's pattern.`);
  return found;
}

describe("llms.txt", () => {
  it("follows llmstxt.org: one H1, then a blockquote summary, then H2 sections", () => {
    const lines = llms.split("\n");
    expect(lines[0]).toBe("# VouchMarket");
    expect(lines.filter((l) => /^# /.test(l))).toHaveLength(1);
    expect(lines.find((l) => l.trim() !== "" && !l.startsWith("# "))).toMatch(/^> /);
    for (const h of ["MCP servers, one per agent", "MCP protocol revisions, added tools and resources", "REST API", "Paid routes (x402)", "What a refusal means", "ENS records and ERC-8004", "Links"]) expect(llms).toContain(`\n## ${h}\n`);
  });

  it("lists every MCP tool the API registers, and the added ones", () => {
    for (const t of [...apiTools(), ...ADDED_TOOLS.map((x) => x.name)]) expect(llms).toContain(`- \`${t}\``);
  });

  it("lists every REST route the API serves", () => {
    for (const r of [...apiRoutes(), "GET /v1/stream"]) expect(llms, r).toContain(`\`${r}\``);
  });

  it("names the MCP resources, the x402 terms and every refusal code", () => {
    for (const r of MCP_RESOURCES) expect(llms).toContain(r.uri);
    for (const r of X402.routes) expect(llms).toContain(r.route);
    for (const v of [X402.price, X402.network, X402.usdc, X402.faucet, "PAYMENT-REQUIRED", "PAYMENT-SIGNATURE", "PAYMENT-RESPONSE", "EIP-3009"]) expect(llms).toContain(v);
    for (const c of REFUSAL_CODES) expect(llms).toContain(`\`${c}\``);
  });

  it("names every error code the API sends, as do the API docs", () => {
    const api = read("../../docs/api.md");
    for (const c of ERROR_CODES) {
      expect(llms, c).toContain(`\`${c}\``);
      expect(api, c).toContain(`\`${c}\``);
    }
  });

  it("names every ENS record key the page names", () => {
    for (const g of ENS_RECORDS) for (const [keys] of g.records) for (const k of keys.split(", ")) expect(llms, k).toContain(k.replace(/\[<account>\]$/, ""));
  });
});

describe("agent docs", () => {
  it("documents exactly the API's read-only tools, in its order", () => {
    const base = apiTools().filter((t) => !ADDED_TOOLS.some((a) => a.name === t));
    expect(MCP_TOOLS.map((t) => t.name)).toEqual(base);
  });

  it("uses the deployed addresses and the API's public URL", () => {
    expect(read("../../packages/abis/src/erc8004.ts")).toContain(`erc8004IdentityRegistryAddress = "${ERC8004_REGISTRY}"`);
    expect(read("../../packages/abis/src/ensv2/universalResolver.ts")).toContain(`universalResolverAddress = "${UNIVERSAL_RESOLVER}"`);
    const deployments = JSON.parse(read("../../deployments/sepolia.json")) as { ens: { contracts: { MarketRegistry: { address: string } } } };
    expect(deployments.ens.contracts.MarketRegistry.address).toBe(MARKET_REGISTRY);
    expect(read("../../docs/api.md")).toContain(`| Base URL | \`${PUBLIC_API}\``);
    for (const a of [ERC8004_REGISTRY, MARKET_REGISTRY, UNIVERSAL_RESOLVER, PUBLIC_API]) expect(llms).toContain(a);
  });
});
