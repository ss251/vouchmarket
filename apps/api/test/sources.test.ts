import { describe, expect, test } from "bun:test";
import type { Signal as FedCut } from "@agentic-markets/signals";
import { FEED_DOWN_SECONDS, FEED_FRESH_SECONDS, priceFeedState } from "../src/indexer.ts";
import { SIGNAL_DOWN_MS, SIGNAL_FRESH_MS, SIGNAL_INTERVAL_MS, SignalPoller } from "../src/signals.ts";
import { MemoryMarketStore } from "../src/store.ts";
import { ManualClock, ManualScheduler, NOW, startTestServer } from "./harness.ts";

const T = NOW / 1000;
const read = (probability: number, time = new Date(NOW).toISOString()): FedCut => ({
  id: "polymarket-fed-cut",
  source: "polymarket",
  title: "Fed decision in December",
  url: "https://polymarket.com/event/fed-decision-in-december",
  probability,
  change24h: null,
  time,
});

describe("priceFeed state, from the reporter's posts on chain", () => {
  test("ok when every stock has an unstale post no older than the fresh limit", () => {
    expect(priceFeedState([{ updatedAt: T - 10, stale: false }, { updatedAt: T - FEED_FRESH_SECONDS, stale: false }], T)).toBe("ok");
  });
  test("degraded when one stock's post is stale, too old, or missing", () => {
    expect(priceFeedState([{ updatedAt: T - 10, stale: false }, { updatedAt: T - 10, stale: true }], T)).toBe("degraded");
    expect(priceFeedState([{ updatedAt: T - 10, stale: false }, { updatedAt: T - FEED_FRESH_SECONDS - 1, stale: false }], T)).toBe("degraded");
    expect(priceFeedState([{ updatedAt: T - 10, stale: false }, { updatedAt: 0, stale: true }], T)).toBe("degraded");
  });
  test("down when no stock has a post from the down window, or there are no posts at all", () => {
    expect(priceFeedState([{ updatedAt: T - FEED_DOWN_SECONDS - 1, stale: true }, { updatedAt: T - 5_000, stale: true }], T)).toBe("down");
    expect(priceFeedState([{ updatedAt: 0, stale: true }], T)).toBe("down");
    expect(priceFeedState([], T)).toBe("down");
  });
});

describe("the health store", () => {
  test("starts with every observed source down and nothing else", async () => {
    expect((await new MemoryMarketStore().health()).sources).toEqual({ sepolia: "down", priceFeed: "down", polymarket: "down" });
  });
  test("an indexer pass leaves the polymarket state the poller set", async () => {
    const store = new MemoryMarketStore();
    store.setSourceState("polymarket", "ok");
    store.setHealth({ ok: true, block: 7, sources: { sepolia: "ok", priceFeed: "degraded" } });
    expect(await store.health()).toEqual({ ok: true, block: 7, sources: { sepolia: "ok", priceFeed: "degraded", polymarket: "ok" } });
  });
  test("GET /v1/health names exactly the sources the server observes", async () => {
    const t = startTestServer({ seed: false });
    t.store.setHealth({ ok: true, block: 9, sources: { sepolia: "ok", priceFeed: "ok" } });
    const body = await (await t.get("/v1/health")).json();
    expect(Object.keys(body.sources).sort()).toEqual(["polymarket", "priceFeed", "sepolia"]);
    expect(body.sources.polymarket).toBe("down");
    t.stop();
  });
});

describe("SignalPoller", () => {
  const setup = (reads: Array<FedCut | Error>) => {
    const clock = new ManualClock();
    const scheduler = new ManualScheduler();
    const store = new MemoryMarketStore();
    const logs: string[] = [];
    const queue = [...reads];
    const poller = new SignalPoller({
      read: async () => {
        const next = queue.shift()!;
        if (next instanceof Error) throw next;
        return next;
      },
      store,
      usedBy: ["fedwatch.vouchmarket.eth"],
      clock,
      scheduler,
      log: (m) => logs.push(m),
    });
    return { clock, scheduler, store, logs, poller };
  };

  test("a good read is served at /v1/signals with the agents that use it, and the source is ok", async () => {
    const { store, poller } = setup([read(0.62)]);
    await poller.pass();
    expect(await store.signals()).toEqual([{ ...read(0.62), time: "2026-12-04T16:30:00Z", usedBy: ["fedwatch.vouchmarket.eth"] }]);
    expect((await store.health()).sources.polymarket).toBe("ok");
  });

  test("failed reads keep the last good signal and age the source from ok to degraded to down", async () => {
    const fail = new Error("fetch failed\nstack");
    const { clock, store, logs, poller } = setup([read(0.4), fail, fail, fail]);
    await poller.pass();
    clock.advance(SIGNAL_FRESH_MS);
    await poller.pass();
    expect((await store.health()).sources.polymarket).toBe("ok");
    clock.advance(1);
    await poller.pass();
    expect((await store.health()).sources.polymarket).toBe("degraded");
    clock.advance(SIGNAL_DOWN_MS - SIGNAL_FRESH_MS);
    await poller.pass();
    expect((await store.health()).sources.polymarket).toBe("down");
    expect((await store.signals())[0]!.probability).toBe(0.4);
    expect(logs).toEqual(Array(3).fill("Polymarket read failed: fetch failed"));
  });

  test("a server that never read Polymarket reports it down and serves no signal", async () => {
    const { store, poller } = setup([new Error("ENOTFOUND")]);
    await poller.pass();
    expect((await store.health()).sources.polymarket).toBe("down");
    expect(await store.signals()).toEqual([]);
  });

  test("start reads at once and then on every interval", async () => {
    const { scheduler, store, poller } = setup([read(0.3), read(0.5)]);
    poller.start();
    await Bun.sleep(0);
    expect((await store.signals())[0]!.probability).toBe(0.3);
    expect(scheduler.active(SIGNAL_INTERVAL_MS)).toBe(1);
    scheduler.fire(SIGNAL_INTERVAL_MS);
    await Bun.sleep(0);
    expect((await store.signals())[0]!.probability).toBe(0.5);
  });
});
