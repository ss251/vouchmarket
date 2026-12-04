import { afterEach, describe, expect, test } from "bun:test";
import type { NewStreamEvent } from "@agentic-markets/api-types";
import { example, exampleEvents, openSse, parseFrame, startTestServer } from "./harness.ts";
import type { TestServer } from "./harness.ts";

const events = (): NewStreamEvent[] => exampleEvents().map(({ seq: _seq, ...rest }) => rest as NewStreamEvent);
const byType = (type: string) => events().find((e) => e.type === type)!;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

let servers: TestServer[] = [];
let streams: Array<{ close(): void }> = [];
afterEach(() => {
  for (const s of streams) s.close();
  for (const s of servers) s.stop();
  streams = [];
  servers = [];
});
const start = (options: Parameters<typeof startTestServer>[0] = {}) => {
  const s = startTestServer({ seed: false, ...options });
  servers.push(s);
  return s;
};
const connect = async (s: TestServer, path = "/v1/stream", headers: Record<string, string> = {}) => {
  const stream = await openSse(s.base + path, headers);
  streams.push(stream);
  return stream;
};

describe("the stream", () => {
  test("opens with the headers of an event stream, open to any origin, and sends retry once", async () => {
    const s = start();
    const stream = await connect(s, "/v1/stream", { Origin: "https://anywhere.example" });
    expect(stream.res.status).toBe(200);
    expect(stream.res.headers.get("content-type")).toContain("text/event-stream");
    expect(stream.res.headers.get("cache-control")).toContain("no-cache");
    expect(stream.res.headers.get("access-control-allow-origin")).toBe("*");
    expect(parseFrame(await stream.next())).toEqual({ retry: "3000" });
  });

  test("sends each event as id, event and data, with the sequence number as the id", async () => {
    const s = start();
    const stream = await connect(s);
    await stream.next();
    const sent = s.bus.publish(byType("trade"));
    s.bus.publish(byType("price"));
    const [first, second] = (await stream.take(2)).map(parseFrame);
    expect(first).toEqual({ id: "1", event: "trade", data: sent });
    expect(first!.data.seq).toBe(1);
    expect(first!.data.data.id).toBe((byType("trade").data as { id: string }).id);
    expect(second!.id).toBe("2");
    expect(second!.event).toBe("price");
  });

  test("sends nothing from before the connection when the client has no Last-Event-ID", async () => {
    const s = start();
    s.bus.publish(byType("trade"));
    const stream = await connect(s);
    await stream.next();
    s.bus.publish(byType("price"));
    expect(parseFrame(await stream.next()).id).toBe("2");
  });

  test("replays what a reconnecting client missed, in order, then goes live", async () => {
    const s = start();
    for (const e of events().slice(0, 6)) s.bus.publish(e);
    const stream = await connect(s, "/v1/stream", { "Last-Event-ID": "2" });
    expect(parseFrame(await stream.next())).toEqual({ retry: "3000" });
    const replay = (await stream.take(4)).map(parseFrame);
    expect(replay.map((f) => f.id)).toEqual(["3", "4", "5", "6"]);
    expect(replay.map((f) => f.event)).toEqual(events().slice(2, 6).map((e) => e.type));
    s.bus.publish(events()[6]!);
    expect(parseFrame(await stream.next()).id).toBe("7");
  });

  test("replays nothing when the client is already up to date", async () => {
    const s = start();
    for (const e of events().slice(0, 3)) s.bus.publish(e);
    const stream = await connect(s, "/v1/stream", { "Last-Event-ID": "3" });
    await stream.next();
    s.bus.publish(events()[3]!);
    expect(parseFrame(await stream.next()).id).toBe("4");
  });

  test("sends reset when the gap is older than the buffer, then resumes live", async () => {
    const s = start({ capacity: 5 });
    for (const e of events().slice(0, 10)) s.bus.publish(e);
    expect(s.bus.oldest()).toBe(6);
    const stream = await connect(s, "/v1/stream", { "Last-Event-ID": "2" });
    await stream.next();
    const reset = parseFrame(await stream.next());
    expect(reset.event).toBe("reset");
    expect(reset.id).toBe("10");
    expect(reset.data).toEqual({ seq: 10, type: "reset", time: "2026-12-04T16:30:00Z", agent: null, data: {} });
    s.bus.publish(events()[10]!);
    const live = parseFrame(await stream.next());
    expect(live.id).toBe("11");
    expect(live.event).toBe(events()[10]!.type);
  });

  test("the oldest id that can still be replayed does not reset", async () => {
    const s = start({ capacity: 5 });
    for (const e of events().slice(0, 10)) s.bus.publish(e);
    const stream = await connect(s, "/v1/stream", { "Last-Event-ID": "5" });
    await stream.next();
    const frames = (await stream.take(5)).map(parseFrame);
    expect(frames.map((f) => f.id)).toEqual(["6", "7", "8", "9", "10"]);
    expect(frames.some((f) => f.event === "reset")).toBe(false);
  });

  test("sends reset when the client's id is ahead of this server's, as after a restart", async () => {
    const s = start();
    for (const e of events().slice(0, 3)) s.bus.publish(e);
    const stream = await connect(s, "/v1/stream", { "Last-Event-ID": "99" });
    await stream.next();
    const reset = parseFrame(await stream.next());
    expect(reset.event).toBe("reset");
    expect(reset.id).toBe("3");
    const empty = start();
    const again = await connect(empty, "/v1/stream", { "Last-Event-ID": "7" });
    await again.next();
    expect(parseFrame(await again.next()).event).toBe("reset");
  });

  test("ignores a Last-Event-ID that is not a number", async () => {
    const s = start();
    s.bus.publish(byType("trade"));
    const stream = await connect(s, "/v1/stream", { "Last-Event-ID": "abc" });
    await stream.next();
    s.bus.publish(byType("price"));
    expect(parseFrame(await stream.next()).id).toBe("2");
  });

  test("the types filter keeps only those events, live and in replay", async () => {
    const s = start();
    for (const e of events()) s.bus.publish(e);
    const total = s.bus.last();
    const wanted = events().filter((e) => e.type === "trade" || e.type === "nav");
    const stream = await connect(s, "/v1/stream?types=trade,nav", { "Last-Event-ID": "0" });
    await stream.next();
    const replay = (await stream.take(wanted.length)).map(parseFrame);
    expect(replay.map((f) => f.event)).toEqual(wanted.map((e) => e.type));
    s.bus.publish(byType("price"));
    s.bus.publish(byType("approval"));
    s.bus.publish(byType("nav"));
    const live = parseFrame(await stream.next());
    expect(live.event).toBe("nav");
    expect(live.id).toBe(String(total + 3));
  });

  test("the agent filter takes a label or a full name and drops events of other agents and prices", async () => {
    const s = start();
    for (const e of events()) s.bus.publish(e);
    const mine = events().filter((e) => e.agent === "ai-bull.vouchmarket.eth");
    expect(mine.length).toBeGreaterThan(2);
    for (const agent of ["ai-bull", "ai-bull.vouchmarket.eth"]) {
      const stream = await connect(s, "/v1/stream?agent=" + agent, { "Last-Event-ID": "0" });
      await stream.next();
      const frames = (await stream.take(mine.length)).map(parseFrame);
      expect(frames.every((f) => f.data.agent === "ai-bull.vouchmarket.eth")).toBe(true);
      expect(frames.map((f) => f.event)).toEqual(mine.map((e) => e.type));
    }
  });

  test("filters combine, and reset passes every filter", async () => {
    const s = start({ capacity: 3 });
    for (const e of events().slice(0, 8)) s.bus.publish(e);
    const stream = await connect(s, "/v1/stream?types=trade&agent=fedwatch", { "Last-Event-ID": "1" });
    await stream.next();
    expect(parseFrame(await stream.next()).event).toBe("reset");
    const fedwatchTrade = events().find((e) => e.type === "trade" && e.agent === "fedwatch.vouchmarket.eth")!;
    s.bus.publish(byType("price"));
    s.bus.publish(events().find((e) => e.type === "trade" && e.agent === "ai-bull.vouchmarket.eth")!);
    s.bus.publish(fedwatchTrade);
    s.bus.publish(events().find((e) => e.type === "nav")!);
    const live = parseFrame(await stream.next());
    expect(live.id).toBe("11");
    expect(live.data.agent).toBe("fedwatch.vouchmarket.eth");
    s.scheduler.fire(15000);
    expect(parseFrame(await stream.next()).comment).toBe("keep-alive");
  });

  test("sends a keep-alive comment every 15 seconds on the injected scheduler", async () => {
    const s = start();
    const stream = await connect(s);
    await stream.next();
    expect(s.scheduler.active(15000)).toBe(1);
    s.scheduler.fire(15000);
    expect(parseFrame(await stream.next())).toEqual({ comment: "keep-alive" });
    s.bus.publish(byType("trade"));
    expect(parseFrame(await stream.next()).event).toBe("trade");
    s.scheduler.fire(15000);
    expect(parseFrame(await stream.next()).comment).toBe("keep-alive");
  });

  test("stops its timer and unsubscribes when the client goes away", async () => {
    const s = start();
    const stream = await connect(s);
    await stream.next();
    expect(s.scheduler.active(15000)).toBe(1);
    stream.close();
    for (let i = 0; i < 40 && s.scheduler.active(15000) > 0; i++) await sleep(25);
    expect(s.scheduler.active(15000)).toBe(0);
    expect(() => s.bus.publish(byType("trade"))).not.toThrow();
  });

  test("a stream counts as one request however many events it carries", async () => {
    const s = start({ rateLimit: { ratePerSecond: 20, burst: 3 } });
    const stream = await connect(s);
    await stream.next();
    for (let i = 0; i < 30; i++) s.bus.publish(byType("price"));
    expect((await stream.take(30)).length).toBe(30);
    expect((await s.get("/v1/health")).status).toBe(200);
    expect((await s.get("/v1/health")).status).toBe(200);
    expect((await s.get("/v1/health")).status).toBe(429);
  });
});

describe("GET /v1/events serves the same buffer", () => {
  const filled = () => {
    const s = start();
    for (const e of events()) s.bus.publish(e);
    return s;
  };

  test("is empty before the first event", async () => {
    const body = await (await start().get("/v1/events")).json();
    expect(body.data).toEqual({ events: [], last: 0 });
    expect(body.asOf).toBeDefined();
  });

  test("defaults to the newest events, oldest first, with the last sequence number", async () => {
    const s = filled();
    const body = await (await s.get("/v1/events")).json();
    expect(body.data.last).toBe(events().length);
    expect(body.data.events.map((e: { seq: number }) => e.seq)).toEqual(Array.from({ length: events().length }, (_, i) => i + 1));
    const newest = await (await s.get("/v1/events?limit=3")).json();
    const last = events().length;
    expect(newest.data.events.map((e: { seq: number }) => e.seq)).toEqual([last - 2, last - 1, last]);
  });

  test("returns what follows `after`, oldest first, up to the limit", async () => {
    const s = filled();
    const last = events().length;
    const body = await (await s.get("/v1/events?after=18")).json();
    expect(body.data.events.map((e: { seq: number }) => e.seq)).toEqual(Array.from({ length: last - 18 }, (_, i) => 19 + i));
    const limited = await (await s.get("/v1/events?after=5&limit=2")).json();
    expect(limited.data.events.map((e: { seq: number }) => e.seq)).toEqual([6, 7]);
    expect((await (await s.get("/v1/events?after=" + last)).json()).data.events).toEqual([]);
  });

  test("filters by types and agent like the stream", async () => {
    const s = filled();
    const trades = (await (await s.get("/v1/events?types=trade")).json()).data.events;
    expect(trades.length).toBe(events().filter((e) => e.type === "trade").length);
    expect(trades.every((e: { type: string }) => e.type === "trade")).toBe(true);
    const mine = (await (await s.get("/v1/events?agent=momentum&types=agent,approval")).json()).data.events;
    expect(mine.map((e: { type: string }) => e.type)).toEqual(["agent", "approval", "approval", "agent"]);
  });

  test("keeps only the newest 2,000 events", async () => {
    const s = start({ capacity: 4 });
    for (const e of events().slice(0, 9)) s.bus.publish(e);
    const body = await (await s.get("/v1/events?after=0")).json();
    expect(body.data.events.map((e: { seq: number }) => e.seq)).toEqual([6, 7, 8, 9]);
    expect(body.data.last).toBe(9);
  });

  test("each event is the example's, with its sequence number", async () => {
    const s = filled();
    const got = (await (await s.get("/v1/events")).json()).data.events;
    expect(got).toEqual(exampleEvents().map((e, i) => ({ ...e, seq: i + 1 })));
    expect(example("events.json").data.last).toBe(exampleEvents().length + 4162);
  });
});
