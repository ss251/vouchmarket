import { describe, expect, test } from "bun:test";
import { planFeed } from "../src/plan.ts";

const T = { tNVDA: "0x1000000000000000000000000000000000000001", tSPY: "0x1000000000000000000000000000000000000002" } as const;

describe("feed plan", () => {
  test("posts fresh prices in quote base units, marks stale ones, skips unlisted", () => {
    const p = planFeed(
      [
        { symbol: "tNVDA", priceUsd: "143.818807", stale: false, marketOpen: false },
        { symbol: "tSPY", priceUsd: "600.000000", stale: true, marketOpen: false },
        { symbol: "tCOIN", priceUsd: "300.000000", stale: false, marketOpen: false },
      ],
      T,
    );
    expect(p.post).toEqual({ tokens: [T.tNVDA], prices: [143_818_807n], symbols: ["tNVDA"] });
    expect(p.markStale).toEqual({ tokens: [T.tSPY], symbols: ["tSPY"] });
    expect(p.skipped).toEqual(["tCOIN"]);
    expect(p.marketOpen).toBe(false);
  });
  test("a missing price is stale", () => {
    const p = planFeed([{ symbol: "tNVDA", priceUsd: null, stale: false, marketOpen: true }], T);
    expect(p.post).toBeNull();
    expect(p.markStale?.symbols).toEqual(["tNVDA"]);
    expect(p.marketOpen).toBe(true);
  });
});
