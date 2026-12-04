import type { Signal } from "@agentic-markets/api-types";
import type { Signal as FedCut } from "@agentic-markets/signals";
import type { Clock, Scheduler } from "./clock.ts";
import { isoTime } from "./clock.ts";
import type { MemoryMarketStore } from "./store.ts";

/** A read of Polymarket counts as current for this long; after it the source is degraded, and down past SIGNAL_DOWN_MS. */
export const SIGNAL_FRESH_MS = 180_000;
export const SIGNAL_DOWN_MS = 900_000;
export const SIGNAL_INTERVAL_MS = 60_000;

/**
 * Reads Polymarket's Fed-cut odds from this server on a timer and serves them at /v1/signals, so an
 * agent on a host that cannot reach Polymarket takes its signal from here. A failed read keeps the
 * last good signal, with its own time, and reports the source as degraded, then down.
 */
export class SignalPoller {
  private lastOk: number | null = null;
  private running = false;

  constructor(
    private readonly o: {
      read: () => Promise<FedCut>;
      store: Pick<MemoryMarketStore, "setSignals" | "setSourceState">;
      usedBy: string[];
      clock: Clock;
      scheduler: Scheduler;
      log: (message: string) => void;
      intervalMs?: number;
    },
  ) {}

  start(): { stop(): void } {
    void this.pass();
    return this.o.scheduler.every(this.o.intervalMs ?? SIGNAL_INTERVAL_MS, () => void this.pass());
  }

  async pass(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const s = await this.o.read();
      const signal: Signal = { id: s.id, source: s.source, title: s.title, url: s.url, probability: s.probability, change24h: s.change24h, usedBy: this.o.usedBy, time: isoTime(Date.parse(s.time)) };
      this.o.store.setSignals([signal]);
      this.lastOk = this.o.clock.now();
    } catch (error) {
      this.o.log(`Polymarket read failed: ${(error as Error).message.split("\n")[0]}`);
    } finally {
      this.running = false;
    }
    const age = this.lastOk === null ? Infinity : this.o.clock.now() - this.lastOk;
    this.o.store.setSourceState("polymarket", age <= SIGNAL_FRESH_MS ? "ok" : age <= SIGNAL_DOWN_MS ? "degraded" : "down");
  }
}
