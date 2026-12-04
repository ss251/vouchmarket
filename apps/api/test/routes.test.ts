import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { ERROR_HTTP_STATUS } from "@agentic-markets/api-types";
import { example, examplePreparer, ManualClock, NOW, ORIGIN, startTestServer } from "./harness.ts";
import type { Res, TestServer } from "./harness.ts";

interface IndexEntry {
  file: string;
  method: string;
  path: string;
  query?: string;
  status: number;
  request?: { file: string };
}
const index: IndexEntry[] = example("index.json");
const code = async (res: Res) => (await res.json()).error.code as string;

let s: TestServer;
beforeAll(() => {
  s = startTestServer({ preparer: examplePreparer(), allowedOrigins: [ORIGIN], rateLimit: { ratePerSecond: 20, burst: 1_000_000 } });
});
afterAll(() => s.stop());

describe("every route answers with its example payload", () => {
  for (const e of index.filter((x) => x.method === "GET" && x.status === 200 && x.file !== "events.json")) {
    test("GET " + e.path + (e.query ? "?" + e.query : ""), async () => {
      const res = await s.get(e.path + (e.query ? "?" + e.query : ""));
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toContain("application/json");
      expect(await res.json()).toEqual(example(e.file));
    });
  }
  for (const e of index.filter((x) => x.method === "POST" && x.status === 200)) {
    test("POST " + e.path, async () => {
      const res = await s.post(e.path, example(e.request!.file));
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.data).toEqual(example(e.file).data);
      expect(body.asOf).toEqual(example("agents.json").asOf);
    });
  }
  for (const e of index.filter((x) => x.status >= 400 && x.file !== "error-rate-limited.json")) {
    test(e.method + " " + e.path + " answers " + e.status + " as in " + e.file, async () => {
      const path = e.path + (e.query ? "?" + e.query : "");
      const res = e.method === "GET" ? await s.get(path) : await s.post(path, { bidder: "0x5A6B7c8d9E0F1a2B3C4D5e6f7A8B9C0d1e2f3a4b", budgetUsd: "1500", maxPriceUsd: "0.95" });
      expect(res.status).toBe(e.status);
      expect(await res.json()).toEqual(example(e.file));
    });
  }
});

describe("envelope and asOf", () => {
  test("data comes with the block it was read at", async () => {
    const body = await (await s.get("/v1/agents/ai-bull")).json();
    expect(Object.keys(body).sort()).toEqual(["asOf", "data"]);
    expect(body.asOf).toEqual({ block: expect.any(Number), time: expect.stringMatching(/Z$/), stale: false });
  });
  test("lists add nextCursor beside data", async () => {
    const body = await (await s.get("/v1/agents")).json();
    expect(Object.keys(body).sort()).toEqual(["asOf", "data", "nextCursor"]);
  });
  test("a stale store is passed through", async () => {
    const t = startTestServer();
    t.store.setAsOf({ block: 12270011, time: "2026-12-04T11:41:00Z", stale: true });
    expect((await (await t.get("/v1/market")).json()).asOf.stale).toBe(true);
    t.stop();
  });
  test("health has no envelope", async () => {
    const body = await (await s.get("/v1/health")).json();
    expect(body.asOf).toBeUndefined();
    expect(body.ok).toBe(true);
  });
  test("an empty store answers 503 unavailable instead of inventing a market", async () => {
    const t = startTestServer({ seed: false });
    for (const path of ["/v1/market", "/v1/fleet"]) {
      const res = await t.get(path);
      expect(res.status).toBe(503);
      expect(await code(res)).toBe("unavailable");
    }
    expect((await (await t.get("/v1/agents")).json()).data).toEqual([]);
    t.stop();
  });
});

describe("errors", () => {
  test("404 not_found names the resource", async () => {
    const cases: Array<[string, string]> = [
      ["/v1/agents/nobody", "agent"],
      ["/v1/agents/nobody/holdings", "agent"],
      ["/v1/ipos/nobody", "ipo"],
      ["/v1/ipos/nobody/bids", "ipo"],
      ["/v1/approvals/apr_999", "approval"],
      ["/v1/prices/tZZZ", "price"],
      ["/v1/prices/tZZZ/history", "price"],
      ["/v1/agents/ai-bull/delisting", "delisting"],
      ["/v1/nothing", "route"],
      ["/v1/agents/ai-bull.other.eth", "agent"],
      ["/v1/agents/-bad-", "agent"],
    ];
    for (const [path, resource] of cases) {
      const res = await s.get(path);
      expect(res.status).toBe(404);
      const body = await res.json();
      expect(body.error.code).toBe("not_found");
      expect(body.error.details.resource).toBe(resource);
      expect(typeof body.error.message).toBe("string");
    }
  });
  test("a wrong method on a known path is a 404 too", async () => {
    const res = await s.post("/v1/agents", {});
    expect(res.status).toBe(404);
  });
  test("every error carries the status of its code", async () => {
    const res = await s.get("/v1/agents?limit=0");
    expect(res.status).toBe(ERROR_HTTP_STATUS[(await code(res.clone())) as keyof typeof ERROR_HTTP_STATUS]);
  });
  test("400 bad_request on a bad cursor, limit, range, sort, status and types", async () => {
    const cases: Array<[string, string]> = [
      ["/v1/agents?cursor=not-a-cursor", "cursor"],
      ["/v1/agents?cursor=" + Buffer.from('{"k":1}').toString("base64url"), "cursor"],
      ["/v1/agents?limit=0", "limit"],
      ["/v1/agents?limit=101", "limit"],
      ["/v1/agents?limit=ten", "limit"],
      ["/v1/agents?sort=best", "sort"],
      ["/v1/agents?status=live", "status"],
      ["/v1/agents/ai-bull/history?range=1y", "range"],
      ["/v1/agents/ai-bull/trades?status=lost", "status"],
      ["/v1/events?limit=201", "limit"],
      ["/v1/events?after=-1", "after"],
      ["/v1/events?types=trade,nonsense", "types"],
      ["/v1/stream?types=nonsense", "types"],
      ["/v1/approvals?agent=@@", "agent"],
    ];
    for (const [path, field] of cases) {
      const res = await s.get(path);
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error.code).toBe("bad_request");
      expect(body.error.details.field).toBe(field);
    }
  });
  test("400 invalid_address on a path, a query and a body", async () => {
    for (const path of ["/v1/portfolio/0x1234", "/v1/portfolio/vitalik.eth", "/v1/portfolio/0x" + "g".repeat(40), "/v1/ipos/momentum-v2/bids?bidder=0x12", "/v1/approvals?approver=nope"]) {
      const res = await s.get(path);
      expect(res.status).toBe(400);
      expect(await code(res)).toBe("invalid_address");
    }
    const res = await s.post("/v1/ipos/momentum-v2/bids/prepare", { bidder: "0xabc", budgetUsd: "10", maxPriceUsd: "1.5" });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error.code).toBe("invalid_address");
    expect(body.error.details.field).toBe("bidder");
  });
  test("an address in any case is accepted and answered checksummed", async () => {
    const upper = "0x5A6B7C8D9E0F1A2B3C4D5E6F7A8B9C0D1E2F3A4B";
    const body = await (await s.get("/v1/portfolio/" + upper.toLowerCase())).json();
    expect(body.data.address).toBe("0x5A6B7c8d9E0F1a2B3C4D5e6f7A8B9C0d1e2f3a4b");
    expect(body.data.positions.length).toBe(2);
  });
  test("422 invalid_amount on a bad amount", async () => {
    const bidder = "0x5A6B7c8d9E0F1a2B3C4D5e6f7A8B9C0d1e2f3a4b";
    for (const budgetUsd of ["-5", "0", "0.000000", "abc", "1e3", "1.1234567", ""]) {
      const res = await s.post("/v1/ipos/momentum-v2/bids/prepare", { bidder, budgetUsd, maxPriceUsd: "1.5" });
      expect(await code(res)).toBe(budgetUsd === "" ? "bad_request" : "invalid_amount");
    }
    const res = await s.post("/v1/agents/ai-bull/quote", { trader: bidder, side: "buy", amount: "1.0000000000000000001", amountIn: "shares" });
    expect(await code(res)).toBe("invalid_amount");
    const usd = await s.post("/v1/agents/ai-bull/quote", { trader: bidder, side: "buy", amount: "1.0000001", amountIn: "usd" });
    expect(await code(usd)).toBe("invalid_amount");
  });
  test("400 bad_request on malformed JSON and missing fields", async () => {
    const bad = await s.post("/v1/swaps/prepare", "{not json");
    expect(bad.status).toBe(400);
    expect((await bad.json()).error.details.field).toBe("body");
    const list = await s.post("/v1/swaps/prepare", "[]");
    expect(list.status).toBe(400);
    const missing = await s.post("/v1/agents/ai-bull/quote", { side: "buy", amount: "5", amountIn: "usd" });
    expect(missing.status).toBe(400);
    expect((await missing.json()).error.details.field).toBe("trader");
    const side = await s.post("/v1/agents/ai-bull/quote", { trader: "0x5A6B7c8d9E0F1a2B3C4D5e6f7A8B9C0d1e2f3a4b", side: "hold", amount: "5", amountIn: "usd" });
    expect((await side.json()).error.details.field).toBe("side");
    const slip = await s.post("/v1/agents/ai-bull/quote", { trader: "0x5A6B7c8d9E0F1a2B3C4D5e6f7A8B9C0d1e2f3a4b", side: "buy", amount: "5", amountIn: "usd", slippageBps: 0 });
    expect((await slip.json()).error.details.field).toBe("slippageBps");
  });
  test("an unexpected failure in the store is a 503, not a crash", async () => {
    const t = startTestServer();
    t.store.agents = async () => {
      throw new Error("index offline");
    };
    const res = await t.get("/v1/agents");
    expect(res.status).toBe(503);
    expect(await code(res)).toBe("unavailable");
    t.stop();
  });
});

describe("names", () => {
  const full = "ai-bull.vouchmarket.eth";
  test("the label, the full name and any case reach the same agent", async () => {
    for (const name of ["ai-bull", full, "AI-BULL", "Ai-Bull.VouchMarket.eth", encodeURIComponent(full)]) {
      const body = await (await s.get("/v1/agents/" + name)).json();
      expect(body.data.name).toBe(full);
    }
    for (const sub of ["holdings", "charter", "trades", "history", "ens"]) {
      expect((await s.get("/v1/agents/ai-bull/" + sub)).status).toBe(200);
    }
    expect((await s.get("/v1/ipos/fedwatch")).status).toBe(200);
    expect((await s.get("/v1/ipos/FEDWATCH.vouchmarket.eth/bids")).status).toBe(200);
  });
  test("responses carry the full name", async () => {
    const trades = (await (await s.get("/v1/agents/ai-bull/trades")).json()).data;
    expect(trades.every((t: { agent: string }) => t.agent === full)).toBe(true);
  });
  test("the agent filter of approvals takes either form", async () => {
    for (const agent of ["ai-bull", full]) {
      const body = await (await s.get("/v1/approvals?agent=" + agent)).json();
      expect(body.data.map((a: { id: string }) => a.id)).toEqual(["apr_7"]);
    }
  });
  test("a symbol is case-insensitive", async () => {
    for (const symbol of ["tnvda", "TNVDA", "tNVDA"]) expect((await (await s.get("/v1/prices/" + symbol)).json()).data.symbol).toBe("tNVDA");
  });
});

describe("filters, sorting and paging", () => {
  test("agents default to every status but closed, sorted by return", async () => {
    const t = startTestServer();
    const closed = structuredClone(example("agent-momentum.json").data);
    closed.name = "old.vouchmarket.eth";
    closed.label = "old";
    closed.status = "closed";
    t.store.upsertAgent(closed);
    const names = (await (await t.get("/v1/agents")).json()).data.map((a: { label: string }) => a.label);
    expect(names).toEqual(["ai-bull", "fedwatch", "momentum", "momentum-v2"]);
    const all = (await (await t.get("/v1/agents?status=closed")).json()).data.map((a: { label: string }) => a.label);
    expect(all).toEqual(["old"]);
    t.stop();
  });
  test("status accepts a comma list and sort changes the order", async () => {
    const listed = (await (await s.get("/v1/agents?status=listed")).json()).data;
    expect(listed.map((a: { label: string }) => a.label)).toEqual(["ai-bull", "fedwatch"]);
    const byNav = (await (await s.get("/v1/agents?sort=nav&status=listed,redeemable")).json()).data.map((a: { label: string }) => a.label);
    expect(byNav).toEqual(["ai-bull", "fedwatch", "momentum"]);
    const byPremium = (await (await s.get("/v1/agents?sort=premium&status=listed")).json()).data.map((a: { label: string }) => a.label);
    expect(byPremium).toEqual(["fedwatch", "ai-bull"]);
    const byListed = (await (await s.get("/v1/agents?sort=listed&status=listed,redeemable")).json()).data.map((a: { label: string }) => a.label);
    expect(byListed).toEqual(["ai-bull", "fedwatch", "momentum"]);
    const byAlpha = (await (await s.get("/v1/agents?sort=alpha")).json()).data.map((a: { label: string }) => a.label);
    expect(byAlpha).toEqual(["ai-bull", "fedwatch", "momentum", "momentum-v2"]);
  });
  test("pages follow the cursor without gaps or repeats, newest first", async () => {
    const all = example("agent-ai-bull-trades.json").data.map((t: { id: string }) => t.id);
    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const body: any = await (await s.get("/v1/agents/ai-bull/trades?limit=3" + (cursor ? "&cursor=" + cursor : ""))).json();
      expect(body.data.length).toBeLessThanOrEqual(3);
      seen.push(...body.data.map((t: { id: string }) => t.id));
      cursor = body.nextCursor;
      pages++;
    } while (cursor);
    expect(seen).toEqual(all);
    expect(pages).toBe(3);
  });
  test("the last page has a null cursor and a full list needs none", async () => {
    expect((await (await s.get("/v1/agents/ai-bull/trades?limit=100")).json()).nextCursor).toBeNull();
    expect((await (await s.get("/v1/agents/ai-bull/trades?limit=7")).json()).nextCursor).toBeNull();
    expect((await (await s.get("/v1/agents/ai-bull/trades?limit=6")).json()).nextCursor).not.toBeNull();
  });
  test("trades filter by status", async () => {
    const refused = (await (await s.get("/v1/agents/ai-bull/trades?status=refused")).json()).data;
    expect(refused.map((t: { refusal: { code: string } }) => t.refusal.code)).toEqual(["over_limit", "asset_not_allowed"]);
    const mixed = (await (await s.get("/v1/agents/ai-bull/trades?status=held,approved")).json()).data;
    expect(mixed.map((t: { status: string }) => t.status)).toEqual(["held", "approved"]);
  });
  test("ipos default to scheduled, auction and ended, soonest end first", async () => {
    expect((await (await s.get("/v1/ipos")).json()).data.map((i: { agent: string }) => i.agent)).toEqual(["momentum-v2.vouchmarket.eth"]);
    const listed = (await (await s.get("/v1/ipos?status=listed")).json()).data.map((i: { agent: string }) => i.agent);
    expect(listed).toEqual(["momentum.vouchmarket.eth", "fedwatch.vouchmarket.eth", "ai-bull.vouchmarket.eth"]);
  });
  test("bids filter by bidder and come newest first", async () => {
    const bids = (await (await s.get("/v1/ipos/momentum-v2/bids")).json()).data;
    expect(bids[0].time > bids[bids.length - 1].time).toBe(true);
    const mine = (await (await s.get("/v1/ipos/momentum-v2/bids?bidder=" + "0x5a6b7c8d9e0f1a2b3c4d5e6f7a8b9c0d1e2f3a4b")).json()).data;
    expect(mine.map((b: { id: string }) => b.id)).toEqual(["12"]);
  });
  test("approvals filter by approver and status", async () => {
    const sponsor = "0x6F7B40Bdc6BcF6963c84d411bf3388E104A1C1c4";
    expect((await (await s.get("/v1/approvals?approver=" + sponsor)).json()).data.map((a: { id: string }) => a.id)).toEqual(["apr_7"]);
    expect((await (await s.get("/v1/approvals?approver=0xB431A71E6a7BE8eCF537C9c45d185fedeae48Bcf&status=approved")).json()).data.map((a: { id: string }) => a.id)).toEqual(["apr_12"]);
    expect((await (await s.get("/v1/approvals?status=pending,approved")).json()).data.map((a: { id: string }) => a.id)).toEqual(["apr_12", "apr_7"]);
  });
  test("history keeps at most 300 points, evenly spaced, with the ends", async () => {
    const t = startTestServer();
    const points = Array.from({ length: 1000 }, (_, i) => ({ time: new Date(NOW + i * 60000).toISOString().replace(".000Z", "Z"), navPerShareUsd: "1.000000", sharePriceUsd: null, spyIndex: "1.000000" }));
    t.store.setHistory("ai-bull.vouchmarket.eth", { range: "7d", points });
    const got = (await (await t.get("/v1/agents/ai-bull/history?range=7d")).json()).data;
    expect(got.range).toBe("7d");
    expect(got.points.length).toBe(300);
    expect(got.points[0].time).toBe(points[0]!.time);
    expect(got.points[299].time).toBe(points[999]!.time);
    t.stop();
  });
  test("price history defaults to the last day", async () => {
    const body = await (await s.get("/v1/prices/tnvda/history")).json();
    expect(body.data.points.length).toBe(24);
    expect((await (await s.get("/v1/prices/tnvda/history?range=1h")).json()).data.points).toEqual([]);
  });
  test("delistings come newest first and only for delisted agents", async () => {
    const t = startTestServer();
    const later = structuredClone(example("agent-momentum.json").data);
    later.name = "later.vouchmarket.eth";
    later.label = "later";
    later.delisting.triggeredAt = "2026-12-04T16:00:00Z";
    t.store.upsertAgent(later);
    const names = (await (await t.get("/v1/delistings")).json()).data.map((a: { label: string }) => a.label);
    expect(names).toEqual(["later", "momentum"]);
    t.stop();
  });
  test("an unknown address has empty lists, not a 404", async () => {
    const body = await (await s.get("/v1/portfolio/0x0000000000000000000000000000000000000001")).json();
    expect(body.data.positions).toEqual([]);
    expect(body.data.approvals).toEqual([]);
  });
});

describe("CORS", () => {
  test("GET routes allow any origin", async () => {
    for (const origin of [ORIGIN, "https://evil.example", "null"]) {
      const res = await s.get("/v1/agents", { Origin: origin });
      expect(res.headers.get("access-control-allow-origin")).toBe("*");
    }
    expect((await s.get("/v1/health")).headers.get("access-control-allow-origin")).toBe("*");
    expect((await s.get("/v1/nothing")).headers.get("access-control-allow-origin")).toBe("*");
  });
  test("POST routes answer only the allowed origins", async () => {
    const body = example("agent-ai-bull-quote.request.json");
    const ok = await s.post("/v1/agents/ai-bull/quote", body, { Origin: ORIGIN });
    expect(ok.headers.get("access-control-allow-origin")).toBe(ORIGIN);
    expect(ok.headers.get("vary")).toBe("Origin");
    const other = await s.post("/v1/agents/ai-bull/quote", body, { Origin: "https://evil.example" });
    expect(other.headers.get("access-control-allow-origin")).toBeNull();
    const none = await s.post("/v1/agents/ai-bull/quote", body);
    expect(none.headers.get("access-control-allow-origin")).toBeNull();
    const failed = await s.post("/v1/agents/nobody/quote", body, { Origin: ORIGIN });
    expect(failed.status).toBe(404);
    expect(failed.headers.get("access-control-allow-origin")).toBe(ORIGIN);
  });
  test("preflight for a POST route succeeds for an allowed origin only", async () => {
    const ask = (origin: string) => fetch(s.base + "/v1/agents/ai-bull/quote", { method: "OPTIONS", headers: { Origin: origin, "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "content-type" } });
    const ok = await ask(ORIGIN);
    expect(ok.status).toBe(204);
    expect(ok.headers.get("access-control-allow-origin")).toBe(ORIGIN);
    expect(ok.headers.get("access-control-allow-methods")).toContain("POST");
    expect(ok.headers.get("access-control-allow-headers")).toContain("Content-Type");
    expect((await ask("https://evil.example")).headers.get("access-control-allow-origin")).toBeNull();
  });
  test("preflight for a GET route allows any origin, and the stream too", async () => {
    for (const path of ["/v1/agents", "/v1/stream"]) {
      const res = await fetch(s.base + path, { method: "OPTIONS", headers: { Origin: "https://anywhere.example", "Access-Control-Request-Method": "GET", "Access-Control-Request-Headers": "last-event-id" } });
      expect(res.status).toBe(204);
      expect(res.headers.get("access-control-allow-origin")).toBe("*");
      expect(res.headers.get("access-control-allow-headers")).toContain("Last-Event-ID");
    }
  });
  test("without API_ALLOWED_ORIGINS no origin may POST from a browser", async () => {
    const t = startTestServer({ preparer: examplePreparer() });
    const res = await t.post("/v1/agents/ai-bull/quote", example("agent-ai-bull-quote.request.json"), { Origin: ORIGIN });
    expect(res.status).toBe(200);
    expect(res.headers.get("access-control-allow-origin")).toBeNull();
    t.stop();
  });
  test("a star in the list allows every origin", async () => {
    const t = startTestServer({ preparer: examplePreparer(), allowedOrigins: ["*"] });
    const res = await t.post("/v1/agents/ai-bull/quote", example("agent-ai-bull-quote.request.json"), { Origin: "https://x.example" });
    expect(res.headers.get("access-control-allow-origin")).toBe("https://x.example");
    t.stop();
  });
});

describe("rate limit", () => {
  test("20 a second with a burst of 60, then 429 with Retry-After", async () => {
    const t = startTestServer();
    for (let i = 0; i < 60; i++) expect((await t.get("/v1/health")).status).toBe(200);
    const limited = await t.get("/v1/health", { Origin: ORIGIN });
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBe("1");
    expect(limited.headers.get("access-control-allow-origin")).toBe("*");
    expect(await limited.json()).toEqual(example("error-rate-limited.json"));
    t.clock.advance(100);
    expect((await t.get("/v1/health")).status).toBe(200);
    expect((await t.get("/v1/health")).status).toBe(200);
    expect((await t.get("/v1/health")).status).toBe(429);
    t.clock.advance(1000);
    for (let i = 0; i < 20; i++) expect((await t.get("/v1/health")).status).toBe(200);
    expect((await t.get("/v1/health")).status).toBe(429);
    t.stop();
  });
  test("each address has its own bucket, taken from X-Forwarded-For only when trusted", async () => {
    const t = startTestServer({ trustProxy: true, rateLimit: { ratePerSecond: 20, burst: 2 } });
    const as = (ip: string) => t.get("/v1/health", { "X-Forwarded-For": ip + ", 10.0.0.1" });
    expect((await as("1.1.1.1")).status).toBe(200);
    expect((await as("1.1.1.1")).status).toBe(200);
    expect((await as("1.1.1.1")).status).toBe(429);
    expect((await as("2.2.2.2")).status).toBe(200);
    t.stop();
    const direct = startTestServer({ rateLimit: { ratePerSecond: 20, burst: 2 } });
    for (const ip of ["1.1.1.1", "2.2.2.2", "3.3.3.3"]) await direct.get("/v1/health", { "X-Forwarded-For": ip });
    expect((await direct.get("/v1/health", { "X-Forwarded-For": "4.4.4.4" })).status).toBe(429);
    direct.stop();
  });
  test("idle buckets are swept on the injected scheduler", async () => {
    const t = startTestServer();
    await t.get("/v1/health");
    expect(t.scheduler.active(60000)).toBe(1);
    t.clock.advance(5000);
    t.scheduler.fire(60000);
    t.stop();
    expect(t.scheduler.active(60000)).toBe(0);
  });
});

describe("prepare and submit", () => {
  const bidder = "0x5A6B7c8d9E0F1a2B3C4D5e6f7A8B9C0d1e2f3a4b";
  const sponsor = "0x6F7B40Bdc6BcF6963c84d411bf3388E104A1C1c4";
  const bare = () => startTestServer();

  test("every prepare and submit route answers 503 unavailable without a preparer", async () => {
    const t = bare();
    const cases: Array<[string, unknown]> = [
      ["/v1/ipos/momentum-v2/bids/prepare", example("ipo-momentum-v2-bids-prepare.request.json")],
      ["/v1/ipos/ai-bull/claim/prepare", { bidder }],
      ["/v1/agents/ai-bull/quote", example("agent-ai-bull-quote.request.json")],
      ["/v1/swaps/prepare", example("swaps-prepare.request.json")],
      ["/v1/agents/momentum/redeem/prepare", example("agent-momentum-redeem-prepare.request.json")],
      ["/v1/approvals/apr_7/prepare", example("approval-apr_7-prepare.request.json")],
      ["/v1/approvals/apr_7/submit", example("approval-apr_7-submit.request.json")],
    ];
    for (const [path, body] of cases) {
      const res = await t.post(path, body);
      expect(res.status).toBe(503);
      expect(await code(res)).toBe("unavailable");
    }
    t.stop();
  });
  test("a bid needs a live auction and a price above the clearing price", async () => {
    const aiBull = await s.post("/v1/ipos/ai-bull/bids/prepare", { bidder, budgetUsd: "100", maxPriceUsd: "2" });
    expect(aiBull.status).toBe(409);
    expect(await code(aiBull)).toBe("auction_not_live");
    const low = await s.post("/v1/ipos/momentum-v2/bids/prepare", { bidder, budgetUsd: "100", maxPriceUsd: "0.97" });
    expect(low.status).toBe(422);
    const body = await low.json();
    expect(body.error.code).toBe("below_clearing_price");
    expect(body.error.details.clearingPriceUsd).toBe("0.970000");
    expect((await s.post("/v1/ipos/momentum-v2/bids/prepare", { bidder, budgetUsd: "100", maxPriceUsd: "0.970001" })).status).toBe(200);
    expect((await s.post("/v1/ipos/momentum-v2/bids/prepare", { bidder, budgetUsd: "100", maxPriceUsd: "1.1" })).status).toBe(200);
  });
  test("a claim needs the auction to have ended", async () => {
    const live = await s.post("/v1/ipos/momentum-v2/claim/prepare", { bidder });
    expect(live.status).toBe(409);
    expect(await code(live)).toBe("auction_not_live");
    expect((await s.post("/v1/ipos/ai-bull/claim/prepare", { bidder })).status).toBe(200);
  });
  test("a quote needs an open share pool", async () => {
    const trader = bidder;
    for (const name of ["momentum", "momentum-v2"]) {
      const res = await s.post("/v1/agents/" + name + "/quote", { trader, side: "buy", amount: "10", amountIn: "usd" });
      expect(res.status).toBe(409);
      expect(await code(res)).toBe("market_halted");
    }
  });
  test("the default slippage of 50 basis points reaches the preparer", async () => {
    let seen: unknown;
    const t = startTestServer({ preparer: { ...examplePreparer(), quote: async (_agent, request) => ((seen = request), example("agent-ai-bull-quote.json").data) } });
    await t.post("/v1/agents/ai-bull/quote", { trader: bidder.toLowerCase(), side: "sell", amount: "5", amountIn: "shares" });
    expect(seen).toEqual({ trader: bidder, side: "sell", amount: "5", amountIn: "shares", slippageBps: 50 });
    t.stop();
  });
  test("a preparer error keeps its code and details", async () => {
    const { ApiException } = await import("../src/errors.ts");
    const t = startTestServer({ preparer: { ...examplePreparer(), prepareSwap: async () => { throw new ApiException("quote_expired", "The quote expired at 2026-12-04T16:30:30Z.", { quoteId: "q_1" }); } } });
    const res = await t.post("/v1/swaps/prepare", { quoteId: "q_1" });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toEqual({ code: "quote_expired", message: "The quote expired at 2026-12-04T16:30:30Z.", details: { quoteId: "q_1" } });
    t.stop();
  });
  test("a swap needs a quote id, and a signature if one is sent must be hex", async () => {
    expect((await s.post("/v1/swaps/prepare", {})).status).toBe(400);
    expect((await s.post("/v1/swaps/prepare", { quoteId: "q_1", permitSignature: "nothex" })).status).toBe(400);
    expect((await s.post("/v1/swaps/prepare", { quoteId: "q_1" })).status).toBe(200);
  });
  test("redemption opens only after liquidation settles", async () => {
    const res = await s.post("/v1/agents/ai-bull/redeem/prepare", { holder: bidder });
    expect(res.status).toBe(422);
    expect(await code(res)).toBe("redemption_not_open");
    expect((await s.post("/v1/agents/momentum/redeem/prepare", { holder: bidder })).status).toBe(200);
    const t = startTestServer({ preparer: examplePreparer() });
    const pending = structuredClone(example("agent-momentum.json").data);
    pending.status = "delisting";
    pending.delisting.liquidation.status = "pending_approval";
    t.store.upsertAgent(pending);
    expect(await code(await t.post("/v1/agents/momentum/redeem/prepare", { holder: bidder }))).toBe("redemption_not_open");
    t.stop();
  });
  test("an approval can be decided only by an approver, while pending and before it expires", async () => {
    const notApprover = await s.post("/v1/approvals/apr_7/prepare", { decision: "approve", signer: bidder });
    expect(notApprover.status).toBe(403);
    expect(await code(notApprover)).toBe("not_authorized");
    const decided = await s.post("/v1/approvals/apr_12/submit", { decision: "approve", signer: "0xB431A71E6a7BE8eCF537C9c45d185fedeae48Bcf", signature: "0x00" });
    expect(decided.status).toBe(409);
    expect(await code(decided)).toBe("already_decided");
    const ok = await s.post("/v1/approvals/apr_7/prepare", { decision: "deny", signer: sponsor.toLowerCase() });
    expect(ok.status).toBe(200);
    expect((await s.post("/v1/approvals/apr_7/prepare", { decision: "maybe", signer: sponsor })).status).toBe(400);
    expect((await s.post("/v1/approvals/apr_7/submit", { decision: "approve", signer: sponsor })).status).toBe(400);
    expect((await s.post("/v1/approvals/apr_404/prepare", { decision: "approve", signer: sponsor })).status).toBe(404);

    const t = startTestServer({ preparer: examplePreparer() });
    t.clock.ms = Date.parse("2026-12-05T16:10:41Z");
    const late = await t.post("/v1/approvals/apr_7/prepare", { decision: "approve", signer: sponsor });
    expect(late.status).toBe(410);
    expect(await code(late)).toBe("expired");
    t.stop();
  });
  test("the clock helper starts at the example time", () => {
    expect(new ManualClock().now()).toBe(NOW);
  });
});
