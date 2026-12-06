import { describe, expect, test } from "bun:test";
import { feedReadingsOf, feedReadingsSuffix, vouchPriceFeedAbi } from "@agentic-markets/abis";
import { encodeFunctionData, type Hex } from "viem";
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
    const none = { robinhood: null, hyperliquid: null, divergenceBps: null };
    expect(p.post).toEqual({ tokens: [T.tNVDA], prices: [143_818_807n], symbols: ["tNVDA"], readings: [none] });
    expect(p.markStale).toEqual({ tokens: [T.tSPY], symbols: ["tSPY"], readings: [none] });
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

const NVDA_SEEN = {
  symbol: "tNVDA",
  priceUsd: "143.818807",
  stale: false,
  marketOpen: true,
  sources: {
    robinhood: { priceUsd: "143.818807", kind: "twap-5m", pool: "0xd4eb000000000000000000000000000000000001", time: "2026-12-06T10:00:00.000Z" },
    hyperliquid: { priceUsd: "143.790001", time: "2026-12-06T10:00:01.000Z" },
  },
  divergenceBps: 2,
};
const SPY_DIVERGED = {
  symbol: "tSPY",
  priceUsd: "600.000000",
  stale: true,
  marketOpen: true,
  sources: { robinhood: { priceUsd: "600.000000", kind: "spot", pool: "0x" + "ab".repeat(32), time: "2026-12-06T10:00:00.000Z" }, hyperliquid: { priceUsd: "612.500000", time: "2026-12-06T10:00:01.000Z" } },
  divergenceBps: 206,
};

describe("the readings each feed call carries", () => {
  test("each call carries what the round read for its tokens, in the call's order", () => {
    const p = planFeed([NVDA_SEEN, SPY_DIVERGED], T);
    expect(p.post?.readings).toEqual([{ robinhood: NVDA_SEEN.sources.robinhood, hyperliquid: NVDA_SEEN.sources.hyperliquid, divergenceBps: 2 }]);
    expect(p.markStale?.readings).toEqual([{ robinhood: SPY_DIVERGED.sources.robinhood, hyperliquid: SPY_DIVERGED.sources.hyperliquid, divergenceBps: 206 }]);
  });

  test("a source the round could not read is null, and so is the divergence", () => {
    const p = planFeed([{ ...NVDA_SEEN, stale: true, sources: { robinhood: NVDA_SEEN.sources.robinhood, hyperliquid: null }, divergenceBps: null }], T);
    expect(p.markStale?.readings).toEqual([{ robinhood: NVDA_SEEN.sources.robinhood, hyperliquid: null, divergenceBps: null }]);
  });

  test("the readings read back from the input of the post and markStale calls they ride on", () => {
    const p = planFeed([NVDA_SEEN, SPY_DIVERGED], T);
    const post = (encodeFunctionData({ abi: vouchPriceFeedAbi, functionName: "post", args: [p.post!.tokens, p.post!.prices, 1_796_000_000n, true] }) + feedReadingsSuffix(p.post!.readings).slice(2)) as Hex;
    const stale = (encodeFunctionData({ abi: vouchPriceFeedAbi, functionName: "markStale", args: [p.markStale!.tokens] }) + feedReadingsSuffix(p.markStale!.readings).slice(2)) as Hex;
    expect(feedReadingsOf(post)).toEqual(new Map([[T.tNVDA.toLowerCase(), p.post!.readings[0]!]]));
    expect(feedReadingsOf(stale)).toEqual(new Map([[T.tSPY.toLowerCase(), p.markStale!.readings[0]!]]));
  });

  test("a call without readings, or with readings that do not fit its tokens, reads as none", () => {
    const plain = encodeFunctionData({ abi: vouchPriceFeedAbi, functionName: "markStale", args: [[T.tNVDA, T.tSPY]] });
    const one = feedReadingsSuffix([{ robinhood: null, hyperliquid: null, divergenceBps: null }]).slice(2);
    expect(feedReadingsOf(plain)).toBeNull();
    expect(feedReadingsOf((plain + one) as Hex)).toBeNull();
    expect(feedReadingsOf((plain + "564d5231" + "7b7d") as Hex)).toBeNull();
    expect(feedReadingsOf((plain + "deadbeef") as Hex)).toBeNull();
    expect(feedReadingsOf("0x12345678" as Hex)).toBeNull();
  });
});
