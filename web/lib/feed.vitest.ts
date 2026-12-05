import { describe, expect, it } from "vitest";
import type { Delisting, Ipo, MarketEvent, Trade } from "./api-types";
import { dedupeFills, feedItems } from "./feed";
import { fxAgents, fxIpos, fxTrades } from "./fixtures";

const NOW = Date.parse("2026-12-05T13:00:00Z");
const MOMENTUM = "momentum.vouchmarket.eth";
const SALE_TX = "0xf7e05313c13e86332ea17ee119efeaf914f812b7617a3cc9f5fa1dae00bcc663";
const baseTrade = fxTrades(NOW)[0];
const baseDelisting = fxAgents(NOW).find((a) => a.name === MOMENTUM)!.delisting!;
const baseIpo = fxIpos(NOW)[0];

// Like production, a trade's id is its transaction hash and log index, so each trade gets its own transaction.
const trade = (seq: number, x: Partial<Trade>): MarketEvent => {
  const data = { ...baseTrade, tx: { ...baseTrade.tx, hash: (x.id ?? baseTrade.id).split(":")[0] }, ...x };
  return { seq, type: "trade", time: data.time, agent: data.agent, data };
};
const delisting = (seq: number, time: string, x: Partial<Delisting>): MarketEvent => ({ seq, type: "delisting", time, agent: MOMENTUM, data: { ...baseDelisting, ...x } });
const ipo = (seq: number, time: string, x: Partial<Ipo>): MarketEvent => {
  const data = { ...baseIpo, ...x };
  return { seq, type: "ipo", time, agent: data.agent, data };
};
const fleet = (seq: number, time: string, kind: "spawned" | "listed" | "removed", name: string): MarketEvent => ({ seq, type: "fleet", time, agent: name, data: { kind, name, previous: null } });
const redemption = (holdersPaid: number, paidUsd: string) => ({ ...baseDelisting.redemption!, holdersPaid, paidUsd });

// The double-reported liquidation sale as production served it on 5 Dec 2026.
const sale = (log: number, path: Trade["path"], reason: string): Partial<Trade> => ({
  id: `${SALE_TX}:${log}`, agent: MOMENTUM, side: "sell", symbol: "tCOIN", quantity: "21.348257702297573035", notionalUsd: "1980.581282",
  fillPriceUsd: "92.774844", path, status: "filled", reason, time: "2026-12-04T17:27:24Z", refusal: null, approval: null,
  tx: { hash: SALE_TX, block: 12270845, url: `https://sepolia.etherscan.io/tx/${SALE_TX}` },
});
const AUTO_SALE = sale(299, "auto", "Sold 21.3483 tCOIN for 1,980.58 USDC at 92.77.");
const LIQUIDATION_SALE = sale(300, "liquidation", "The guardian sold the whole tCOIN balance after delisting.");

describe("feedItems", () => {
  it("shows a delisting once, at its newest snapshot and time", () => {
    const pending = { ...baseDelisting.liquidation, status: "pending_approval" as const, settledAt: null };
    const items = feedItems([
      delisting(45, "2026-12-04T17:22:24Z", { liquidation: pending, redemption: null }),
      delisting(50, "2026-12-04T17:41:36Z", { redemption: redemption(0, "0.000000") }),
      delisting(51, "2026-12-04T17:43:48Z", { redemption: redemption(1, "4162.150000") }),
      delisting(52, "2026-12-04T17:44:12Z", { redemption: redemption(2, "7261.660000") }),
      delisting(53, "2026-12-04T17:55:12Z", { redemption: redemption(2, "7261.660000"), nameRemovedAt: "2026-12-04T17:55:12Z" }),
      delisting(59, "2026-12-04T18:41:00Z", { redemption: redemption(3, "8671.841442"), nameRemovedAt: "2026-12-04T17:55:12Z" }),
    ]);
    expect(items).toHaveLength(1);
    expect(items[0].event.seq).toBe(59);
    expect(items[0].time).toBe("2026-12-04T18:41:00Z");
    expect((items[0].event.data as Delisting).redemption?.holdersPaid).toBe(3);
  });

  it("shows a trade once, at its newest status", () => {
    const items = feedItems([
      trade(10, { id: "0xabc:5", status: "held", time: "2026-12-04T10:00:00Z" }),
      trade(12, { id: "0xabc:5", status: "approved", time: "2026-12-04T10:20:00Z" }),
    ]);
    expect(items.map((i) => (i.event.data as Trade).status)).toEqual(["approved"]);
  });

  it("shows a sale the API reports from two logs once, as its liquidation record", () => {
    for (const order of [[AUTO_SALE, LIQUIDATION_SALE], [LIQUIDATION_SALE, AUTO_SALE]]) {
      const items = feedItems(order.map((x, i) => trade(46 + i, x)));
      expect(items).toHaveLength(1);
      expect((items[0].event.data as Trade).path).toBe("liquidation");
      expect((items[0].event.data as Trade).reason).toBe("The guardian sold the whole tCOIN balance after delisting.");
    }
  });

  it("keeps two different sales in one transaction", () => {
    const items = feedItems([trade(46, AUTO_SALE), trade(47, { ...LIQUIDATION_SALE, quantity: "3.5", notionalUsd: "324.71" })]);
    expect(items).toHaveLength(2);
  });

  it("keeps an IPO's stages as separate rows and each stage's snapshots as one", () => {
    const items = feedItems([
      ipo(60, "2026-12-04T09:29:48Z", { agent: "ai-bull.vouchmarket.eth", status: "auction", clearingPriceUsd: "1.000000" }),
      ipo(61, "2026-12-04T09:31:00Z", { agent: "ai-bull.vouchmarket.eth", status: "auction", clearingPriceUsd: "1.050000" }),
      ipo(62, "2026-12-04T09:33:00Z", { agent: "ai-bull.vouchmarket.eth", status: "auction", clearingPriceUsd: "1.178391" }),
      ipo(63, "2026-12-04T09:34:36Z", { agent: "ai-bull.vouchmarket.eth", status: "ended", clearingPriceUsd: "1.178391" }),
    ]);
    expect(items.map((i) => [(i.event.data as Ipo).status, (i.event.data as Ipo).clearingPriceUsd])).toEqual([["ended", "1.178391"], ["auction", "1.178391"]]);
  });

  it("shows one listing when the fleet and a re-indexed IPO both report it, at the fleet's time", () => {
    const items = feedItems([
      fleet(8, "2026-12-04T09:29:48Z", "spawned", "ai-bull.vouchmarket.eth"),
      fleet(13, "2026-12-04T09:35:36Z", "listed", "ai-bull.vouchmarket.eth"),
      ipo(75, "2026-12-05T12:56:48Z", { agent: "ai-bull.vouchmarket.eth", status: "listed" }),
    ]);
    expect(items.map((i) => [i.event.type, i.time])).toEqual([["ipo", "2026-12-04T09:35:36Z"], ["fleet", "2026-12-04T09:29:48Z"]]);
  });

  it("keeps a fleet listing when no IPO reports it", () => {
    const items = feedItems([fleet(57, "2026-12-04T18:22:36Z", "listed", "momentum-v2.vouchmarket.eth")]);
    expect(items.map((i) => i.event.type)).toEqual(["fleet"]);
  });

  it("orders rows newest first by event time when a re-index sent them out of order", () => {
    const items = feedItems([
      delisting(59, "2026-12-04T18:41:00Z", {}),
      trade(61, { id: "0x9ef4:143", status: "refused", time: "2026-12-04T17:25:48Z" }),
      trade(63, { id: "0x2f2a:74", status: "refused", time: "2026-12-04T17:39:48Z" }),
      trade(46, AUTO_SALE),
    ]);
    expect(items.map((i) => i.time)).toEqual(["2026-12-04T18:41:00Z", "2026-12-04T17:39:48Z", "2026-12-04T17:27:24Z", "2026-12-04T17:25:48Z"]);
  });

  it("ignores event types the feed does not draw and keeps the newest rows up to the limit", () => {
    const price = { seq: 99, type: "price", time: "2026-12-05T12:00:00Z", agent: null, data: {} } as unknown as MarketEvent;
    const trades = Array.from({ length: 5 }, (_, i) => trade(i + 1, { id: `0x${i}:1`, time: `2026-12-05T0${i}:00:00Z` }));
    expect(feedItems([price, ...trades], 3).map((i) => i.event.seq)).toEqual([5, 4, 3]);
  });
});

describe("dedupeFills", () => {
  it("keeps one record per sale in the list's order", () => {
    const other = { ...baseTrade, id: "0xdef:1", time: "2026-12-04T17:39:48Z" };
    const list = [other, { ...baseTrade, ...AUTO_SALE }, { ...baseTrade, ...LIQUIDATION_SALE }];
    expect(dedupeFills(list).map((t) => t.id)).toEqual(["0xdef:1", `${SALE_TX}:300`]);
  });
});
