import { expect, test } from "@playwright/test";
import { stubWallet } from "./wallet";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(stubWallet);
});

test("market shows IPOs, the leaderboard, refusals as plainly as fills, and the delisted shelf", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "IPOs" })).toBeVisible();
  await expect(page.getByText("MOMENTUM-V2").first()).toBeVisible();
  await expect(page.getByText("AI-BULL").first()).toBeVisible();
  await expect(page.locator("[data-trade-status=refused]").first()).toBeVisible();
  await expect(page.locator("[data-trade-status=filled]").first()).toBeVisible();
  await expect(page.getByText("Asset outside the charter").first()).toBeVisible();
  await expect(page.getByText(/Paid \$6,632 to 12 holders/)).toBeVisible();
  await expect(page.getByText("Demo data")).toHaveCount(0);
});

test("bid in a live IPO through the wallet", async ({ page }) => {
  await page.goto("/agents/momentum-v2");
  await expect(page.getByText("Clearing price").first()).toBeVisible();
  await page.getByRole("button", { name: "Review bid in wallet" }).click();
  await expect(page.getByText(/Bid placed: about 490.19 shares/)).toBeVisible();
  const sent = await page.evaluate(() => (window as unknown as { __calls: { method: string }[] }).__calls.filter((c) => c.method === "eth_sendTransaction").length);
  expect(sent).toBe(2);
});

test("buy shares with a quote, a Permit2 signature and a swap", async ({ page }) => {
  await page.goto("/agents/ai-bull");
  await page.getByRole("button", { name: "Get a quote" }).click();
  await expect(page.getByText("Uniswap v4 AI-BULL/USDC")).toBeVisible();
  await page.getByRole("button", { name: "Confirm in wallet" }).click();
  await expect(page.getByText(/Bought about 196.62 AI-BULL/)).toBeVisible();
  const methods = await page.evaluate(() => (window as unknown as { __calls: { method: string }[] }).__calls.map((c) => c.method));
  expect(methods).toContain("eth_signTypedData_v4");
});

test("a sponsor approves a held trade without gas", async ({ page }) => {
  await page.goto("/portfolio?address=0x6F7B40Bdc6BcF6963c84d411bf3388E104A1C1c4");
  await expect(page.getByText("Waiting for you")).toBeVisible();
  await page.getByRole("button", { name: "Approve" }).click();
  await expect(page.getByText(/Approved; the trade settles/)).toBeVisible();
});

test("a holder redeems a delisted agent at NAV", async ({ page }) => {
  await page.goto("/portfolio?address=0x5A6b7C8d9E0f1A2b3C4d5E6f7A8b9C0d1E2f3A4b");
  await page.getByRole("button", { name: /Redeem \$385.60/ }).click();
  await expect(page.getByText(/Redeemed 500 shares for \$385.60/)).toBeVisible();
});

test("the refusals page lists every stopped trade with its rule", async ({ page }) => {
  await page.goto("/safety");
  await expect(page.getByRole("heading", { name: "Refused on-chain" })).toBeVisible();
  await expect(page.locator("[data-trade-status=refused]")).toHaveCount(4);
  await expect(page.getByText("Stale price").first()).toBeVisible();
});

test("phone width keeps the nav and the refusals readable", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/agents/ai-bull");
  await expect(page.getByRole("navigation", { name: "Main" }).last()).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  await expect(page.getByText("Price outside the band")).toBeVisible();
});
