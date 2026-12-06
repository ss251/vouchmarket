import { expect, type Page, test } from "@playwright/test";
import { fmtStamp } from "../lib/format";
import { stubWallet } from "./wallet";

const MOCK = "http://localhost:18791";
const HOLDER = "0x5A6b7C8d9E0f1A2b3C4d5E6f7A8b9C0d1E2f3A4b";
const SPONSOR = "0x6F7B40Bdc6BcF6963c84d411bf3388E104A1C1c4";

test.beforeEach(async ({ page, request }) => {
  await request.post(`${MOCK}/__reset`);
  await page.addInitScript(stubWallet);
});

test("market shows IPOs, the leaderboard, refusals as plainly as fills, and the delisted shelf", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Continuous Clearing Auction on Uniswap" })).toBeVisible();
  await expect(page.getByText("MOMENTUM-V2").first()).toBeVisible();
  await expect(page.getByText("AI-BULL").first()).toBeVisible();
  await expect(page.locator("[data-trade-status=refused]").first()).toBeVisible();
  await expect(page.locator("[data-trade-status=filled]").first()).toBeVisible();
  await expect(page.getByText("Asset outside the charter").first()).toBeVisible();
  await expect(page.getByText(/its 12 holders were paid 6,632\.32 USDC/)).toBeVisible();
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

test("sell shares with a quote priced in shares", async ({ page }) => {
  await page.goto("/agents/ai-bull");
  await page.getByRole("tab", { name: "Sell AI-BULL" }).click();
  await expect(page.locator("#amount")).toHaveValue("100");
  const quoted = page.waitForRequest((r) => r.url().endsWith("/v1/agents/ai-bull/quote"));
  await page.getByRole("button", { name: "Get a quote" }).click();
  expect((await quoted).postDataJSON()).toMatchObject({ side: "sell", amount: "100", amountIn: "shares" });
  await expect(page.getByText("126.48 USDC")).toBeVisible();
  await page.getByRole("button", { name: "Confirm in wallet" }).click();
  await expect(page.getByText("Sold 100 AI-BULL.")).toBeVisible();
});

test("a bidder claims IPO shares and the refund", async ({ page, request }) => {
  await request.post(`${MOCK}/__state`, { data: { claimable: true } });
  await page.goto(`/portfolio?address=${HOLDER}`);
  await page.getByRole("button", { name: "Claim" }).click();
  await expect(page.getByText("Claimed 485.40 shares and 12.30 USDC back.")).toBeVisible();
  const sent = await page.evaluate(() => (window as unknown as { __calls: { method: string }[] }).__calls.filter((c) => c.method === "eth_sendTransaction").length);
  expect(sent).toBe(1);
});

test("a sponsor denies a held trade", async ({ page }) => {
  await page.goto(`/portfolio?address=${SPONSOR}`);
  const submitted = page.waitForRequest((r) => r.url().endsWith("/v1/approvals/apr_7/submit"));
  await page.getByRole("button", { name: "Deny" }).click();
  expect((await submitted).postDataJSON()).toMatchObject({ decision: "deny" });
  await expect(page.getByText("Denied; the trade will not settle.")).toBeVisible();
});

test("a new trade arrives on the stream without a reload", async ({ page, request }) => {
  await page.goto("/agents/ai-bull");
  await expect(page.locator("[data-live=stream]")).toHaveText("Live");
  await page.evaluate(() => ((window as unknown as { __same: boolean }).__same = true));
  await request.post(`${MOCK}/__emit`);
  await expect(page.getByText(/Live test: Apple broke out/)).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { __same?: boolean }).__same)).toBe(true);
});

test("polling /v1/events takes over when the stream is refused", async ({ page, request }) => {
  await request.post(`${MOCK}/__state`, { data: { streamDown: true } });
  await page.goto("/agents/ai-bull");
  await expect(page.locator("[data-live=polling]")).toHaveText("Live, checked every 5 s");
  await page.evaluate(() => ((window as unknown as { __same: boolean }).__same = true));
  const polled = page.waitForRequest((r) => /\/v1\/events\?.*after=/.test(r.url()));
  await request.post(`${MOCK}/__emit`);
  await polled;
  await expect(page.getByText(/Live test: Apple broke out/)).toBeVisible({ timeout: 15_000 });
  expect(await page.evaluate(() => (window as unknown as { __same?: boolean }).__same)).toBe(true);
});

test("a sponsor approves a held trade without gas", async ({ page }) => {
  await page.goto(`/portfolio?address=${SPONSOR}`);
  await expect(page.getByText("Waiting for you")).toBeVisible();
  await page.getByRole("button", { name: "Approve" }).click();
  await expect(page.getByText(/Approved; the trade settles/)).toBeVisible();
});

test("a holder redeems a delisted agent at NAV", async ({ page }) => {
  await page.goto(`/portfolio?address=${HOLDER}`);
  await page.getByRole("button", { name: /Redeem 385\.60 USDC/ }).click();
  await expect(page.getByText(/Redeemed 500 shares for 385\.60 USDC/)).toBeVisible();
});

test("the refusals page lists every stopped trade with its rule", async ({ page }) => {
  await page.goto("/safety");
  await expect(page.getByRole("heading", { name: "Refused on-chain" })).toBeVisible();
  await expect(page.locator("[data-trade-status=refused]")).toHaveCount(4);
  await expect(page.getByText("Stale price").first()).toBeVisible();
  await expect(page.getByText("What the treasury's policy does not cover")).toBeVisible();
  await expect(page.getByText(/can never withdraw/)).toHaveCount(0);
});

test("phone width keeps the nav and the refusals readable", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/agents/ai-bull");
  await expect(page.getByRole("navigation", { name: "Main" }).last()).toBeVisible();
  await expect(page.getByRole("banner").getByRole("button", { name: "Your wallet principal.vouchmarket.eth" })).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  await expect(page.getByText("Price outside the band")).toBeVisible();
});

test("a fresh deployment with no listed agent, no IPO yet and no Hyperliquid market still renders", async ({ page, request }) => {
  await request.post(`${MOCK}/__state`, { data: { fresh: true } });
  await page.goto("/");
  await expect(page.getByText("No agent has listed yet.")).toBeVisible();
  await expect(page.getByText("No Hyperliquid check").first()).toBeVisible();
  await expect(page.getByText("NaN")).toHaveCount(0);
  await page.goto("/agents/momentum-v2");
  await expect(page.getByRole("heading", { name: "Its IPO is not on-chain yet" })).toBeVisible();
  await expect(page.getByText("Who can do what")).toBeVisible();
});

test("a stream that opens but stays silent falls back to polling once it misses an event", async ({ page, request }) => {
  await request.post(`${MOCK}/__state`, { data: { streamSilent: true } });
  await page.goto("/agents/ai-bull");
  await expect(page.locator("[data-live=stream]")).toHaveText("Live");
  await page.evaluate(() => ((window as unknown as { __same: boolean }).__same = true));
  await request.post(`${MOCK}/__emit`);
  await expect(page.getByText(/Live test: Apple broke out/)).toBeVisible({ timeout: 45_000 });
  await expect(page.locator("[data-live=polling]")).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { __same?: boolean }).__same)).toBe(true);
});

test("the live feed words an IPO's opening and its ending as two different events", async ({ page, request }) => {
  await request.post(`${MOCK}/__emit-ipo`, { data: { status: "auction" } });
  await request.post(`${MOCK}/__emit-ipo`, { data: { status: "ended" } });
  await page.goto("/");
  const bull = page.locator("section[aria-labelledby=feed] li").filter({ has: page.locator("[data-ipo-status]") }).filter({ hasText: "ai-bull" });
  await expect(bull).toHaveCount(2);
  await expect(bull.filter({ hasText: "Opened its IPO auction" })).toHaveCount(1);
  await expect(bull.filter({ hasText: "Its IPO auction ended" })).toHaveCount(1);
  await expect(page.getByText(/Cleared at 1\.1398 USDC; 8,000 of 8,000 shares sold, 9,000 USDC raised/)).toBeVisible();
});

test("the live feed and an agent's trades show a record once however often the API sends it", async ({ page, request }) => {
  await request.post(`${MOCK}/__emit-repeats`);
  await page.goto("/");
  const feed = page.locator("section[aria-labelledby=feed]");
  await expect(feed.locator("[data-delisting]")).toHaveCount(1);
  await expect(feed.getByText(/a share; 7,400 USDC paid to 14 holders\./)).toBeVisible();
  const sale = feed.locator("[data-trade-status=filled]").filter({ hasText: "sold 21.3483 tCOIN" });
  await expect(sale).toHaveCount(1);
  await expect(sale).toContainText("The guardian sold the whole tCOIN balance after delisting.");
  const listed = feed.locator("li").filter({ has: page.locator("[data-ipo-status=listed]") }).filter({ hasText: "fedwatch" });
  await expect(listed).toHaveCount(1);
  const listedAt = (await listed.locator("time").getAttribute("datetime"))!;
  expect(Math.round((Date.now() - Date.parse(listedAt)) / 3_600_000)).toBe(5);
  await expect(listed.locator("time")).toHaveText(fmtStamp(listedAt));
  await expect(feed.locator("li").filter({ hasText: "fedwatch was listed" })).toHaveCount(0);
  await page.goto("/agents/momentum");
  await expect(page.locator("[data-trade-status=filled]").filter({ hasText: "sold 21.3483 tCOIN" })).toHaveCount(1);
});

test("a listed agent whose share price is not read yet can still be quoted", async ({ page, request }) => {
  await request.post(`${MOCK}/__state`, { data: { noSharePrice: true } });
  await page.goto("/agents/ai-bull");
  await expect(page.getByText("The pool's price is not read yet; a quote gives the exact price.")).toBeVisible();
  await page.getByRole("button", { name: "Get a quote" }).click();
  await expect(page.getByText("Uniswap v4 AI-BULL/USDC")).toBeVisible();
  await expect(page.getByText("NaN")).toHaveCount(0);
});

test("the ENS card links the ERC-8004 entry, words ENSIP-28 plainly, and the browser re-reads the ENSIP-25 key", async ({ page }) => {
  await page.goto("/agents/ai-bull");
  await expect(page.getByRole("link", { name: "ERC-8004 #11530 · 8004scan" })).toHaveAttribute("href", "https://www.8004scan.io/agents/sepolia/11530");
  const ensip28 = page.locator('[data-check="treasury-consent"]');
  await expect(ensip28).toContainText("Treasury account (ENSIP-28)");
  await expect(ensip28).toContainText("the Bloxchain treasury can't sign under ERC-1271 yet");
  await expect(ensip28.getByRole("img", { name: "Note" })).toBeVisible();
  await expect(page.locator('[data-check="erc8004"]').getByRole("img", { name: "Passes" })).toBeVisible();
  await page.getByRole("button", { name: "Check it on Sepolia yourself" }).click();
  const row = page.getByRole("listitem").filter({ hasText: "agent-registration[0x0001000003aa36a7148004a818bfb912233c491871b3d84c89a494bd9e][11530]" });
  await expect(row).toContainText("matches");
  await expect(page.getByText(/^Block \d+ · resolver 0x[0-9a-fA-F]{4}…[0-9a-fA-F]{4}$/)).toBeVisible();
  await expect(page.getByRole("status").getByText("differs")).toHaveCount(0);
});

test("a delisted agent's ERC-8004 entry reads inactive and links the API's 8004scan page", async ({ page, request }) => {
  await request.post(`${MOCK}/__state`, { data: { erc8004Inactive: true } });
  await page.goto("/agents/ai-bull");
  await expect(page.getByRole("link", { name: "ERC-8004 #11530 · inactive · 8004scan" })).toHaveAttribute("href", "https://8004scan.io/agents/sepolia/11530");
});

test("ENS check details keep keys, hashes, dates and URLs whole and short", async ({ page, request }) => {
  await request.post(`${MOCK}/__state`, { data: { liveDetails: true } });
  await page.goto("/agents/ai-bull");
  const consent = page.locator('[data-check="treasury-consent"]');
  await expect(consent).toContainText("Accounts listed with consent (ENSIP-28)");
  await expect(consent.getByText("0xe178…47F7", { exact: true })).toHaveAttribute("title", "0xe178F052f59F8537131F10608F96575beFA847F7");
  await expect(consent).not.toContainText("0xe178F052f59F8537131F10608F96575beFA847F7");
  await expect(consent.getByText("2027-12-04", { exact: true })).toHaveClass(/whitespace-nowrap/);
  await expect(page.locator('[data-check="charter-hash"]').getByText("0x1b5d…a96b", { exact: true })).toHaveClass(/font-mono/);
  const endpoint = page.locator('[data-check="endpoint"]');
  await expect(endpoint.locator("span.font-mono[title='https://vouch-api-production-3bd738b5.up.railway.app/mcp/ai-bull']")).toBeVisible();
  await expect(endpoint.getByText("https://vouch-api-production-3bd738b5", { exact: true })).toHaveClass(/whitespace-nowrap/);
  await expect(page.locator("[data-check]").filter({ hasText: "..." })).toHaveCount(0);
});

test("an agent with no ERC-8004 entry shows no registry link", async ({ page, request }) => {
  await request.post(`${MOCK}/__state`, { data: { noErc8004: true } });
  await page.goto("/agents/ai-bull");
  await expect(page.locator('[data-check="erc8004"]')).toBeVisible();
  await expect(page.getByRole("link", { name: /8004scan/ })).toHaveCount(0);
});

test("primary names stand in for addresses in Who can do what, the portfolio and the wallet chip", async ({ page }) => {
  await page.goto("/agents/ai-bull");
  const roles = page.locator("section").filter({ has: page.getByRole("heading", { name: "Who can do what" }) });
  await expect(roles.getByRole("link", { name: "principal.vouchmarket.eth" })).toHaveAttribute("href", `https://sepolia.etherscan.io/address/${SPONSOR}`);
  const chip = page.getByRole("banner").getByRole("button", { name: "Your wallet principal.vouchmarket.eth" });
  await expect(chip).toHaveAttribute("title", SPONSOR);
  await chip.click();
  await expect(page.getByRole("dialog", { name: "Your wallet" }).getByRole("link", { name: "Your portfolio" })).toHaveAttribute("href", `/portfolio?address=${SPONSOR}`);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("link", { name: "ai-bull.vouchmarket.eth" }).first()).toBeVisible();
  await expect(page.getByRole("link", { name: "sentinel.vouchmarket.eth" })).toHaveAttribute("title", "0xB431A71E6a7BE8eCF537C9c45d185fedeae48Bcf");
  await expect(page.getByText("Treasury", { exact: true }).locator("..").getByRole("link")).toHaveText(/^0x/);
  await page.goto(`/portfolio?address=${SPONSOR}`);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("principal.vouchmarket.eth");
  await expect(page.getByRole("button", { name: "Your wallet principal.vouchmarket.eth" })).toHaveAttribute("title", SPONSOR);
});

// Every long hex word (an address, a hash) that a revert string draws: the lines it takes, whether the bracket or comma
// after it sits on its line, how wide it is drawn, and how wide its whole value would be in its own type.
const revertWords = (page: Page) => page.evaluate(() => {
  const pen = document.createElement("canvas").getContext("2d")!;
  const out: { lines: number; closed: boolean; drawn: number; whole: number }[] = [];
  for (const el of document.querySelectorAll<HTMLElement>("span[title]")) {
    if (!/^0x[0-9a-fA-F]{40,}$/.test(el.title) || el.textContent !== el.title) continue;
    // The page's own data script holds the same strings; only a word that is drawn has a place on a line.
    const boxes = [...el.getClientRects()];
    if (!boxes.length) continue;
    const after = el.nextSibling;
    let closed = true;
    if (after?.nodeType === Node.TEXT_NODE && after.textContent) {
      const range = document.createRange();
      range.setStart(after, 0);
      range.setEnd(after, 1);
      closed = Math.abs(range.getBoundingClientRect().top - boxes[boxes.length - 1].top) < 2;
    }
    pen.font = getComputedStyle(el).font;
    const drawn = Math.max(...boxes.map((box) => box.right)) - Math.min(...boxes.map((box) => box.left));
    out.push({ lines: new Set(boxes.map((box) => Math.round(box.top))).size, closed, drawn, whole: pen.measureText(el.title).width });
  }
  return out;
});

// The rail answers a focus on the next frame, so a check of where the page is waits for that frame to pass.
const twoFrames = (page: Page) => page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));

test("a stop at the top of a rail held by its bottom edge comes into the window when Tab reaches it, and a pointer press moves nothing", async ({ page }) => {
  await page.goto("/agents/ai-bull");
  const rail = page.getByRole("complementary");
  const first = rail.locator("button:not([disabled]), a[href], input, select").first();
  await expect(first).toBeVisible();
  // The fault needs a rail taller than the window and a main column that runs well past it, so the rail stays held
  // while the page scrolls back up. The mock's main column is short, so it is stretched.
  expect(await rail.evaluate((el) => el.getBoundingClientRect().height)).toBeGreaterThan(900);
  await rail.evaluate((el) => {
    (el.previousElementSibling as HTMLElement).style.minHeight = `${el.getBoundingClientRect().height + 2500}px`;
  });
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  // Tab from the main column's last stop lands on the rail's first.
  await rail.evaluate((el) => {
    const stops = el.previousElementSibling!.querySelectorAll<HTMLElement>("a[href], button:not([disabled]), summary, input, select");
    stops[stops.length - 1].focus({ preventScroll: true });
  });
  await page.keyboard.press("Tab");
  await expect(first).toBeFocused();
  await expect(first).toBeInViewport();

  // A press of the pointer never moves the page: if it did, the release would land on something else and the control
  // would do nothing. The press is a hand's, with the button held for a moment.
  const buy = rail.getByRole("tab", { name: /^Buy/ });
  const sell = rail.getByRole("tab", { name: /^Sell/ });
  const press = async (x: number, y: number) => {
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.waitForTimeout(110);
    await page.mouse.up();
  };
  await page.evaluate(() => window.scrollTo(0, 0));
  const home = (await sell.boundingBox())!;
  const top = Math.round(home.y);
  await expect(sell).toHaveAttribute("aria-selected", "false");
  // Cut by the window's bottom edge: the window shows the tab's top 16 px.
  await page.setViewportSize({ width: 1440, height: top + 16 });
  await press(home.x + home.width / 2, top + 8);
  expect(await page.evaluate(() => scrollY)).toBe(0);
  await expect(sell).toHaveAttribute("aria-selected", "true");
  // Whole in the 20 px between the header and the rail's own top line.
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.evaluate((y) => window.scrollTo(0, y), top - 60);
  const band = (await buy.boundingBox())!;
  expect(Math.round(band.y)).toBe(60);
  await press(band.x + band.width / 2, 80);
  expect(await page.evaluate(() => scrollY)).toBe(top - 60);
  await expect(buy).toHaveAttribute("aria-selected", "true");
  // The keyboard moves the page only for a stop the window does not show whole, and the next tab is in full view.
  await page.keyboard.press("Tab");
  await expect(sell).toBeFocused();
  await twoFrames(page);
  expect(await page.evaluate(() => scrollY)).toBe(top - 60);
});

test("the page stays where it was left when its tab is shown again, though a rail stop holds the focus out of the window", async ({ page, context }) => {
  await page.setViewportSize({ width: 1440, height: 600 });
  await page.goto("/agents/ai-bull");
  const rail = page.getByRole("complementary");
  const spend = rail.locator("input").first();
  const sell = rail.getByRole("tab", { name: /^Sell/ });
  await expect(spend).toBeVisible();
  // Playwright keeps every page focused. With that off, another tab brought to the front takes the focus for real, and
  // the browser hands it back to the same stop when this tab returns.
  const session = await context.newCDPSession(page);
  await session.send("Emulation.setFocusEmulationEnabled", { enabled: false });
  const leaveAndReturn = async () => {
    const other = await context.newPage();
    await other.bringToFront();
    await page.waitForTimeout(300);
    await page.bringToFront();
    await other.close();
    await page.waitForTimeout(500);
  };
  const holdsFocus = (el: Element) => document.activeElement === el;
  // A field that was typed in, then scrolled out of the window.
  await spend.click();
  await page.keyboard.type("5");
  const left = Math.round((await spend.boundingBox())!.y) + 100;
  await page.evaluate((y) => window.scrollTo(0, y), left);
  expect(await page.evaluate(() => scrollY)).toBe(left);
  await expect(spend).not.toBeInViewport();
  await leaveAndReturn();
  expect(await spend.evaluate(holdsFocus)).toBe(true);
  expect(await page.evaluate(() => scrollY)).toBe(left);
  // A stop that Tab reached, then scrolled out of the window.
  await page.evaluate(() => window.scrollTo(0, 0));
  await rail.getByRole("tab", { name: /^Buy/ }).focus();
  await page.keyboard.press("Tab");
  expect(await sell.evaluate(holdsFocus)).toBe(true);
  await twoFrames(page);
  await page.evaluate((y) => window.scrollTo(0, y), left);
  await expect(sell).not.toBeInViewport();
  await leaveAndReturn();
  expect(await sell.evaluate(holdsFocus)).toBe(true);
  expect(await page.evaluate(() => scrollY)).toBe(left);
});

test("on a phone a revert string on the refusals page breaks after its bracket, never inside an address", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/safety");
  await expect(page.locator("[data-trade-status=refused]")).toHaveCount(4);
  const words = await revertWords(page);
  expect(words.length).toBeGreaterThanOrEqual(2);
  for (const word of words) {
    expect(word).toMatchObject({ lines: 1, closed: true });
    // At this width the whole address is drawn.
    expect(word.drawn).toBeGreaterThan(word.whole - 2);
  }
});

test("on a phone narrower than 375 px an address in a revert string shows its two ends on one line and keeps its whole value", async ({ page }) => {
  for (const width of [360, 320]) {
    await page.setViewportSize({ width, height: 740 });
    for (const path of ["/safety", "/"]) {
      await page.goto(path);
      await expect(page.locator("[data-trade-status=refused]").first()).toBeVisible();
      const words = await revertWords(page);
      expect(words.length, `${path} at ${width}`).toBeGreaterThanOrEqual(2);
      for (const word of words) {
        expect(word, `${path} at ${width}`).toMatchObject({ lines: 1, closed: true });
        expect(word.drawn, `${path} at ${width}`).toBeLessThan(word.whole * 0.6);
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), `${path} at ${width}`).toBeLessThanOrEqual(0);
    }
  }
});

test("the site has an icon: every page names one, and /favicon.ico answers a browser that asks unprompted", async ({ page, request }) => {
  await page.goto("/safety");
  const named = await page.locator('link[rel="icon"], link[rel="apple-touch-icon"]').evaluateAll((links) => links.map((link) => ({ rel: link.getAttribute("rel"), href: (link as HTMLLinkElement).href })));
  expect(named.map((icon) => icon.rel).sort()).toEqual(["apple-touch-icon", "icon", "icon"]);
  for (const icon of named) {
    const got = await request.get(icon.href);
    expect(got.status(), icon.href).toBe(200);
    expect(got.headers()["content-type"], icon.href).toMatch(/^image\//);
  }
  const ico = await request.get("/favicon.ico");
  expect(ico.status()).toBe(200);
  expect([...(await ico.body()).subarray(0, 4)]).toEqual([0, 0, 1, 0]);
});

test("the ENS links and an address ease their colour under the pointer, as every other link does", async ({ page }) => {
  await page.goto("/agents/ai-bull");
  const eases = (el: Element) => { const style = getComputedStyle(el); return `${style.transitionProperty} ${style.transitionDuration}`; };
  for (const link of [page.getByRole("link", { name: "Open in ENS" }), page.getByRole("link", { name: /8004scan/ })]) {
    expect(await link.evaluate(eases)).toMatch(/^color\b.* 0\.14s/);
  }
  await page.goto("/agents");
  expect(await page.getByRole("link", { name: "0x8004A8…94BD9e" }).evaluate(eases)).toMatch(/^color\b.* 0\.14s/);
});

test("no words on any page are set smaller than 11.5 px", async ({ page }) => {
  for (const path of ["/", "/agents/ai-bull", "/safety", "/portfolio", "/agents"]) {
    await page.goto(path);
    const small = await page.evaluate(() => {
      const found = new Set<string>();
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const el = node.parentElement;
        const words = node.textContent?.trim();
        if (!el || !words || el.closest("script, style, noscript") || !el.getClientRects().length) continue;
        const size = parseFloat(getComputedStyle(el).fontSize);
        if (size < 11.5) found.add(`${size}px "${words.slice(0, 30)}"`);
      }
      return [...found];
    });
    expect(small, path).toEqual([]);
  }
});

test("at desktop width the header's mark and its wallet button stand on the page's own edges", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  const banner = page.getByRole("banner");
  const mark = await banner.getByRole("link", { name: "VouchMarket" }).boundingBox();
  const wallet = await banner.getByRole("button", { name: /wallet/i }).boundingBox();
  const content = await page.getByRole("main").evaluate((main) => {
    const pad = parseFloat(getComputedStyle(main).paddingLeft);
    const box = main.getBoundingClientRect();
    return { left: box.left + pad, right: box.right - pad };
  });
  expect(Math.abs(mark!.x - content.left)).toBeLessThanOrEqual(1);
  expect(Math.abs(wallet!.x + wallet!.width - content.right)).toBeLessThanOrEqual(1);
});

test("a live dot beats twice when it arrives and then rests", async ({ page }) => {
  await page.goto("/agents/ai-bull");
  const beats = await page.evaluate(() => [...document.querySelectorAll("body *")].filter((el) => getComputedStyle(el).animationName === "vm-pulseDot").map((el) => getComputedStyle(el).animationIterationCount));
  expect(beats.length).toBeGreaterThan(0);
  expect([...new Set(beats)]).toEqual(["2"]);
});
