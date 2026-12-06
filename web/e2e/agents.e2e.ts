import { expect, test } from "@playwright/test";

const MOCK = "http://localhost:18791";
const TOOLS = ["describe", "nav", "holdings", "trades", "refusals", "quote_buy", "quote_sell", "prepare_buy", "prepare_sell", "review_approval", "watch_transaction"];
const SECTIONS = ["MCP servers, one per agent", "MCP protocol revisions, added tools and resources", "REST API", "Paid routes (x402)", "What a refusal means", "ENS records and ERC-8004", "Links"];

test.beforeEach(async ({ request }) => {
  await request.post(`${MOCK}/__reset`);
});

test("For agents lists every agent's MCP endpoint from its record, and every tool", async ({ page, request }) => {
  const agents = ((await (await request.get(`${MOCK}/v1/agents`)).json()) as { data: { label: string }[] }).data;
  expect(agents.length).toBeGreaterThan(0);
  await page.goto("/agents");
  await expect(page.getByRole("heading", { level: 1, name: "For agents" })).toBeVisible();
  for (const { label } of agents) {
    const { mcpEndpoint } = ((await (await request.get(`${MOCK}/v1/agents/${label}`)).json()) as { data: { mcpEndpoint: string | null } }).data;
    const row = page.locator(`[data-agent="${label}"]`);
    if (mcpEndpoint) await expect(row.locator("[data-mcp-endpoint]")).toHaveText(mcpEndpoint);
    else await expect(row).toContainText("Its name carries no MCP endpoint.");
  }
  await expect(page.locator("[data-mcp-endpoint]").first()).toBeVisible();
  for (const t of TOOLS) await expect(page.locator(`[data-tool="${t}"]`)).toContainText(t);
  await expect(page.getByText("https://vouch-api-production-3bd738b5.up.railway.app/mcp/<label>").first()).toBeVisible();
  await expect(page.getByRole("link", { name: "/llms.txt" }).first()).toHaveAttribute("href", "/llms.txt");
  await expect(page.getByText("Demo data")).toHaveCount(0);
});

test("an agent on For agents links to its own page, which still answers beside /agents", async ({ page }) => {
  await page.goto("/agents");
  await page.locator('[data-agent="ai-bull"] a').first().click();
  await expect(page).toHaveURL(/\/agents\/ai-bull$/);
  await expect(page.getByRole("heading", { level: 1, name: "AI-BULL" })).toBeVisible();
});

test("llms.txt is served as plain text with its key sections", async ({ request }) => {
  const res = await request.get("/llms.txt");
  expect(res.status()).toBe(200);
  expect(res.headers()["content-type"]).toMatch(/^text\/plain/);
  const body = await res.text();
  expect(body.startsWith("# VouchMarket\n\n> ")).toBe(true);
  for (const h of SECTIONS) expect(body).toContain(`\n## ${h}\n`);
  for (const t of TOOLS) expect(body).toContain(`\`${t}\``);
  for (const s of ["https://vouch-api-production-3bd738b5.up.railway.app/mcp/<label>", "agent-endpoint[mcp]", "POST /v1/x402/agents/:name/quote", "GET /v1/x402/signals", "PAYMENT-REQUIRED", "vouchmarket://docs/llms.txt"]) expect(body).toContain(s);
});

test("an address on For agents is one word that links to its explorer and carries the full value", async ({ page }) => {
  await page.goto("/agents");
  const registry = page.getByRole("link", { name: "0x8004A8…94BD9e" });
  await expect(registry).toHaveAttribute("title", "0x8004A818BFB912233c491871b3d84c89A494BD9e");
  await expect(registry).toHaveAttribute("href", "https://sepolia.etherscan.io/address/0x8004A818BFB912233c491871b3d84c89A494BD9e");
  const usdc = page.getByRole("link", { name: "0x036CbD53842c5426634e7929541eC2318f3dCF7e" });
  await expect(usdc).toHaveAttribute("href", "https://sepolia.basescan.org/address/0x036CbD53842c5426634e7929541eC2318f3dCF7e");
  for (const link of [registry, usdc]) expect(await link.evaluate((el) => el.getClientRects().length)).toBe(1);
});
