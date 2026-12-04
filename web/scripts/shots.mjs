import { chromium } from "@playwright/test";
import { mkdirSync } from "node:fs";

const base = process.env.BASE_URL ?? "http://localhost:4317";
const out = process.argv[2] ?? "shots";
const pages = (process.env.PAGES ?? "/,/agents/ai-bull,/agents/momentum-v2,/agents/momentum,/safety,/portfolio?address=0x5A6b7C8d9E0f1A2b3C4d5E6f7A8b9C0d1E2f3A4b,/portfolio?address=0x6F7B40Bdc6BcF6963c84d411bf3388E104A1C1c4").split(",");
const widths = [1440, 390];
const themes = ["light", "dark"];
mkdirSync(out, { recursive: true });

const browser = await chromium.launch({ ...(process.env.CHROME_CHANNEL ? { channel: process.env.CHROME_CHANNEL } : {}), args: process.env.CHROME_ARGS ? [process.env.CHROME_ARGS] : [] });
for (const w of widths) {
  for (const theme of themes) {
    const ctx = await browser.newContext({ viewport: { width: w, height: w > 500 ? 900 : 844 }, deviceScaleFactor: w > 500 ? 1 : 2, colorScheme: theme });
    const page = await ctx.newPage();
    if (process.env.VERCEL_BYPASS) await page.goto(`${base}/?x-vercel-protection-bypass=${process.env.VERCEL_BYPASS}&x-vercel-set-bypass-cookie=true`);
    for (const p of pages) {
      const url = base + p + (p.includes("?") ? "&" : "?") + "theme=" + theme;
      await page.goto(url, { waitUntil: "networkidle" });
      await page.waitForTimeout(400);
      const name = (p === "/" ? "market" : p.replace(/^\//, "").replace(/[/?=]/g, "_").slice(0, 40)) + `-${w}-${theme}.png`;
      await page.screenshot({ path: `${out}/${name}`, fullPage: true });
      console.log(name);
    }
    await ctx.close();
  }
}
await browser.close();
