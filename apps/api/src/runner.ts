import type { Clock, Scheduler } from "./clock.ts";
import type { MemoryMarketStore } from "./store.ts";

export interface RunnerOptions {
  /** One index pass; it throws when the chain cannot be read. */
  tick: () => Promise<void>;
  store: MemoryMarketStore;
  clock: Clock;
  scheduler: Scheduler;
  intervalMs: number;
  /** Longest wait between retries after repeated failures. */
  maxBackoffMs?: number;
  log: (message: string) => void;
  /** Texts a log line must never carry, such as the RPC URL. */
  redact?: readonly string[];
}

/**
 * Runs index passes on a schedule and never stops: a failed pass marks the served data stale, and the
 * runner waits twice as long after each further failure (up to `maxBackoffMs`) before it tries again.
 */
export class IndexerRunner {
  private failures = 0;
  private retryAt = 0;
  private running = false;
  private handle: { stop(): void } | null = null;

  constructor(private readonly o: RunnerOptions) {}

  start(): void {
    if (this.handle) return;
    this.handle = this.o.scheduler.every(this.o.intervalMs, () => void this.pass());
    void this.pass();
  }

  stop(): void {
    this.handle?.stop();
    this.handle = null;
  }

  get consecutiveFailures(): number {
    return this.failures;
  }

  /** Runs one pass unless one is running or the backoff has not passed. */
  async pass(): Promise<void> {
    if (this.running || this.o.clock.now() < this.retryAt) return;
    this.running = true;
    try {
      await this.o.tick();
      if (this.failures > 0) this.o.log(`Indexer recovered after ${this.failures} failed pass${this.failures === 1 ? "" : "es"}.`);
      this.failures = 0;
      this.retryAt = 0;
    } catch (error) {
      this.failures++;
      const wait = Math.min(this.o.maxBackoffMs ?? 300_000, this.o.intervalMs * 2 ** this.failures);
      this.retryAt = this.o.clock.now() + wait;
      this.o.store.markStale();
      this.o.log(`Indexer pass failed (${this.failures} in a row), retrying in ${Math.round(wait / 1000)} s: ${describe(error, this.o.redact ?? [])}`);
    } finally {
      this.running = false;
    }
  }
}

function describe(error: unknown, redact: readonly string[]): string {
  const e = error as { shortMessage?: string; name?: string; message?: string };
  let text = e?.shortMessage ?? e?.message ?? e?.name ?? "unknown error";
  for (const secret of redact) if (secret) text = text.split(secret).join("[hidden]");
  return text.split("\n")[0]!.slice(0, 300);
}
