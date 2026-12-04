/** Source of the current time in milliseconds since the epoch; tests inject their own. */
export interface Clock {
  now(): number;
}

/** Runs a function on a fixed interval; tests inject a scheduler they fire by hand. */
export interface Scheduler {
  every(intervalMs: number, run: () => void): { stop(): void };
}

export const systemClock: Clock = { now: () => Date.now() };

export const intervalScheduler: Scheduler = {
  every(intervalMs, run) {
    const id = setInterval(run, intervalMs);
    return { stop: () => clearInterval(id) };
  },
};

/** ISO 8601 UTC time without milliseconds, as the API writes every time. */
export const isoTime = (ms: number): string => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
