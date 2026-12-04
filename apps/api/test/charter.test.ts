import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { charterSentences } from "../src/indexer.ts";
import { example } from "./harness.ts";

const SPONSOR_RULE = "The sponsor holds no permission to withdraw the treasury. As the account's owner it could grant itself one in a single transaction, which is public on-chain but takes effect at once.";
const ROOT = join(import.meta.dir, "..", "..", "..");

describe("the charter's plain rules", () => {
  const charter = { guardian: "0x0000000000000000000000000000000000000001", expiry: 0n, maxTradeQuote: 1_000_000_000n, dailyLimitQuote: 5_000_000_000n, maxWeightBps: 4000, bandBpsOpen: 100, bandBpsClosed: 300, maxPriceAge: 600, navFloorPerShare: 850_000n, assets: [] } as never;
  test("end with the sentence of docs/api.md section 2.4, and never claim the sponsor can never withdraw", () => {
    const rules = charterSentences(charter, ["tNVDA"]);
    expect(rules.at(-1)).toBe(SPONSOR_RULE);
    expect(rules.join(" ")).not.toMatch(/never withdraw/i);
    expect(readFileSync(join(ROOT, "docs", "api.md"), "utf8")).toContain(SPONSOR_RULE);
  });
  test("are the same in every example charter", () => {
    for (const file of readdirSync(join(ROOT, "packages", "api-types", "examples")).filter((f) => f.endsWith(".json"))) {
      const text = readFileSync(join(ROOT, "packages", "api-types", "examples", file), "utf8");
      expect([file, /can never withdraw|never withdraw the treasury/i.test(text)]).toEqual([file, false]);
    }
    expect(example("agent-ai-bull-charter.json").data.plain.at(-1)).toBe(SPONSOR_RULE);
  });
  test("no source the API serves from says it", () => {
    for (const dir of [join(ROOT, "apps", "api", "src"), join(ROOT, "packages", "ens", "src"), join(ROOT, "packages", "governed", "src"), join(ROOT, "packages", "fleet", "src"), join(ROOT, "packages", "agents", "src")]) {
      for (const file of readdirSync(dir).filter((f) => f.endsWith(".ts"))) expect([file, /sponsor can never withdraw|never withdraw the treasury/i.test(readFileSync(join(dir, file), "utf8"))]).toEqual([file, false]);
    }
  });
});
