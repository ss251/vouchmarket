import { expect, type Page, test } from "@playwright/test";
import { ALPHA, BETA, announcedWallets, batchingWallet, metaMaskOffSepolia } from "./wallet";

const MOCK = "http://localhost:18791";
const HOLDER = "0x5A6b7C8d9E0f1A2b3C4d5E6f7A8b9C0d1E2f3A4b";

type Call = { method: string; params: unknown[] };
const calls = (page: Page) => page.evaluate(() => (window as unknown as { __calls: Call[] }).__calls);
const named = (list: Call[], method: string) => list.filter((c) => c.method === method);
type SendCalls = { atomicRequired: boolean; chainId: string; calls: { to: string; data: string; value: string }[]; capabilities?: { paymasterService?: { url: string; optional: boolean } } };

test.beforeEach(async ({ request }) => {
  await request.post(`${MOCK}/__reset`);
});

const sponsorship = (page: Page, enabled: boolean) => page.route("**/api/paymaster", (route) => route.fulfill({ json: { enabled, chainId: 11155111 } }));

test("a bid goes to the wallet as one atomic EIP-5792 batch with Alchemy's paymaster attached", async ({ page }) => {
  await page.addInitScript(batchingWallet({ paymaster: true }));
  await sponsorship(page, true);
  await page.goto("/agents/momentum-v2");
  await page.getByRole("button", { name: "Review bid in wallet" }).click();
  await expect(page.getByText(/Bid placed: about 490.19 shares/)).toBeVisible();
  const list = await calls(page);
  expect(named(list, "eth_sendTransaction")).toHaveLength(0);
  const batches = named(list, "wallet_sendCalls");
  expect(batches).toHaveLength(1);
  const batch = batches[0]!.params[0] as SendCalls;
  expect(batch).toMatchObject({ atomicRequired: true, chainId: "0xaa36a7" });
  expect(batch.calls).toHaveLength(2);
  expect(batch.capabilities?.paymasterService).toEqual({ url: expect.stringMatching(/^http:\/\/localhost:\d+\/api\/paymaster$/), optional: true });
  await expect(page.getByRole("link", { name: /^0xefefefef/ })).toBeVisible();
});

test("without a gas policy on the server the batch carries no paymaster", async ({ page }) => {
  await page.addInitScript(batchingWallet({ paymaster: true }));
  await sponsorship(page, false);
  await page.goto("/agents/momentum-v2");
  await page.getByRole("button", { name: "Review bid in wallet" }).click();
  await expect(page.getByText(/Bid placed/)).toBeVisible();
  const batch = named(await calls(page), "wallet_sendCalls")[0]!.params[0] as SendCalls;
  expect(batch.capabilities).toBeUndefined();
});

test("a refused paymaster retries the batch once without it", async ({ page }) => {
  await page.addInitScript(batchingWallet({ paymaster: true, refusePaymaster: true }));
  await sponsorship(page, true);
  await page.goto("/agents/momentum-v2");
  await page.getByRole("button", { name: "Review bid in wallet" }).click();
  await expect(page.getByText(/Bid placed/)).toBeVisible();
  const list = await calls(page);
  const batches = named(list, "wallet_sendCalls").map((c) => c.params[0] as SendCalls);
  expect(batches).toHaveLength(2);
  expect(batches[0]!.capabilities?.paymasterService).toBeTruthy();
  expect(batches[1]!.capabilities).toBeUndefined();
  expect(named(list, "eth_sendTransaction")).toHaveLength(0);
});

test("a smart account with no ETH whose paymaster is refused says so after one retry, with no step-by-step fallback", async ({ page }) => {
  await page.addInitScript(batchingWallet({ paymaster: true, refusePaymaster: true, noGas: true }));
  await sponsorship(page, true);
  await page.goto("/agents/momentum-v2");
  await page.getByRole("button", { name: "Review bid in wallet" }).click();
  await expect(page.getByText("This wallet needs Sepolia ETH for gas, which VouchMarket couldn't cover here. Nothing was sent.")).toBeVisible();
  const list = await calls(page);
  expect(named(list, "wallet_sendCalls")).toHaveLength(2);
  expect(named(list, "eth_sendTransaction")).toHaveLength(0);
});

test("a wallet that refuses the batch falls back to one transaction at a time", async ({ page }) => {
  await page.addInitScript(batchingWallet({ refuseBatch: true }));
  await page.goto("/agents/momentum-v2");
  await page.getByRole("button", { name: "Review bid in wallet" }).click();
  await expect(page.getByText(/Bid placed: about 490.19 shares/)).toBeVisible();
  const list = await calls(page);
  expect(named(list, "wallet_sendCalls")).toHaveLength(1);
  expect(named(list, "eth_sendTransaction")).toHaveLength(2);
});

test("cancelling the batch in the wallet sends nothing and does not fall back", async ({ page }) => {
  await page.addInitScript(batchingWallet({ reject: true }));
  await page.goto("/agents/momentum-v2");
  await page.getByRole("button", { name: "Review bid in wallet" }).click();
  await expect(page.getByText("You cancelled in the wallet. Nothing was sent.")).toBeVisible();
  expect(named(await calls(page), "eth_sendTransaction")).toHaveLength(0);
});

test("closing Reown's prompt aborts the request, which counts as a cancel and does not fall back", async ({ page }) => {
  await page.addInitScript(batchingWallet({ paymaster: true, abort: true }));
  await page.goto("/agents/momentum-v2");
  await page.getByRole("button", { name: "Review bid in wallet" }).click();
  await expect(page.getByText("You cancelled in the wallet. Nothing was sent.")).toBeVisible();
  const list = await calls(page);
  expect(named(list, "wallet_sendCalls")).toHaveLength(1);
  expect(named(list, "eth_sendTransaction")).toHaveLength(0);
});

test("claim and redeem go through the same batched path", async ({ page, request }) => {
  await page.addInitScript(batchingWallet());
  await request.post(`${MOCK}/__state`, { data: { claimable: true } });
  await page.goto(`/portfolio?address=${HOLDER}`);
  await page.getByRole("button", { name: "Claim" }).click();
  await expect(page.getByText("Claimed 485.40 shares and 12.30 USDC back.")).toBeVisible();
  await page.getByRole("button", { name: /Redeem 385\.60 USDC/ }).click();
  await expect(page.getByText(/Redeemed 500 shares for 385\.60 USDC/)).toBeVisible();
  const list = await calls(page);
  const batches = named(list, "wallet_sendCalls").map((c) => c.params[0] as SendCalls);
  expect(batches.map((b) => b.calls.length)).toEqual([1, 1]);
  expect(batches.every((b) => b.atomicRequired === false)).toBe(true);
  expect(named(list, "eth_sendTransaction")).toHaveLength(0);
});

test("two wallets announced over EIP-6963 both show in the connect sheet, and the one picked does the work", async ({ page }) => {
  await page.addInitScript(announcedWallets);
  await page.goto("/agents/momentum-v2");
  await page.getByRole("button", { name: "Connect wallet", exact: true }).click();
  const sheet = page.getByRole("dialog", { name: "Connect a wallet" });
  await expect(sheet.getByRole("button", { name: "Alpha Wallet" })).toBeVisible();
  await expect(sheet.getByRole("button", { name: "Beta Wallet" })).toBeVisible();
  await sheet.getByRole("button", { name: "Beta Wallet" }).click();
  await expect(sheet).toBeHidden();
  await expect(page.getByRole("button", { name: /^Your wallet / })).toHaveAttribute("title", BETA);
  await page.getByRole("button", { name: "Review bid in wallet" }).click();
  await expect(page.getByText(/Bid placed/)).toBeVisible();
  const all = (await calls(page)) as unknown as { alpha: Call[]; beta: Call[] };
  expect(named(all.beta, "eth_sendTransaction")).toHaveLength(2);
  expect(named(all.alpha, "eth_requestAccounts")).toHaveLength(0);
  expect(named(all.alpha, "eth_sendTransaction")).toHaveLength(0);
});

test("a bid with nothing connected asks which wallet, then carries on with it", async ({ page }) => {
  await page.addInitScript(announcedWallets);
  await page.goto("/agents/momentum-v2");
  await page.getByRole("button", { name: "Review bid in wallet" }).click();
  const sheet = page.getByRole("dialog", { name: "Connect a wallet" });
  await sheet.getByRole("button", { name: "Alpha Wallet" }).click();
  await expect(page.getByText(/Bid placed/)).toBeVisible();
  const all = (await calls(page)) as unknown as { alpha: Call[]; beta: Call[] };
  expect(named(all.alpha, "eth_sendTransaction")).toHaveLength(2);
  expect((all.alpha.find((c) => c.method === "eth_sendTransaction")!.params[0] as { from: string }).from.toLowerCase()).toBe(ALPHA.toLowerCase());
  expect(named(all.beta, "eth_sendTransaction")).toHaveLength(0);
});

test("closing the connect sheet stops the bid and says nothing was sent", async ({ page }) => {
  await page.addInitScript(announcedWallets);
  await page.goto("/agents/momentum-v2");
  await page.getByRole("button", { name: "Review bid in wallet" }).click();
  await page.getByRole("dialog", { name: "Connect a wallet" }).getByRole("button", { name: "Close" }).click();
  await expect(page.getByText("You closed the wallet picker. Nothing was sent.")).toBeVisible();
});

test("the wallet chip opens the account sheet with balances, the portfolio and a disconnect that sticks", async ({ page }) => {
  await page.addInitScript(batchingWallet());
  await page.goto("/");
  const chip = page.getByRole("button", { name: /^Your wallet / });
  await chip.click();
  const sheet = page.getByRole("dialog", { name: "Your wallet" });
  await expect(sheet.getByText("Test USDC", { exact: true })).toBeVisible();
  await expect(sheet.getByRole("link", { name: "Your portfolio" })).toHaveAttribute("href", /\/portfolio\?address=0x6F7B/);
  await sheet.getByRole("button", { name: "Disconnect" }).click();
  await expect(page.getByRole("button", { name: "Connect wallet", exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("button", { name: "Connect wallet", exact: true })).toBeVisible();
});

test("phone width: the connect sheet fits and lists both wallets", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(announcedWallets);
  await page.goto("/agents/ai-bull");
  await page.getByRole("button", { name: "Connect wallet", exact: true }).click();
  const sheet = page.getByRole("dialog", { name: "Connect a wallet" });
  await expect(sheet.getByRole("button", { name: "Beta Wallet" })).toBeVisible();
  const box = await sheet.boundingBox();
  expect(box!.width).toBeLessThanOrEqual(390);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
});

const switches = async (page: Page) => named(await calls(page), "wallet_switchEthereumChain").length;

for (const [from, chain] of [["Ethereum mainnet", "0x1"], ["a custom network", "0x64"]] as const) {
  test(`MetaMask on ${from} is asked for Sepolia once, and the sheet waits for the answer`, async ({ page }) => {
    await page.addInitScript(metaMaskOffSepolia(chain));
    await page.goto("/agents/ai-bull");
    await page.getByRole("button", { name: "Connect wallet", exact: true }).click();
    await page.getByRole("dialog").getByRole("button", { name: /MetaMask/ }).click();
    await expect.poll(() => switches(page)).toBe(1);
    await page.waitForTimeout(500);
    expect(await switches(page)).toBe(1);
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.evaluate(() => (window as unknown as { __answer: (y: boolean) => void }).__answer(true));
    await expect(page.getByRole("dialog")).toBeHidden();
    await expect(page.getByRole("button", { name: /^Your wallet/ })).toBeVisible();
    const list = await calls(page);
    expect(named(list, "wallet_switchEthereumChain")).toEqual([{ method: "wallet_switchEthereumChain", params: [{ chainId: "0xaa36a7" }] }]);
    expect(named(list, "wallet_addEthereumChain")).toHaveLength(0);
  });
}

test("declining the switch to Sepolia says so, and the wallet chip's Switch to Sepolia asks again", async ({ page }) => {
  await page.addInitScript(metaMaskOffSepolia("0x1"));
  await page.goto("/agents/ai-bull");
  await page.getByRole("button", { name: "Connect wallet", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: /MetaMask/ }).click();
  await expect.poll(() => switches(page)).toBe(1);
  await page.evaluate(() => (window as unknown as { __answer: (y: boolean) => void }).__answer(false));
  await expect(page.getByRole("dialog").getByRole("alert")).toHaveText(/You kept your wallet off Sepolia, so nothing was sent/);
  await page.getByRole("dialog").getByRole("button", { name: "Close" }).click();
  await page.getByRole("button", { name: /^Your wallet/ }).click();
  await expect(page.getByRole("dialog").getByRole("alert")).toHaveText("Your wallet is on another network. VouchMarket trades only on Sepolia.");
  await page.getByRole("button", { name: "Switch to Sepolia" }).click();
  await expect.poll(() => switches(page)).toBe(2);
  await page.evaluate(() => (window as unknown as { __answer: (y: boolean) => void }).__answer(true));
  await expect(page.getByRole("button", { name: "Switch to Sepolia" })).toBeHidden();
  expect(named(await calls(page), "wallet_addEthereumChain")).toHaveLength(0);
});
