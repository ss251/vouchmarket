import type { Transport } from "viem";
import { endpoint, spillover } from "./rpc.ts";

/** The Alchemy Sepolia endpoint for a key; the key is never logged. */
export const alchemySepolia = (key: string) => `https://eth-sepolia.g.alchemy.com/v2/${key}`;

/** Public Sepolia nodes, tried before Alchemy, in order: Tenderly's gateway and the Ethereum Foundation's ethpandaops node. Both serve historical logs over 1,000-block spans, unlike pruned public nodes. */
export const PUBLIC_SEPOLIA = ["https://sepolia.gateway.tenderly.co", "https://rpc.sepolia.ethpandaops.io"];

/** Requests a second the indexer may send Alchemy (`PONDER_ALCHEMY_RPS`): its key is shared with the API's fallback and the wallet's gas sponsorship. */
export const ALCHEMY_RPS = 10;

/** Requests a second sent to each public node. */
export const PUBLIC_RPS = 10;

/** Milliseconds between Ponder's checks for a new block (`PONDER_POLLING_INTERVAL_MS`): half a Sepolia block, not Ponder's 1 s, which would poll Alchemy 86,400 times a day. */
export const POLLING_INTERVAL_MS = 6_000;

const whole = (name: string, raw: string, min: number, max: number) => {
  const n = Number(raw);
  if (!/^\d+$/.test(raw) || n < min || n > max) throw new Error(`${name} must be a whole number from ${min} to ${max}, got "${raw}".`);
  return n;
};

export interface RpcEndpoint {
  url: string;
  requestsPerSecond: number;
}

/**
 * The indexer's RPC endpoints, in the order they are tried: each URL in `PONDER_RPC_URLS` (comma separated),
 * or the public Sepolia nodes when that is unset, at `PUBLIC_RPS` each; then Alchemy's Sepolia endpoint when
 * `ALCHEMY_API_KEY` is set, capped at `PONDER_ALCHEMY_RPS`. `PONDER_ALCHEMY_FIRST=1` tries Alchemy first.
 *
 * Alchemy goes last for the same reason it does in the API's `RPC_URL`: the key is on the free tier (30M
 * compute units a month), shared with the signers, and Ponder following the chain from Alchemy alone
 * would spend most of that month (see the README's RPC budget).
 */
export function indexerRpcEndpoints(env: Record<string, string | undefined>): RpcEndpoint[] {
  const key = env["ALCHEMY_API_KEY"]?.trim();
  const alchemyRps = whole("PONDER_ALCHEMY_RPS", env["PONDER_ALCHEMY_RPS"]?.trim() || String(ALCHEMY_RPS), 1, 1000);
  const first = env["PONDER_ALCHEMY_FIRST"]?.trim() || "0";
  if (first !== "0" && first !== "1") throw new Error(`PONDER_ALCHEMY_FIRST must be 0 or 1, got "${first}".`);
  const listed = (env["PONDER_RPC_URLS"] ?? "").split(",").map((u) => u.trim()).filter(Boolean);
  const alchemy = key ? [{ url: alchemySepolia(key), requestsPerSecond: alchemyRps }] : [];
  const others = (listed.length ? listed : PUBLIC_SEPOLIA).map((url) => ({ url, requestsPerSecond: PUBLIC_RPS }));
  return first === "1" ? [...alchemy, ...others] : [...others, ...alchemy];
}

/**
 * Each request goes to the first endpoint with a free slot under its cap, so a backfill's overflow and
 * whatever an endpoint throttles or fails move down the list. See `spillover`: failures back off 1, 2, 4 and
 * 8 seconds.
 */
export function indexerRpc(env: Record<string, string | undefined>): Transport {
  return spillover(indexerRpcEndpoints(env).map((e) => endpoint(e.url, e.requestsPerSecond)), { retries: 4, delayMs: 1_000 });
}

export function indexerPollingInterval(env: Record<string, string | undefined>): number {
  return whole("PONDER_POLLING_INTERVAL_MS", env["PONDER_POLLING_INTERVAL_MS"]?.trim() || String(POLLING_INTERVAL_MS), 500, 60_000);
}

/** `INDEXER_START_BLOCK` when set, else the deployments' first block: the same rule as the API's indexer. */
export function indexerStartBlock(env: Record<string, string | undefined>, firstBlock: bigint | null): number {
  const raw = env["INDEXER_START_BLOCK"]?.trim();
  if (raw) {
    if (!/^\d+$/.test(raw)) throw new Error(`INDEXER_START_BLOCK must be a whole number, got "${raw}".`);
    return Number(raw);
  }
  if (firstBlock === null) throw new Error("The deployments file records no first block; set INDEXER_START_BLOCK.");
  return Number(firstBlock);
}
