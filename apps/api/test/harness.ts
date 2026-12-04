import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Agent, Approval, Bid, Fleet, Health, Ipo, Market, Portfolio, Price, Signal, StreamEvent, Trade, TreasuryRefusal, AgentHistory, PriceHistory } from "@agentic-markets/api-types";
import type { Clock, Scheduler } from "../src/clock.ts";
import { RingEventBus } from "../src/events.ts";
import type { Preparer } from "../src/preparer.ts";
import { startServer } from "../src/server.ts";
import type { RunningServer, ServerOptions } from "../src/server.ts";
import { MemoryMarketStore } from "../src/store.ts";

const EXAMPLES = join(import.meta.dir, "..", "..", "..", "packages", "api-types", "examples");
export const example = (file: string): any => JSON.parse(readFileSync(join(EXAMPLES, file), "utf8"));

export const NOW = Date.parse("2026-12-04T16:30:00Z");
export const ORIGIN = "https://dashboard.example";

export class ManualClock implements Clock {
  constructor(public ms = NOW) {}
  now() {
    return this.ms;
  }
  advance(ms: number) {
    this.ms += ms;
  }
}

/** A scheduler the test fires by hand. */
export class ManualScheduler implements Scheduler {
  readonly tasks: Array<{ intervalMs: number; run: () => void; stopped: boolean }> = [];
  every(intervalMs: number, run: () => void) {
    const task = { intervalMs, run, stopped: false };
    this.tasks.push(task);
    return { stop: () => void (task.stopped = true) };
  }
  fire(intervalMs: number) {
    for (const t of this.tasks) if (t.intervalMs === intervalMs && !t.stopped) t.run();
  }
  active(intervalMs: number) {
    return this.tasks.filter((t) => t.intervalMs === intervalMs && !t.stopped).length;
  }
}

/** Fills a store from the example payloads of packages/api-types, so the tests hold no data of their own. */
export function seedStore(store = new MemoryMarketStore()): MemoryMarketStore {
  const agents = ["ai-bull", "fedwatch", "momentum", "momentum-v2"].map((l) => example("agent-" + l + ".json").data as Agent);
  for (const a of agents) store.upsertAgent(a);
  const asOf = example("agents.json").asOf;
  store.setAsOf(asOf);
  store.setHealth(example("health.json") as Health);
  store.setMarket(example("market.json").data as Market);
  store.setFleet(example("fleet.json").data as Fleet);
  store.setTrades("ai-bull.vouchmarket.eth", example("agent-ai-bull-trades.json").data as Trade[]);
  store.setRefusals("ai-bull.vouchmarket.eth", example("agent-ai-bull-refusals.json").data as TreasuryRefusal[]);
  store.setHistory("ai-bull.vouchmarket.eth", example("agent-ai-bull-history.json").data as AgentHistory);
  for (const i of example("ipos-all.json").data as Ipo[]) store.upsertIpo(i);
  store.setBids("momentum-v2.vouchmarket.eth", example("ipo-momentum-v2-bids.json").data as Bid[]);
  for (const f of ["approval-apr_7.json", "approval-apr_12.json"]) store.upsertApproval(example(f).data as Approval);
  for (const p of example("prices.json").data as Price[]) store.upsertPrice(p);
  store.setPriceHistory("tNVDA", "1d", example("price-tnvda-history.json").data as PriceHistory);
  store.setSignals(example("signals.json").data as Signal[]);
  for (const f of ["portfolio.json", "portfolio-sponsor.json"]) store.setPortfolio(example(f).data as Portfolio);
  return store;
}

export const exampleEvents = (): StreamEvent[] => example("events.json").data.events as StreamEvent[];

/** Answers each prepare route with the matching example, so the server's own checks are what the tests see. */
export const examplePreparer = (): Preparer => ({
  prepareBid: async () => example("ipo-momentum-v2-bids-prepare.json").data,
  prepareClaim: async () => example("ipo-ai-bull-claim-prepare.json").data,
  quote: async () => example("agent-ai-bull-quote.json").data,
  prepareSwap: async () => example("swaps-prepare.json").data,
  prepareRedeem: async () => example("agent-momentum-redeem-prepare.json").data,
  prepareApproval: async () => example("approval-apr_7-prepare.json").data,
  submitApproval: async () => example("approval-apr_7-submit.json").data,
});

/** A response whose JSON body the tests read untyped. */
export type Res = Omit<Response, "json" | "clone"> & { json(): Promise<any>; clone(): Res };

export interface TestServer {
  base: string;
  store: MemoryMarketStore;
  bus: RingEventBus;
  clock: ManualClock;
  scheduler: ManualScheduler;
  running: RunningServer;
  get(path: string, headers?: Record<string, string>): Promise<Res>;
  post(path: string, body: unknown, headers?: Record<string, string>): Promise<Res>;
  stop(): void;
}

export function startTestServer(options: Partial<ServerOptions> & { seed?: boolean; capacity?: number } = {}): TestServer {
  const store = options.seed === false ? new MemoryMarketStore() : seedStore();
  const bus = new RingEventBus(options.capacity);
  const clock = new ManualClock();
  const scheduler = new ManualScheduler();
  const running = startServer({ store, bus, clock, scheduler, port: 0, hostname: "127.0.0.1", ...options });
  const base = "http://127.0.0.1:" + running.port;
  return {
    base,
    store,
    bus,
    clock,
    scheduler,
    running,
    get: (path, headers) => fetch(base + path, { headers }) as unknown as Promise<Res>,
    post: (path, body, headers) => fetch(base + path, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) }) as unknown as Promise<Res>,
    stop: () => running.stop(),
  };
}

/** Reads a Server-Sent Events response frame by frame. */
export async function openSse(url: string, headers: Record<string, string> = {}) {
  const controller = new AbortController();
  const res = await fetch(url, { headers: { Accept: "text/event-stream", ...headers }, signal: controller.signal });
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const frames: string[] = [];
  async function next(timeoutMs = 2000): Promise<string> {
    while (frames.length === 0) {
      const cut = buffer.indexOf("\n\n");
      if (cut >= 0) {
        frames.push(buffer.slice(0, cut));
        buffer = buffer.slice(cut + 2);
        continue;
      }
      const chunk = await Promise.race([reader.read(), new Promise<never>((_, reject) => setTimeout(() => reject(new Error("no frame within " + timeoutMs + " ms")), timeoutMs))]);
      if (chunk.done) throw new Error("stream ended");
      buffer += decoder.decode(chunk.value, { stream: true });
    }
    return frames.shift()!;
  }
  return {
    res,
    next,
    async take(count: number) {
      const out: string[] = [];
      for (let i = 0; i < count; i++) out.push(await next());
      return out;
    },
    close: () => controller.abort(),
  };
}

/** Parses an event frame into its fields. */
export function parseFrame(frame: string): { id?: string; event?: string; retry?: string; data?: any; comment?: string } {
  const out: { id?: string; event?: string; retry?: string; data?: any; comment?: string } = {};
  for (const line of frame.split("\n")) {
    if (line.startsWith(":")) out.comment = line.slice(1).trim();
    else if (line.startsWith("id: ")) out.id = line.slice(4);
    else if (line.startsWith("event: ")) out.event = line.slice(7);
    else if (line.startsWith("retry: ")) out.retry = line.slice(7);
    else if (line.startsWith("data: ")) out.data = JSON.parse(line.slice(6));
  }
  return out;
}
