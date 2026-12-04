import { describe, expect, test } from "bun:test";
import type { Bid } from "@agentic-markets/api-types";
import { getAddress, type Address } from "viem";
import { buildPortfolio } from "../src/indexer.ts";
import type { Built } from "../src/indexer.ts";
import { newLedger } from "../src/ledger.ts";
import { MemoryMarketStore } from "../src/store.ts";
import { example } from "./harness.ts";

const HOLDER = getAddress("0x0393A402BeC0D622DB25f5CD19158FDe2f83f392");
const OTHER = getAddress("0x425dA535cbfC41b90409bB4a725E698E912842f7");
const SHARE = getAddress("0x504DE48fb7E978e6b9096486B4f4aaab166FB1E6");

function ended(): Built {
  const ledger = newLedger("ai-bull.vouchmarket.eth", "ai-bull");
  ledger.bids.set("2", { id: "2", owner: HOLDER, price: 0n, amount: 2_000_000_000n, block: 1n, hash: "0x", time: 0, filled: 1_754_711_483_906_582_932_074n, refund: 0n, claimed: true });
  const base = (example("ipo-momentum-v2-bids.json").data as Bid[])[0]!;
  const bid = (id: string, bidder: Address) => ({ ...base, id, bidder, status: "claimed" }) as Bid;
  const ipo = { ...(example("ipos-all.json").data[0] as object), status: "ended", clearingPriceUsd: "1.139000", result: null } as never;
  return { ledger, agent: { name: "ai-bull.vouchmarket.eth", status: "ended" }, ipo, bids: [bid("2", HOLDER), bid("1", OTHER)], navQuote: null, raised: null, navKey: "", band: null, shares: SHARE, navPerShareQuote: null, sharePriceQuote: null } as unknown as Built;
}

describe("buildPortfolio", () => {
  test("shows the shares and the claimed bid of a holder whose agent has not listed yet", () => {
    const p = buildPortfolio(HOLDER, [ended()], 5_000_000n, new Map([[SHARE.toLowerCase(), 1_754_711_483_906_582_932_074n]]));
    expect(p.bids.map((b) => [b.id, b.bidder, b.status])).toEqual([["2", HOLDER, "claimed"]]);
    expect(p.positions).toHaveLength(1);
    expect(p.positions[0]).toMatchObject({ agent: "ai-bull.vouchmarket.eth", status: "ended", shares: "1754.711483906582932074", sharePriceUsd: null, costUsd: "2000.000000" });
    expect(Number(p.positions[0]!.valueUsd)).toBeCloseTo(1754.711483906582932074 * 1.139, 4);
    expect(p.usdcBalance).toBe("5.000000");
    expect(p.valueUsd).toBe(p.positions[0]!.valueUsd);
  });
  test("shares received by transfer count even with no bid", () => {
    const p = buildPortfolio(getAddress("0x00000000000000000000000000000000000000aa"), [ended()], 0n, new Map([[SHARE.toLowerCase(), 10n ** 18n]]));
    expect([p.bids, p.positions.map((x) => x.shares)]).toEqual([[], ["1"]]);
  });
  test("an address with no shares and no bids has empty lists", () => {
    const p = buildPortfolio(getAddress("0x00000000000000000000000000000000000000bb"), [ended()], 0n, new Map());
    expect([p.positions, p.bids, p.approvals]).toEqual([[], [], []]);
  });
});

describe("the store reads a portfolio nobody stored", () => {
  test("from the reader the indexer sets, and falls back to an empty one", async () => {
    const store = new MemoryMarketStore();
    expect((await store.portfolio(HOLDER)).positions).toEqual([]);
    const stored = buildPortfolio(HOLDER, [ended()], 0n, new Map([[SHARE.toLowerCase(), 10n ** 18n]]));
    store.setPortfolioReader(async (address) => (address === HOLDER ? stored : null));
    expect(await store.portfolio(HOLDER)).toBe(stored);
    expect((await store.portfolio(OTHER)).positions).toEqual([]);
  });
});
