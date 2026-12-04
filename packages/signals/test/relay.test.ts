import { describe, expect, test } from "bun:test";
import { readFedCutFrom, RELAY_MAX_AGE_MS, type FetchLike, type Signal } from "../src/index.ts";

const NOW = new Date("2026-12-04T16:30:00Z");
const signal = (over: Partial<Signal> = {}): Signal => ({
  id: "polymarket-fed-cut",
  source: "polymarket",
  title: "Fed decision in December",
  url: "https://polymarket.com/event/fed-decision-in-december",
  probability: 0.62,
  change24h: 0.03,
  time: "2026-12-04T16:29:00Z",
  ...over,
});
const serve = (status: number, body: unknown, seen: string[] = []): FetchLike => async (url) => {
  seen.push(url);
  return { ok: status === 200, status, json: async () => body };
};

describe("reading the Fed-cut signal through the API", () => {
  test("takes the polymarket-fed-cut signal from /v1/signals", async () => {
    const seen: string[] = [];
    const s = await readFedCutFrom("https://api.example/", { fetch: serve(200, { data: [signal()], nextCursor: null }, seen), now: NOW });
    expect(s.probability).toBe(0.62);
    expect(seen).toEqual(["https://api.example/v1/signals"]);
  });
  test("refuses a signal older than the limit, so a stalled server never feeds old odds", async () => {
    const old = signal({ time: new Date(NOW.getTime() - RELAY_MAX_AGE_MS - 1000).toISOString() });
    await expect(readFedCutFrom("https://api.example", { fetch: serve(200, { data: [old] }), now: NOW })).rejects.toThrow("stale");
    expect((await readFedCutFrom("https://api.example", { fetch: serve(200, { data: [old] }), now: NOW, maxAgeMs: 600_000 })).probability).toBe(0.62);
  });
  test("refuses an error answer, a missing signal, an unreadable time and an impossible probability", async () => {
    await expect(readFedCutFrom("https://api.example", { fetch: serve(503, {}), now: NOW })).rejects.toThrow("503");
    await expect(readFedCutFrom("https://api.example", { fetch: serve(200, { data: [] }), now: NOW })).rejects.toThrow("no polymarket-fed-cut");
    await expect(readFedCutFrom("https://api.example", { fetch: serve(200, { data: [signal({ time: "soon" })] }), now: NOW })).rejects.toThrow("stale");
    await expect(readFedCutFrom("https://api.example", { fetch: serve(200, { data: [signal({ probability: 1.4 })] }), now: NOW })).rejects.toThrow("invalid probability");
  });
});
