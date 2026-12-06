import { describe, expect, test } from "bun:test";
import type { NewStreamEvent } from "@agentic-markets/api-types";
import { EVENT_BUFFER_SIZE } from "@agentic-markets/api-types";
import { isoTime } from "../src/clock.ts";
import { loadConfig } from "../src/config.ts";
import { RingEventBus } from "../src/events.ts";
import { downsample, normalizeAgentName, paginate, parseAddress, parseAmount } from "../src/http.ts";
import { RateLimiter } from "../src/ratelimit.ts";
import { MemoryMarketStore, summarize } from "../src/store.ts";
import { ManualClock, example, seedStore } from "./harness.ts";

const ping = (): NewStreamEvent => ({ type: "reset", time: "2026-12-04T16:30:00Z", agent: null, data: {} });

describe("RingEventBus", () => {
  test("keeps the last 2,000 events by default", () => {
    expect(new RingEventBus().capacity).toBe(EVENT_BUFFER_SIZE);
    expect(EVENT_BUFFER_SIZE).toBe(2000);
  });
  test("numbers events from 1 and only ever grows", () => {
    const bus = new RingEventBus(10);
    expect(bus.last()).toBe(0);
    expect(bus.oldest()).toBeNull();
    expect([bus.publish(ping()).seq, bus.publish(ping()).seq, bus.publish(ping()).seq]).toEqual([1, 2, 3]);
    expect(bus.last()).toBe(3);
    expect(bus.oldest()).toBe(1);
  });
  test("drops the oldest once full and keeps the order", () => {
    const bus = new RingEventBus(3);
    for (let i = 0; i < 7; i++) bus.publish(ping());
    expect(bus.oldest()).toBe(5);
    expect(bus.since(0).map((e) => e.seq)).toEqual([5, 6, 7]);
    expect(bus.since(5).map((e) => e.seq)).toEqual([6, 7]);
    expect(bus.since(7)).toEqual([]);
    expect(bus.recent(2).map((e) => e.seq)).toEqual([6, 7]);
    expect(bus.recent(10).map((e) => e.seq)).toEqual([5, 6, 7]);
  });
  test("holds 2,000 events and drops the 2,001st's predecessor", () => {
    const bus = new RingEventBus();
    for (let i = 0; i < 2001; i++) bus.publish(ping());
    expect(bus.oldest()).toBe(2);
    expect(bus.since(0).length).toBe(2000);
  });
  test("delivers to subscribers until they unsubscribe", () => {
    const bus = new RingEventBus(3);
    const seen: number[] = [];
    const off = bus.subscribe((e) => seen.push(e.seq));
    bus.publish(ping());
    off();
    bus.publish(ping());
    expect(seen).toEqual([1]);
  });
});

describe("RateLimiter", () => {
  test("allows the burst, refills at the rate and reports a whole second to wait", () => {
    const clock = new ManualClock();
    const limiter = new RateLimiter(clock, 20, 60);
    for (let i = 0; i < 60; i++) expect(limiter.take("a")).toEqual({ ok: true });
    expect(limiter.take("a")).toEqual({ ok: false, retryAfterSeconds: 1 });
    clock.advance(50);
    expect(limiter.take("a")).toEqual({ ok: true });
    expect(limiter.take("a").ok).toBe(false);
    clock.advance(10_000);
    for (let i = 0; i < 60; i++) expect(limiter.take("a").ok).toBe(true);
    expect(limiter.take("a").ok).toBe(false);
  });
  test("keeps one bucket per key and forgets refilled ones", () => {
    const clock = new ManualClock();
    const limiter = new RateLimiter(clock, 20, 3);
    limiter.take("a");
    limiter.take("b");
    expect(limiter.size()).toBe(2);
    limiter.sweep();
    expect(limiter.size()).toBe(2);
    clock.advance(1000);
    limiter.sweep();
    expect(limiter.size()).toBe(0);
  });
  test("a slow rate asks for longer", () => {
    const limiter = new RateLimiter(new ManualClock(), 0.5, 1);
    limiter.take("a");
    expect(limiter.take("a")).toEqual({ ok: false, retryAfterSeconds: 2 });
  });
});

describe("helpers", () => {
  test("paginate resumes after the last key even when items were added in front", () => {
    const items = ["e", "d", "c", "b", "a"];
    const first = paginate(items, (x) => x, new URLSearchParams("limit=2"));
    expect(first.page).toEqual(["e", "d"]);
    const second = paginate(["f", ...items], (x) => x, new URLSearchParams("limit=2&cursor=" + first.nextCursor));
    expect(second.page).toEqual(["c", "b"]);
    const last = paginate(items, (x) => x, new URLSearchParams("limit=2&cursor=" + second.nextCursor));
    expect(last.page).toEqual(["a"]);
    expect(last.nextCursor).toBeNull();
  });
  test("normalizeAgentName accepts a label or the full name only", () => {
    expect(normalizeAgentName("AI-Bull", "vouchmarket.eth")).toBe("ai-bull.vouchmarket.eth");
    expect(normalizeAgentName("ai-bull.vouchmarket.eth", "vouchmarket.eth")).toBe("ai-bull.vouchmarket.eth");
    for (const bad of ["", "-x", "x-", "a.b", "a.vouchmarket.eth.evil", "a b", "x.other.eth"]) expect(normalizeAgentName(bad, "vouchmarket.eth")).toBeNull();
  });
  test("parseAddress checksums and rejects", () => {
    expect(parseAddress("0x" + "ab".repeat(20), "a")).toBe("0xABaBaBaBABabABabAbAbABAbABabababaBaBABaB");
    expect(() => parseAddress("0x12", "a")).toThrow();
    expect(() => parseAddress(5, "a")).toThrow();
  });
  test("parseAmount counts places and refuses zero", () => {
    expect(parseAmount("2000", "a", 6)).toBe("2000");
    expect(parseAmount("0.000001", "a", 6)).toBe("0.000001");
    for (const bad of ["0", "0.0", "-1", "1.2345678", " 1", "1,5", "", 5, null]) expect(() => parseAmount(bad, "a", 6)).toThrow();
  });
  test("downsample keeps the ends", () => {
    const points = Array.from({ length: 10 }, (_, i) => i);
    expect(downsample(points, 20)).toBe(points);
    expect(downsample(points, 4)).toEqual([0, 3, 6, 9]);
  });
  test("isoTime drops the milliseconds", () => {
    expect(isoTime(Date.parse("2026-12-04T09:31:12.345Z"))).toBe("2026-12-04T09:31:12Z");
  });
});

describe("loadConfig", () => {
  test("defaults to port 8790, the dashboard and localhost as browser origins, and no proxy", () => {
    expect(loadConfig({})).toMatchObject({ port: 8790, allowedOrigins: ["https://vouchmarket.xyz", "https://vouchmarket.vercel.app", "https://vouchmarket-*-ss251s-projects.vercel.app", "localhost"], trustProxy: false });
  });
  test("reads PORT, API_ALLOWED_ORIGINS and API_TRUST_PROXY", () => {
    expect(loadConfig({ PORT: "9000", API_ALLOWED_ORIGINS: "https://a.example, https://b.example/ ,", API_TRUST_PROXY: "1" })).toMatchObject({
      port: 9000,
      allowedOrigins: ["https://a.example", "https://b.example/"],
      trustProxy: true,
    });
  });
  test("refuses a port that is not a port", () => {
    for (const PORT of ["abc", "-1", "70000", "80.5"]) expect(() => loadConfig({ PORT })).toThrow();
  });
});

describe("MemoryMarketStore", () => {
  test("starts empty and not ready, with no data of its own", async () => {
    const store = new MemoryMarketStore();
    expect(await store.market()).toBeNull();
    expect(await store.agents()).toEqual([]);
    expect(await store.ipos()).toEqual([]);
    expect(await store.prices()).toEqual([]);
    expect((await store.asOf()).stale).toBe(true);
    expect((await store.health()).ok).toBe(false);
    expect(await store.portfolio("0x0000000000000000000000000000000000000001")).toMatchObject({ positions: [], bids: [], approvals: [] });
    expect(await store.history("x.vouchmarket.eth", "1d")).toEqual({ range: "1d", points: [] });
  });
  test("summaries are the agents' own fields, as in the example list", async () => {
    const store = seedStore();
    const byName = new Map((await store.agents()).map((s) => [s.name, s]));
    for (const s of example("agents.json").data) expect(byName.get(s.name)).toEqual(s);
    expect(summarize(example("agent-ai-bull.json").data).navUsd).toBe(example("agent-ai-bull.json").data.nav.navUsd);
  });
  test("symbols match in any case and removed agents are gone", async () => {
    const store = seedStore();
    expect((await store.price("TnVdA"))?.symbol).toBe("tNVDA");
    expect(await store.priceHistory("zzz", "1d")).toBeNull();
    store.removeAgent("ai-bull.vouchmarket.eth");
    expect(await store.agent("ai-bull.vouchmarket.eth")).toBeNull();
  });
});
