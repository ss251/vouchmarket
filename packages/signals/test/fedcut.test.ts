import { beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { cutMarkets, pickMeetingEvent, readFedCut, type FetchLike, type GammaEvent } from "../src/index.ts";

type Capture = { capturedAt: string; calls: { url: string; status: number; body: unknown }[] };
let capture: Capture;
let now: Date;
let events: GammaEvent[];

beforeAll(async () => {
  capture = (await Bun.file(join(import.meta.dir, "fixtures", "capture.json")).json()) as Capture;
  now = new Date(capture.capturedAt);
  events = ((capture.calls[0] as Capture["calls"][number]).body as { events: GammaEvent[] }).events;
});

const replay = (transform?: (url: string, body: unknown) => unknown): FetchLike => async (url) => {
  const call = capture.calls.find((c) => c.url === url);
  if (!call) throw new Error(`no recorded response for ${url}`);
  const body = transform ? transform(url, structuredClone(call.body)) : call.body;
  return { ok: call.status === 200, status: call.status, json: async () => body };
};

describe("choosing the meeting", () => {
  test("the recorded search holds meeting events and other Fed events; the earliest open meeting is December", () => {
    expect(events.map((e) => e.slug)).toContain("fed-decisions-dec-mar");
    expect(events.map((e) => e.slug)).toContain("how-many-dissent-at-the-december-fed-meeting-20260730000304473");
    expect(pickMeetingEvent(events, now)?.slug).toBe("fed-decision-in-december-20260729232808632");
  });

  test("once December's end date has passed, the next meeting's event is chosen", () => {
    expect(pickMeetingEvent(events, new Date("2026-12-11T00:00:00Z"))?.slug).toBe("fed-decision-in-january-20260729233815502");
    expect(pickMeetingEvent(events, new Date("2027-02-01T00:00:00Z"))?.slug).toBe("fed-decision-in-march-2027");
  });

  test("a closed event is skipped", () => {
    const closed = events.map((e) => (e.slug.startsWith("fed-decision-in-december") ? { ...e, closed: true } : e));
    expect(pickMeetingEvent(closed, now)?.slug).toBe("fed-decision-in-january-20260729233815502");
  });

  test("no meeting event gives null", () => {
    expect(pickMeetingEvent(events.filter((e) => !e.slug.startsWith("fed-decision-in")), now)).toBeNull();
  });

  test("only the decrease brackets count as a cut", () => {
    const december = pickMeetingEvent(events, now) as GammaEvent;
    expect(cutMarkets(december).map((m) => m.groupItemTitle)).toEqual(["50+ bps decrease", "25 bps decrease"]);
  });
});

describe("readFedCut on recorded Polymarket responses", () => {
  test("sums the Yes prices of the decrease brackets and shapes the signal", async () => {
    const signal = await readFedCut({ fetch: replay(), now });
    expect(signal).toEqual({
      id: "polymarket-fed-cut",
      source: "polymarket",
      title: "Fed decreases interest rates after the December 2026 meeting?",
      url: "https://polymarket.com/event/fed-decision-in-december-20260729232808632",
      probability: 0.001,
      change24h: 0,
      time: capture.capturedAt,
    });
  });

  test("probability is the sum of both brackets, not one of them", async () => {
    const signal = await readFedCut({
      fetch: replay((url, body) => {
        if (!url.includes("public-search")) return body;
        for (const e of (body as { events: GammaEvent[] }).events) {
          for (const m of e.markets ?? []) {
            if (m.groupItemTitle === "25 bps decrease") m.outcomePrices = '["0.6","0.4"]';
            if (m.groupItemTitle === "50+ bps decrease") m.outcomePrices = '["0.03","0.97"]';
          }
        }
        return body;
      }),
      now,
    });
    expect(signal.probability).toBe(0.63);
  });

  test("Gamma's own one-day change is used when every cut market has one", async () => {
    const signal = await readFedCut({
      fetch: replay((url, body) => {
        if (!url.includes("public-search")) return body;
        for (const e of (body as { events: GammaEvent[] }).events) for (const m of e.markets ?? []) if (/decrease/.test(m.groupItemTitle ?? "")) m.oneDayPriceChange = 0.02;
        return body;
      }),
      now,
    });
    expect(signal.change24h).toBe(0.04);
  });

  test("the change from the CLOB history is the current price less the price a day ago", async () => {
    const signal = await readFedCut({
      fetch: replay((url, body) => {
        if (url.includes("prices-history")) return { history: [{ t: 1, p: 0.0015 }, { t: 2, p: 0.0005 }] };
        return body;
      }),
      now,
    });
    expect(signal.change24h).toBe(-0.002);
  });

  test("the change is null when the history cannot be read", async () => {
    const signal = await readFedCut({ fetch: replay((url, body) => (url.includes("prices-history") ? { history: [] } : body)), now });
    expect(signal.change24h).toBeNull();
    const failing: FetchLike = async (url) => (url.includes("prices-history") ? { ok: false, status: 500, json: async () => ({}) } : replay()(url));
    expect((await readFedCut({ fetch: failing, now })).change24h).toBeNull();
  });

  test("after December the same call reads January's event", async () => {
    const signal = await readFedCut({ fetch: replay(), now: new Date("2026-12-11T00:00:00Z") });
    expect(signal.url).toBe("https://polymarket.com/event/fed-decision-in-january-20260729233815502");
    expect(signal.title).toContain("January 2027 meeting");
    expect(signal.probability).toBeGreaterThanOrEqual(0);
    expect(signal.probability).toBeLessThanOrEqual(1);
  });

  test("a Gamma error is raised, not swallowed", async () => {
    const down: FetchLike = async () => ({ ok: false, status: 503, json: async () => ({}) });
    await expect(readFedCut({ fetch: down, now })).rejects.toThrow("Polymarket answered 503");
  });

  test("no open meeting event is an error that says so", async () => {
    await expect(readFedCut({ fetch: replay((_u, body) => ({ ...(body as object), events: [] })), now })).rejects.toThrow("No open Polymarket event");
  });
});
