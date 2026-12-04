import type { FetchLike, Signal } from "./fedcut.ts";

export type RelayOptions = {
  fetch?: FetchLike;
  now?: Date;
  /** A relayed read older than this is refused, so a stalled server never feeds an agent old odds. Defaults to 5 minutes. */
  maxAgeMs?: number;
};

export const RELAY_MAX_AGE_MS = 300_000;

/**
 * Reads the Fed-cut signal from the VouchMarket API's GET /v1/signals instead of from Polymarket,
 * for a host that cannot reach Polymarket itself. The API reads Polymarket on its own timer; this
 * refuses a missing or stale signal rather than returning it.
 */
export async function readFedCutFrom(apiBase: string, options: RelayOptions = {}): Promise<Signal> {
  const fetchFn = options.fetch ?? ((url: string) => fetch(url, { signal: AbortSignal.timeout(10_000) }));
  const url = `${apiBase.replace(/\/+$/, "")}/v1/signals`;
  const res = await fetchFn(url);
  if (!res.ok) throw new Error(`${url} answered ${res.status}`);
  const body = (await res.json()) as { data?: Signal[] };
  const signal = body.data?.find((s) => s.id === "polymarket-fed-cut");
  if (!signal) throw new Error(`${url} has no polymarket-fed-cut signal`);
  if (typeof signal.probability !== "number" || signal.probability < 0 || signal.probability > 1) throw new Error(`${url} gave an invalid probability`);
  const age = (options.now ?? new Date()).getTime() - Date.parse(signal.time);
  if (!(age <= (options.maxAgeMs ?? RELAY_MAX_AGE_MS))) throw new Error(`${url} signal is stale (read ${signal.time})`);
  return signal;
}
