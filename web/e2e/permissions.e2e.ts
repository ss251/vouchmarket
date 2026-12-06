import { expect, test } from "@playwright/test";
import { stubWallet } from "./wallet";

const MOCK = process.env.MOCK_API_URL ?? "http://localhost:18791";
const SESSION = "0x3Fbe8E068c42560A489023F05E7D4f87Fa0419b4";
const TUSDC = "0xe9a5187Feb5C50EA57C0CD22B8Bb1c44aC08a71A";
const DELEGATION_MANAGER = "0xdb9B1e94B5b69Df7e401DDbedE43491141047dB3";

// The stub wallet, plus ERC-7715: it answers wallet_requestExecutionPermissions the way MetaMask does,
// with a permission context and the DelegationManager that redeems it.
const erc7715 = `
  const base = window.ethereum.request;
  window.ethereum.request = async (args) => {
    if (args.method === "wallet_requestExecutionPermissions") {
      window.__calls.push(args);
      const req = args.params[0];
      return [{ ...req, context: "0x" + "c0".repeat(96), dependencies: [], delegationManager: "${DELEGATION_MANAGER}" }];
    }
    return base(args);
  };
`;

test.beforeEach(async ({ request }) => {
  await request.post(`${MOCK}/__reset`);
});

test("a principal grants an agent a capped, time-boxed permission, sees its buy, and revokes it", async ({ page, request }) => {
  await page.addInitScript(stubWallet);
  await page.addInitScript(erc7715);
  await page.goto("/agents/ai-bull");
  await expect(page.getByRole("heading", { name: "Let an agent buy AI-BULL for you" })).toBeVisible();
  await expect(page.getByLabel("Agent")).toHaveValue(SESSION);
  await page.getByLabel("Spend up to").fill("50");
  await page.getByRole("radio", { name: "1 day" }).click();
  const before = Math.floor(Date.now() / 1000);
  await page.getByRole("button", { name: "Grant permission in wallet" }).click();
  await expect(page.getByText(/Granted: up to 50\.00 USDC/)).toBeVisible();

  const asked = await page.evaluate(() => (window as unknown as { __calls: { method: string; params: unknown[] }[] }).__calls.find((c) => c.method === "wallet_requestExecutionPermissions")!.params[0]);
  const r = asked as { chainId: string; to: string; permission: { type: string; data: Record<string, unknown> }; rules: Array<{ type: string; data: { timestamp: number } }> };
  expect(r.chainId).toBe("0xaa36a7");
  expect(r.to).toBe(SESSION);
  expect(r.permission.type).toBe("erc20-token-allowance");
  expect(r.permission.data).toMatchObject({ tokenAddress: TUSDC, allowanceAmount: "0x2faf080" });
  expect(r.rules[0]!.type).toBe("expiry");
  expect(r.rules[0]!.data.timestamp).toBeGreaterThanOrEqual(before + 86_400 - 5);
  expect(r.rules[0]!.data.timestamp).toBeLessThanOrEqual(before + 86_400 + 60);
  // Started a minute back, so the grant is usable before the next block's time passes the clock.
  expect(r.permission.data["startTime"] as number).toBeLessThan(before);

  const row = page.getByTestId("permission-row").first();
  await expect(row).toContainText("0.00 of 50.00 USDC spent");
  await expect(row).toContainText("Active");

  await request.post(`${MOCK}/__permission-trade`);
  await expect(row).toContainText("Bought 15.62 AI-BULL for 20.00 USDC", { timeout: 15_000 });
  await expect(row).toContainText("20.00 of 50.00 USDC spent");

  await row.getByRole("button", { name: "Revoke" }).click();
  await expect(page.getByText("Revoked on-chain. The agent can spend nothing more with it.")).toBeVisible();
  const revoke = await page.evaluate(() => (window as unknown as { __calls: { method: string; params: Array<{ to: string }> }[] }).__calls.filter((c) => c.method === "eth_sendTransaction").at(-1)!.params[0]);
  expect(revoke.to).toBe(DELEGATION_MANAGER);
  await expect(row).toContainText("Revoked");
  await expect(row).toContainText("A request for 10.00 USDC was refused: The principal revoked this permission.");
  await expect(row.getByRole("button", { name: "Revoke" })).toHaveCount(0);
});

test("a wallet without ERC-7715 is told which wallet grants permissions", async ({ page }) => {
  await page.addInitScript(stubWallet);
  await page.goto("/agents/ai-bull");
  await page.getByRole("button", { name: "Grant permission in wallet" }).click();
  await expect(page.getByText("This wallet does not grant ERC-7715 Advanced Permissions. MetaMask 13.23 or later does.")).toBeVisible();
  const asked = await page.evaluate(() => (window as unknown as { __calls: { method: string; params: Array<{ permission: { type: string } }> }[] }).__calls.filter((c) => c.method === "wallet_requestExecutionPermissions").map((c) => c.params[0]!.permission.type));
  expect(asked).toEqual(["erc20-token-allowance", "erc20-token-periodic"]);
});

test("at phone width the grant form and the permission fit the screen", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(stubWallet);
  await page.addInitScript(erc7715);
  await page.goto("/agents/ai-bull");
  await page.getByRole("button", { name: "Grant permission in wallet" }).click();
  await expect(page.getByTestId("permission-row")).toBeVisible();
  // Measured on the card itself: the header's wallet chip already runs past 390 px on every page.
  const widest = await page.getByTestId("agent-permissions").evaluate((card) => Math.max(...[card, ...card.querySelectorAll("*")].map((el) => el.getBoundingClientRect().right)));
  expect(widest).toBeLessThanOrEqual(390);
});

test("an API that does not serve permissions yet shows no grant card", async ({ page }) => {
  await page.route("**/v1/permissions/config", (route) => route.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ error: { code: "not_found", message: "No such route." } }) }));
  await page.addInitScript(stubWallet);
  const asked = page.waitForRequest("**/v1/permissions/config");
  await page.goto("/agents/ai-bull");
  await asked;
  await expect(page.getByRole("button", { name: "Grant permission in wallet" })).toHaveCount(0);
  await expect(page.getByTestId("agent-permissions")).toHaveCount(0);
});

test("a grant from an account MetaMask did not upgrade asks for the upgrade, as an atomic EIP-5792 batch", async ({ page, request }) => {
  await request.post(`${MOCK}/__permission-not-upgraded`);
  await page.addInitScript(stubWallet);
  await page.addInitScript(erc7715);
  // MetaMask upgrades the account to its smart account and runs the batch; the API then reads the new code.
  await page.addInitScript(`
    const prev = window.ethereum.request;
    window.ethereum.request = async (args) => {
      if (args.method === "wallet_sendCalls") {
        window.__calls.push(args);
        await fetch("${MOCK}/__permission-upgraded", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
        return { id: "0xca11" };
      }
      if (args.method === "wallet_getCallsStatus") return { status: 200, receipts: [{ transactionHash: "0x" + "9".repeat(64), status: "0x1" }] };
      return prev(args);
    };
  `);
  await page.goto("/agents/ai-bull");
  await page.getByRole("button", { name: "Grant permission in wallet" }).click();
  await expect(page.getByText(/One more step below: upgrade your account/)).toBeVisible();
  const notice = page.getByTestId("permission-upgrade");
  await expect(notice).toContainText("not a MetaMask smart account on Sepolia yet");
  await notice.getByRole("button", { name: "Upgrade account in wallet" }).click();
  await expect(page.getByText("Your account is now a MetaMask smart account. The agent can use the permission.")).toBeVisible();
  await expect(page.getByTestId("permission-upgrade")).toHaveCount(0);
  const batch = await page.evaluate(() => (window as unknown as { __calls: { method: string; params: Array<Record<string, unknown>> }[] }).__calls.find((c) => c.method === "wallet_sendCalls")!.params[0]);
  expect(batch).toMatchObject({ version: "2.0.0", chainId: "0xaa36a7", atomicRequired: true });
  expect((batch!["calls"] as Array<{ to: string; data: string }>)[0]).toMatchObject({ to: TUSDC, data: expect.stringMatching(/^0x70a08231/) });
});

test("the card says what the chain lets the key do, and refuses an open delegation", async ({ page, request }) => {
  await request.post(`${MOCK}/__reset`);
  await page.addInitScript(stubWallet);
  await page.addInitScript(erc7715);
  await page.goto("/agents/ai-bull");
  const card = page.getByTestId("agent-permissions");
  await expect(card.getByTestId("permission-scope")).toContainText("can move up to the whole cap anywhere, not only into AI-BULL buys");
  await expect(card).not.toContainText("buy AI-BULL for you; shares go to your wallet");
  await card.getByRole("combobox", { name: "Agent" }).selectOption("other");
  await page.getByLabel("Agent's session key").fill("0x0000000000000000000000000000000000000a11");
  await expect(card).toContainText("That is an open delegation anyone can redeem.");
  await expect(card.getByRole("button", { name: "Grant permission in wallet" })).toBeDisabled();
});

test("a redemption that moved the money somewhere else reads as money moved, not a $0 buy", async ({ page, request }) => {
  await request.post(`${MOCK}/__reset`);
  await request.post(`${MOCK}/__permission-moved`);
  await page.addInitScript(stubWallet);
  await page.goto("/agents/ai-bull");
  const row = page.getByTestId("permission-row").first();
  await expect(row).toContainText("Moved 50.00 USDC to 0x3Fbe…19b4 outside a buy");
  await expect(row).not.toContainText("Bought 0.00 AI-BULL for 0.00 USDC");
});
