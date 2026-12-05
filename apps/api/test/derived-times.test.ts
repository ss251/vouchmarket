import { describe, expect, test } from "bun:test";
import { getAddress, type Hex } from "viem";
import type { AgentStatus, Ipo } from "@agentic-markets/api-types";
import type { Chain } from "../src/chain.ts";
import { isoTime } from "../src/clock.ts";
import { parseDeployments } from "../src/deployments.ts";
import { RingEventBus } from "../src/events.ts";
import { Indexer, statusSince } from "../src/indexer.ts";
import { newLedger, type AgentLedger } from "../src/ledger.ts";
import { MemoryMarketStore } from "../src/store.ts";
import { ManualClock } from "./harness.ts";

const MARKET = getAddress("0x00000000000000000000000000000000000000e5");
const USDC = getAddress("0x00000000000000000000000000000000000000f6");
const SHARE = getAddress("0x9317b546B2a4f4bdD117B11792FC554B02cB0d11");
const HOLDER = getAddress("0x3dEB21A107f755241da825aCbc2aA2A65a9d5FbD");
const hash = (n: number) => `0x${n.toString(16).padStart(64, "0")}` as Hex;
/** momentum's own times on Sepolia (4 Dec): listed 14:33:36, auction 14:33:48 to 14:40:00, pool initialized 14:40:36, delisted 17:22:24, redemption opened 17:41:36, last redemption 18:41:00. */
const LISTED = Date.parse("2026-12-04T14:33:36Z") / 1000;
const STARTS = "2026-12-04T14:33:48Z";
const ENDS = "2026-12-04T14:40:00Z";
const MIGRATED = Date.parse("2026-12-04T14:40:36Z") / 1000;
const DELISTED = Date.parse("2026-12-04T17:22:24Z") / 1000;
const OPENED = Date.parse("2026-12-04T17:41:36Z") / 1000;
const REDEEMED = Date.parse("2026-12-04T18:41:00Z") / 1000;
/** The pass that rebuilt production's store after a restart. */
const HEAD = Date.parse("2026-12-05T12:56:48Z") / 1000;

function momentum(): AgentLedger {
  const l = newLedger("momentum.vouchmarket.eth", "momentum");
  l.listing = { node: hash(1), share: SHARE, sponsor: HOLDER, auction: MARKET, poolId: hash(2), supply: 10_000n * 10n ** 18n, block: 12270068n, hash: hash(3), time: LISTED };
  l.migration = { block: 12270100n, hash: hash(4), time: MIGRATED };
  return l;
}
const ipo = (status: Ipo["status"]) => ({ status, startsAt: STARTS, endsAt: ENDS }) as Ipo;

describe("statusSince: the chain time a status took effect", () => {
  test("each IPO status from its own event: listing, auction start, auction end, pool initialization", () => {
    const l = momentum();
    expect(statusSince(l, ipo("scheduled"), "scheduled")).toBe(LISTED);
    expect(statusSince(l, ipo("auction"), "auction")).toBe(Date.parse(STARTS) / 1000);
    expect(statusSince(l, ipo("ended"), "ended")).toBe(Date.parse(ENDS) / 1000);
    expect(statusSince(l, ipo("failed"), "failed")).toBe(Date.parse(ENDS) / 1000);
    expect(statusSince(l, ipo("listed"), "listed")).toBe(MIGRATED);
  });

  test("after listing: the delisting, the redemption's opening, and the redemption that closed it", () => {
    const l = momentum();
    l.delist = { block: 12270821n, hash: hash(5), time: DELISTED, reason: 1, navPerShare: 1_084_228n, by: HOLDER };
    l.redemption = { block: 12270908n, hash: hash(6), time: OPENED, pot: 8_671_841_443n, outstanding: 8000n * 10n ** 18n, payoutPerShare: 1_083_980n };
    expect(statusSince(l, null, "delisting")).toBe(DELISTED);
    expect(statusSince(l, null, "redeemable")).toBe(OPENED);
    expect(statusSince(l, null, "closed")).toBe(OPENED);
    l.redeems.push({ holder: HOLDER, shares: 8000n * 10n ** 18n, payout: 8_671_841_443n, block: 12270921n, time: REDEEMED });
    expect(statusSince(l, null, "closed")).toBe(REDEEMED);
  });

  test("null when the ledger does not hold the event", () => {
    expect(statusSince(newLedger("x.vouchmarket.eth", "x"), null, "listed")).toBeNull();
    expect(statusSince(newLedger("x.vouchmarket.eth", "x"), null, "ended")).toBeNull();
  });
});

describe("events a restart's first pass derives again", () => {
  function firstPass(built: Array<{ ledger: AgentLedger; status: AgentStatus; ipo: Ipo | null }>) {
    const deployments = parseDeployments({ market: { VouchMarket: MARKET, CharterSettlement: MARKET, VouchPriceFeed: MARKET, tUSDC: USDC } });
    const indexer = new Indexer({ chain: {} as Chain, deployments, store: new MemoryMarketStore(), bus: new RingEventBus(), clock: new ManualClock() });
    const internal = indexer as unknown as { headTime: number; derivedEvents(built: unknown[], prices: unknown[], head: bigint): Array<{ event: { type: string; time: string; agent: string | null; data: { status: string } } }> };
    internal.headTime = HEAD;
    return internal.derivedEvents(built.map((b) => ({ ledger: b.ledger, agent: { name: b.ledger.name, status: b.status, nav: null }, ipo: b.ipo, navKey: "" })), [], 12277013n).map((e) => e.event);
  }

  test("a listed IPO keeps its pool's initialization time, not the pass's head time", () => {
    const events = firstPass([{ ledger: momentum(), status: "listed", ipo: ipo("listed") }]);
    expect(events.map((e) => [e.type, e.data.status, e.time])).toEqual([
      ["agent", "listed", isoTime(MIGRATED * 1000)],
      ["ipo", "listed", isoTime(MIGRATED * 1000)],
    ]);
  });

  test("a closed agent keeps the time of the redemption that closed it", () => {
    const l = momentum();
    l.status = "redeemable";
    l.ipoStatus = "listed";
    l.redemption = { block: 12270908n, hash: hash(6), time: OPENED, pot: 8_671_841_443n, outstanding: 8000n * 10n ** 18n, payoutPerShare: 1_083_980n };
    l.redeems.push({ holder: HOLDER, shares: 8000n * 10n ** 18n, payout: 8_671_841_443n, block: 12270921n, time: REDEEMED });
    expect(firstPass([{ ledger: l, status: "closed", ipo: ipo("listed") }]).map((e) => [e.type, e.data.status, e.time])).toEqual([["agent", "closed", isoTime(REDEEMED * 1000)]]);
  });

  test("a time the ledger lacks, or one after the head, is the head's", () => {
    const l = newLedger("ai-bull.vouchmarket.eth", "ai-bull");
    const future = { status: "auction", startsAt: "2026-12-06T00:00:00Z", endsAt: "2026-12-06T01:00:00Z" } as Ipo;
    expect(firstPass([{ ledger: l, status: "listed", ipo: null }, { ledger: newLedger("fedwatch.vouchmarket.eth", "fedwatch"), status: "auction", ipo: future }]).map((e) => e.time)).toEqual([
      isoTime(HEAD * 1000),
      isoTime(HEAD * 1000),
      isoTime(HEAD * 1000),
    ]);
  });
});
