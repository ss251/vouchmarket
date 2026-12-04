import type { Clock } from "./clock.ts";

/** A token bucket per key: `ratePerSecond` tokens a second up to `burst`, one token a request. */
export class RateLimiter {
  private readonly buckets = new Map<string, { tokens: number; at: number }>();

  constructor(
    private readonly clock: Clock,
    readonly ratePerSecond = 20,
    readonly burst = 60,
  ) {}

  /** Takes a token for `key`; when none is left, says how many whole seconds to wait. */
  take(key: string): { ok: true } | { ok: false; retryAfterSeconds: number } {
    const now = this.clock.now();
    const bucket = this.buckets.get(key) ?? { tokens: this.burst, at: now };
    bucket.tokens = Math.min(this.burst, bucket.tokens + ((now - bucket.at) / 1000) * this.ratePerSecond);
    bucket.at = now;
    this.buckets.set(key, bucket);
    if (bucket.tokens >= 1) {
      bucket.tokens -= 1;
      return { ok: true };
    }
    return { ok: false, retryAfterSeconds: Math.max(1, Math.ceil((1 - bucket.tokens) / this.ratePerSecond)) };
  }

  /** Forgets keys whose bucket has refilled, so the map does not grow with every address seen. */
  sweep(): void {
    const now = this.clock.now();
    for (const [key, bucket] of this.buckets) if (bucket.tokens + ((now - bucket.at) / 1000) * this.ratePerSecond >= this.burst) this.buckets.delete(key);
  }

  size(): number {
    return this.buckets.size;
  }
}
