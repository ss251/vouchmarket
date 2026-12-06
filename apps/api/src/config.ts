/** The browser origin of the dashboard. */
export const DASHBOARD_ORIGIN = "https://vouchmarket.xyz";

/** The dashboard's Vercel production host, where it was served before vouchmarket.xyz; it still answers until it redirects there. */
export const VERCEL_ORIGIN = "https://vouchmarket.vercel.app";

/** Origins of the dashboard's Vercel preview deployments: `*` is one DNS label. */
export const PREVIEW_ORIGINS = "https://vouchmarket-*-ss251s-projects.vercel.app";

/** Allows any `http://localhost` or `http://127.0.0.1` origin, whatever its port, for development. */
export const LOCALHOST_ORIGINS = "localhost";

/** Settings read from the environment. */
export interface Config {
  port: number;
  /** Address the server binds to (`API_HOST`); loopback unless the operator says otherwise. */
  host: string;
  /** Browser origins allowed to call the POST routes (`API_ALLOWED_ORIGINS`, comma separated; an entry may carry one `*` for a single DNS label). Defaults to the dashboard on vouchmarket.xyz and on its Vercel host, its Vercel previews and localhost. */
  allowedOrigins: string[];
  /** Read the client address from `X-Forwarded-For` (`API_TRUST_PROXY=1`). */
  trustProxy: boolean;
  /** Header that carries the client address when the request arrives from loopback, such as `cf-connecting-ip` (`API_CLIENT_IP_HEADER`). */
  clientIpHeader: string | undefined;
  /** Secret the dashboard sends as `x-vouch-web-key` with its server-side reads, which then skip the rate limiter (`API_WEB_KEY`, at least 32 characters); never printed. */
  webKey: string | undefined;
  /** Sepolia RPC URLs (`RPC_URL`, comma separated), tried in order when one fails or rate-limits; never printed. */
  rpcUrls: string[];
  /** Path of the deployments file (`DEPLOYMENTS_FILE`); the repository's own when unset. */
  deploymentsFile: string | undefined;
  /** First block to scan (`INDEXER_START_BLOCK`); the lowest block of the deployments file when unset. */
  startBlock: bigint | undefined;
  /** Milliseconds between index passes (`INDEXER_INTERVAL_MS`). */
  indexIntervalMs: number;
  /** This API's public origin (`PUBLIC_API_URL`, else Railway's `RAILWAY_PUBLIC_DOMAIN` over https): an agent's MCP endpoint there is this server's own. */
  publicOrigin: string | undefined;
  /** Where the indexer reads chain history (`INDEXER_SOURCE`): `rpc` scans with eth_getLogs and block reads, `ponder` reads the Ponder indexer's tables. */
  indexerSource: "rpc" | "ponder";
  /** The Ponder indexer's Postgres (`PONDER_DATABASE_URL`), the views schema it publishes (`PONDER_SCHEMA`) and how many blocks it may trail the chain (`PONDER_MAX_LAG_BLOCKS`); null unless the source is `ponder`. */
  ponder: { databaseUrl: string; schema: string; maxLagBlocks: number } | null;
}

const whole = (name: string, raw: string, max: number): number => {
  const n = Number(raw);
  if (!/^\d+$/.test(raw) || n > max) throw new Error(`${name} must be a whole number from 0 to ${max}, got "${raw}".`);
  return n;
};

const checkOrigin = (origin: string): string => {
  if (origin.split("*").length > 2) throw new Error(`API_ALLOWED_ORIGINS: an entry may carry one *, got "${origin}".`);
  return origin;
};

const webKey = (value: string | undefined): string | undefined => {
  const key = value?.trim();
  if (!key) return undefined;
  if (key.length < 32) throw new Error("API_WEB_KEY must be at least 32 characters.");
  return key;
};

export function loadConfig(env: Record<string, string | undefined>): Config {
  const origins = env["API_ALLOWED_ORIGINS"];
  const start = env["INDEXER_START_BLOCK"];
  const source = env["INDEXER_SOURCE"]?.trim() || "rpc";
  if (source !== "rpc" && source !== "ponder") throw new Error(`INDEXER_SOURCE must be "rpc" or "ponder", got "${source}".`);
  const databaseUrl = env["PONDER_DATABASE_URL"]?.trim();
  if (source === "ponder" && !databaseUrl) throw new Error("INDEXER_SOURCE=ponder needs PONDER_DATABASE_URL.");
  return {
    port: whole("PORT", env["PORT"] ?? "8790", 65535),
    host: env["API_HOST"]?.trim() || "127.0.0.1",
    allowedOrigins: origins === undefined ? [DASHBOARD_ORIGIN, VERCEL_ORIGIN, PREVIEW_ORIGINS, LOCALHOST_ORIGINS] : origins.split(",").map((o) => o.trim()).filter(Boolean).map(checkOrigin),
    trustProxy: env["API_TRUST_PROXY"] === "1",
    clientIpHeader: env["API_CLIENT_IP_HEADER"]?.trim().toLowerCase() || undefined,
    webKey: webKey(env["API_WEB_KEY"]),
    rpcUrls: (env["RPC_URL"] ?? "").split(",").map((u) => u.trim()).filter(Boolean),
    deploymentsFile: env["DEPLOYMENTS_FILE"]?.trim() || undefined,
    startBlock: start === undefined || start === "" ? undefined : BigInt(whole("INDEXER_START_BLOCK", start, Number.MAX_SAFE_INTEGER)),
    indexIntervalMs: whole("INDEXER_INTERVAL_MS", env["INDEXER_INTERVAL_MS"] ?? "12000", 3_600_000),
    publicOrigin: env["PUBLIC_API_URL"]?.trim() || (env["RAILWAY_PUBLIC_DOMAIN"]?.trim() ? `https://${env["RAILWAY_PUBLIC_DOMAIN"].trim()}` : undefined),
    indexerSource: source,
    ponder: source === "ponder" ? { databaseUrl: databaseUrl!, schema: env["PONDER_SCHEMA"]?.trim() || "vouch", maxLagBlocks: whole("PONDER_MAX_LAG_BLOCKS", env["PONDER_MAX_LAG_BLOCKS"] ?? "25", 100_000) } : null,
  };
}
