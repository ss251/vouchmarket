import { afterEach, describe, expect, it, vi } from "vitest";
import { api, fixtureGet } from "./api";
import { fxAgents, fxPortfolio, DEMO_HOLDER, DEMO_SPONSOR } from "./fixtures";

const now = Date.parse("2026-12-04T09:00:00Z");

describe("fixtures follow docs/api.md", () => {
  it("wraps every read in the envelope", () => {
    const e = fixtureGet("/v1/market", now);
    expect(e.asOf).toMatchObject({ block: expect.any(Number), stale: false });
    expect(e.asOf.time).toMatch(/Z$/);
  });

  it("filters the leaderboard by status and sorts by return", () => {
    const e = fixtureGet("/v1/agents?status=listed", now) as { data: { label: string; returnPct: number }[] };
    expect(e.data.map((a) => a.label)).toEqual(["ai-bull", "fedwatch"]);
  });

  it("accepts a label or a full name and answers 404 as not_found", () => {
    expect((fixtureGet("/v1/agents/ai-bull", now).data as { name: string }).name).toBe("ai-bull.vouchmarket.eth");
    expect((fixtureGet("/v1/agents/ai-bull.vouchmarket.eth", now).data as { name: string }).name).toBe("ai-bull.vouchmarket.eth");
    expect(() => fixtureGet("/v1/agents/nobody", now)).toThrowError(/No such agent/);
    expect(() => fixtureGet("/v1/agents/ai-bull/delisting", now)).toThrowError(/delisting/);
  });

  it("keeps money as decimal strings with six places", () => {
    for (const a of fxAgents(now)) {
      if (a.nav) expect(a.nav.navUsd).toMatch(/^\d+\.\d{6}$/);
      expect(a.charter.autoLimitUsd).toMatch(/^\d+\.\d{6}$/);
    }
  });

  it("NAV is cash plus holdings, and NAV per share is NAV over outstanding shares", () => {
    for (const a of fxAgents(now).filter((x) => x.nav)) {
      const sum = Number(a.nav!.cashUsd) + a.holdings.reduce((s, h) => s + Number(h.valueUsd), 0);
      expect(sum).toBeCloseTo(Number(a.nav!.navUsd), 1);
      expect(Number(a.nav!.navUsd) / Number(a.nav!.sharesOutstanding)).toBeCloseTo(Number(a.nav!.navPerShareUsd), 3);
    }
  });

  it("every refused trade carries its refusal code, message and revert", () => {
    const e = fixtureGet("/v1/agents/ai-bull/trades?status=refused", now) as { data: { status: string; refusal: { code: string; message: string; revert: string } | null; fillPriceUsd: string | null }[] };
    expect(e.data.length).toBeGreaterThan(0);
    for (const t of e.data) {
      expect(t.status).toBe("refused");
      expect(t.fillPriceUsd).toBeNull();
      expect(t.refusal?.code && t.refusal.message && t.refusal.revert).toBeTruthy();
    }
  });

  it("history is oldest first, at most 300 points, ending at the current NAV", () => {
    const h = fixtureGet("/v1/agents/ai-bull/history?range=all", now).data as { points: { time: string; navPerShareUsd: string }[] };
    expect(h.points.length).toBeLessThanOrEqual(300);
    expect(h.points[0].time < h.points.at(-1)!.time).toBe(true);
    expect(h.points.at(-1)!.navPerShareUsd).toBe("1.244000");
  });

  it("events are oldest first and paged after a sequence number", () => {
    const all = fixtureGet("/v1/events", now).data as { events: { seq: number }[]; last: number };
    const seqs = all.events.map((e) => e.seq);
    expect([...seqs].sort((a, b) => a - b)).toEqual(seqs);
    const after = fixtureGet(`/v1/events?after=${seqs[2]}`, now).data as { events: { seq: number }[] };
    expect(after.events[0].seq).toBe(seqs[3]);
  });

  it("an empty address gets empty lists, the sponsor gets its pending approval", () => {
    expect(fxPortfolio("0x0000000000000000000000000000000000000001", now).positions).toEqual([]);
    expect(fxPortfolio(DEMO_HOLDER, now).positions.length).toBe(3);
    expect(fxPortfolio(DEMO_SPONSOR, now).approvals[0].status).toBe("pending");
  });
});

describe("client", () => {
  it("serves labelled demo data with no API configured", async () => {
    const r = await api.market("");
    expect(r.source).toBe("demo");
  });

  it("falls back to demo data when the API is unreachable", async () => {
    const r = await api.agents({ status: "listed" }, "http://127.0.0.1:9");
    expect(r.source).toBe("demo");
    expect(r.data.length).toBe(2);
  });
});

describe("the server's reads carry VOUCH_API_KEY", () => {
  const KEY = "k".repeat(40);
  const live = () => vi.fn(async (_url: URL, _init?: RequestInit) => new Response(JSON.stringify({ data: [], asOf: { block: 1, time: "2026-12-06T13:00:00Z", stale: false } }), { status: 200 }));
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("sends the key as x-vouch-web-key when it is set", async () => {
    vi.stubEnv("VOUCH_API_URL", "https://api.test");
    vi.stubEnv("VOUCH_API_KEY", KEY);
    const fetch = live();
    vi.stubGlobal("fetch", fetch);
    expect((await api.prices()).source).toBe("live");
    expect(new Headers(fetch.mock.calls[0]?.[1]?.headers).get("x-vouch-web-key")).toBe(KEY);
  });

  it("sends no key when none is set", async () => {
    vi.stubEnv("VOUCH_API_URL", "https://api.test");
    vi.stubEnv("VOUCH_API_KEY", "");
    const fetch = live();
    vi.stubGlobal("fetch", fetch);
    expect((await api.prices()).source).toBe("live");
    expect(new Headers(fetch.mock.calls[0]?.[1]?.headers).has("x-vouch-web-key")).toBe(false);
  });
});
