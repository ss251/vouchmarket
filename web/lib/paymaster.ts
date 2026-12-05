import { getAddress, isAddress, isHex, type Hex } from "viem";
import deployments from "../../deployments/sepolia.json";
import { API_BASE } from "./config";
import { decodeAccountCalls, type Call } from "./paymaster-decode";

export const SEPOLIA_CHAIN_ID = 11155111;
const SEPOLIA_HEX = "0xaa36a7";

/** EntryPoints Alchemy's Sepolia bundler lists in eth_supportedEntryPoints, in the order wallets should prefer them. */
export const ENTRY_POINTS = [
  "0x0000000071727De22E5E9d8BAf0edAc6f37da032",
  "0x4337084D9E255Ff0702461CF8895CE9E3b5Ff108",
  "0x5FF137D4b0FDCD49DcA30c7CF57E578a026d2789",
] as const;

export const PERMIT2 = "0x000000000022D473030F116dDEE9F6B43aC78BA3";

/** ERC-7677's two methods, plus the bundler estimate Reown's Safe7579 embedded accounts send to the paymaster URL between them. */
export const METHODS = ["pm_getPaymasterStubData", "pm_getPaymasterData", "eth_estimateUserOperationGas"] as const;
type Method = (typeof METHODS)[number];

export const ERRORS = {
  parse: { code: -32700, message: "Parse error." },
  invalidRequest: { code: -32600, message: "Invalid request." },
  tooLarge: { code: -32600, message: "Request body is larger than 64 KB." },
  batchTooLarge: { code: -32600, message: "Batch is too large." },
  methodNotFound: { code: -32601, message: "Method not found." },
  invalidParams: { code: -32602, message: "Invalid params: expected [userOp, entryPoint, chainId, context]." },
  invalidUserOp: { code: -32602, message: "Invalid params: the userOp needs a sender address and hex callData." },
  wrongEntryPoint: { code: -32602, message: "Unsupported entry point: VouchMarket sponsors EntryPoint v0.7, v0.8 and v0.6." },
  wrongChain: { code: -32602, message: "VouchMarket sponsors gas only on Ethereum Sepolia (chain 0xaa36a7)." },
  refused: { code: -32001, message: "VouchMarket sponsors only calls to its own contracts on Sepolia." },
  rateLimited: { code: -32005, message: "Too many sponsorship requests; try again in a minute." },
  notConfigured: { code: -32603, message: "Gas sponsorship is not configured." },
  upstream: { code: -32603, message: "The gas sponsor did not answer; try again." },
  upstreamBusy: { code: -32005, message: "The gas sponsor is rate limiting VouchMarket; try again in a few seconds." },
} as const;

export interface RpcError {
  code: number;
  message: string;
  data?: unknown;
}
type Id = string | number | null;
interface RpcResponse {
  jsonrpc: "2.0";
  id: Id;
  result?: unknown;
  error?: RpcError;
}

export interface PaymasterOptions {
  /** Read on every request so a redeploy's env takes effect without code changes. */
  env?: () => { apiKey?: string; policyId?: string };
  apiBase?: string;
  fetch?: typeof fetch;
  now?: () => number;
  log?: (line: string) => void;
  perMinute?: number;
  maxBodyBytes?: number;
  maxBatch?: number;
  allowlistTtlMs?: number;
  upstreamTimeoutMs?: number;
}

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "Content-Type",
  "access-control-max-age": "86400",
} as const;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store", ...CORS } });
}

const lower = (s: string) => s.toLowerCase();
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Every address under a key named "auction" anywhere in the deployments file, retired markets included. */
function auctionsIn(node: unknown, out: Set<string>): Set<string> {
  if (Array.isArray(node)) for (const v of node) auctionsIn(v, out);
  else if (isObject(node)) {
    for (const [k, v] of Object.entries(node)) {
      if (k === "auction" && typeof v === "string" && isAddress(v)) out.add(lower(v));
      else auctionsIn(v, out);
    }
  }
  return out;
}

/**
 * Contracts VouchMarket sponsors from the deployments file: Permit2, tUSDC, the VouchMarket contract the API's
 * redeem calls (deployments.market.VouchMarket) and every auction the file lists.
 */
export const STATIC_ALLOWLIST: ReadonlySet<string> = new Set([
  lower(PERMIT2),
  lower(deployments.market.tUSDC),
  lower(deployments.market.VouchMarket),
  ...auctionsIn(deployments, new Set()),
]);

const IPO_STATUSES = "scheduled,auction,ended,listed,failed";
const MAX_IPO_PAGES = 10;

/** Removes the API key, the policy id and every URL from text bound for a response or a log. */
export function scrub(text: string, secrets: readonly (string | undefined)[]): string {
  let out = text;
  for (const s of secrets) {
    if (!s) continue;
    for (const form of new Set([s, encodeURIComponent(s)])) out = out.split(form).join("[redacted]");
  }
  out = out.replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]*/gi, "[url]");
  out = out.replace(/\b[\w.-]+\.alchemy(?:api)?\.(?:com|io)\b[^\s"'<>]*/gi, "[url]");
  return out.length > 500 ? `${out.slice(0, 500)}…` : out;
}

class FixedWindow {
  private hits = new Map<string, { n: number; reset: number }>();
  constructor(private limit: number, private windowMs = 60_000) {}
  hit(key: string, now: number): boolean {
    if (this.hits.size > 10_000) for (const [k, v] of this.hits) if (v.reset <= now) this.hits.delete(k);
    const entry = this.hits.get(key);
    if (!entry || entry.reset <= now) {
      this.hits.set(key, { n: 1, reset: now + this.windowMs });
      return true;
    }
    entry.n += 1;
    return entry.n <= this.limit;
  }
}

async function readCapped(request: Request, max: number): Promise<string | null> {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > max) return null;
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    bytes.set(c, at);
    at += c.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

function clientIp(request: Request): string {
  return request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || request.headers.get("x-real-ip")?.trim() || "unknown";
}

function isChainHex(v: unknown): boolean {
  return typeof v === "string" && /^0x[0-9a-f]+$/i.test(v) && BigInt(v) === BigInt(SEPOLIA_CHAIN_ID);
}

/** Why a set of calls is refused, or null when every call targets an allowed contract and moves no ETH. */
export function refusalReason(calls: readonly Call[], allowed: ReadonlySet<string>): string | null {
  if (calls.length === 0) return "The userOp makes no calls.";
  for (const c of calls) {
    if (c.value > 0n) return `A call to ${c.to} moves ETH.`;
    if (!allowed.has(lower(c.to))) return `${c.to} is not a VouchMarket contract.`;
  }
  return null;
}

/**
 * The ERC-7677 paymaster proxy: checks each userOp against VouchMarket's contracts and forwards it to
 * Alchemy's Gas Manager with the server's policy, so the API key never leaves the server.
 */
export function createPaymaster(options: PaymasterOptions = {}) {
  const env = options.env ?? (() => ({ apiKey: process.env.ALCHEMY_API_KEY, policyId: process.env.ALCHEMY_GAS_POLICY_ID }));
  const apiBase = options.apiBase ?? API_BASE;
  const doFetch = options.fetch ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init));
  const now = options.now ?? Date.now;
  const log = options.log ?? ((line: string) => console.warn(line));
  const maxBody = options.maxBodyBytes ?? 64 * 1024;
  const maxBatch = options.maxBatch ?? 10;
  const ttl = options.allowlistTtlMs ?? 60_000;
  const upstreamTimeout = options.upstreamTimeoutMs ?? 15_000;
  const byIp = new FixedWindow(options.perMinute ?? 30);
  const bySender = new FixedWindow(options.perMinute ?? 30);

  let live: { at: number; addresses: Set<string> } | null = null;
  let refreshing: Promise<void> | null = null;

  const config = () => {
    const e = env();
    const apiKey = e.apiKey?.trim() || undefined;
    const policyId = e.policyId?.trim() || undefined;
    return apiKey && policyId ? { apiKey, policyId } : null;
  };

  async function fetchIpoAddresses(): Promise<Set<string>> {
    const found = new Set<string>();
    let cursor: string | null = null;
    for (let page = 0; page < MAX_IPO_PAGES; page++) {
      const url = new URL(`/v1/ipos?status=${IPO_STATUSES}&limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`, apiBase);
      const res = await doFetch(url, { cache: "no-store", signal: AbortSignal.timeout(5_000) });
      if (!res.ok) throw new Error(`IPO list answered HTTP ${res.status}`);
      const body: unknown = await res.json();
      const data = isObject(body) && Array.isArray(body.data) ? body.data : null;
      if (!data) throw new Error("IPO list has no data array");
      for (const ipo of data) {
        if (!isObject(ipo)) continue;
        for (const field of ["auction", "token", "currency"] as const) {
          const v = ipo[field];
          if (typeof v === "string" && isAddress(v)) found.add(lower(v));
        }
      }
      cursor = isObject(body) && typeof body.nextCursor === "string" && body.nextCursor ? body.nextCursor : null;
      if (!cursor) break;
    }
    return found;
  }

  async function refresh(): Promise<void> {
    try {
      live = { at: now(), addresses: await fetchIpoAddresses() };
    } catch (err) {
      log(`[paymaster] IPO list unavailable; using ${live ? "the last list" : "deployments only"}: ${scrub(err instanceof Error ? err.message : String(err), [])}`);
      live = { at: now() - ttl + 10_000, addresses: live?.addresses ?? new Set() };
    }
  }

  /** Static contracts plus every auction, share token and currency in the API's IPO list, cached for about a minute. */
  async function allowlist(): Promise<Set<string>> {
    if (apiBase && (!live || now() - live.at >= ttl)) {
      refreshing ??= refresh().finally(() => {
        refreshing = null;
      });
      await refreshing;
    }
    return new Set([...STATIC_ALLOWLIST, ...(live?.addresses ?? [])]);
  }

  async function forward(method: Method, params: unknown[], cfg: { apiKey: string; policyId: string }): Promise<{ result: unknown } | { error: RpcError }> {
    const secrets = [cfg.apiKey, cfg.policyId];
    let body: unknown;
    let status = 0;
    try {
      const res = await doFetch(`https://eth-sepolia.g.alchemy.com/v2/${cfg.apiKey}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        cache: "no-store",
        signal: AbortSignal.timeout(upstreamTimeout),
      });
      status = res.status;
      body = await res.json();
    } catch (err) {
      if (status === 429) {
        log(`[paymaster] ${method} upstream answered HTTP 429`);
        return { error: ERRORS.upstreamBusy };
      }
      log(`[paymaster] ${method} upstream failed${status ? ` (HTTP ${status})` : ""}: ${scrub(err instanceof Error ? `${err.name}: ${err.message}` : String(err), secrets)}`);
      return { error: ERRORS.upstream };
    }
    if (isObject(body) && isObject(body.error)) {
      const code = Number.isInteger(body.error.code) ? (body.error.code as number) : ERRORS.upstream.code;
      const message = scrub(typeof body.error.message === "string" ? body.error.message : ERRORS.upstream.message, secrets);
      log(`[paymaster] ${method} refused upstream: ${code} ${message}`);
      return { error: { code, message } };
    }
    if (isObject(body) && "result" in body) return { result: body.result };
    log(`[paymaster] ${method} upstream answered without a result`);
    return { error: ERRORS.upstream };
  }

  async function handle(entry: unknown, ip: string, cfg: { apiKey: string; policyId: string }): Promise<RpcResponse> {
    const rawId = isObject(entry) ? entry.id : undefined;
    const id: Id = typeof rawId === "string" || typeof rawId === "number" ? rawId : null;
    const fail = (error: RpcError): RpcResponse => ({ jsonrpc: "2.0", id, error });
    if (!isObject(entry) || entry.jsonrpc !== "2.0" || typeof entry.method !== "string" || (rawId !== undefined && rawId !== null && id === null)) return fail(ERRORS.invalidRequest);
    const t = now();
    if (!byIp.hit(ip, t)) return fail(ERRORS.rateLimited);
    const method = entry.method as Method;
    if (!METHODS.includes(method)) return fail(ERRORS.methodNotFound);
    const params = entry.params;
    if (!Array.isArray(params) || params.length < 2) return fail(ERRORS.invalidParams);
    const [userOp, entryPoint, chainId] = params;
    if (!isObject(userOp) || typeof userOp.sender !== "string" || !isAddress(userOp.sender) || typeof userOp.callData !== "string" || !isHex(userOp.callData)) return fail(ERRORS.invalidUserOp);
    if (typeof entryPoint !== "string" || !ENTRY_POINTS.some((ep) => lower(ep) === lower(entryPoint))) return fail(ERRORS.wrongEntryPoint);
    if (method !== "eth_estimateUserOperationGas" && !isChainHex(chainId)) return fail(ERRORS.wrongChain);
    if (!bySender.hit(lower(userOp.sender), t)) return fail(ERRORS.rateLimited);

    const decoded = decodeAccountCalls(userOp.callData as Hex);
    if (!decoded.ok) return fail({ ...ERRORS.refused, data: { reason: decoded.reason } });
    const reason = refusalReason(decoded.calls, await allowlist());
    if (reason) return fail({ ...ERRORS.refused, data: { reason } });

    const upstreamParams =
      method === "eth_estimateUserOperationGas"
        ? [userOp, getAddress(entryPoint), ...(isObject(params[2]) ? [params[2]] : [])]
        : [userOp, getAddress(entryPoint), SEPOLIA_HEX, { policyId: cfg.policyId }];
    const out = await forward(method, upstreamParams, cfg);
    return "result" in out ? { jsonrpc: "2.0", id, result: out.result } : fail(out.error);
  }

  return {
    allowlist,

    get(): Response {
      return json(config() ? { enabled: true, chainId: SEPOLIA_CHAIN_ID, entryPoints: [...ENTRY_POINTS] } : { enabled: false });
    },

    options(): Response {
      return new Response(null, { status: 204, headers: CORS });
    },

    async post(request: Request): Promise<Response> {
      const text = await readCapped(request, maxBody);
      if (text === null) return json({ jsonrpc: "2.0", id: null, error: ERRORS.tooLarge }, 413);
      let body: unknown;
      let parsed = true;
      try {
        body = JSON.parse(text);
      } catch {
        parsed = false;
      }
      const cfg = config();
      const idOf = (e: unknown): Id => (isObject(e) && (typeof e.id === "string" || typeof e.id === "number") ? e.id : null);
      if (!cfg) {
        const error = ERRORS.notConfigured;
        const reply = Array.isArray(body) && body.length > 0 ? body.map((e) => ({ jsonrpc: "2.0", id: idOf(e), error })) : { jsonrpc: "2.0", id: idOf(body), error };
        return json(reply, 503);
      }
      if (!parsed) return json({ jsonrpc: "2.0", id: null, error: ERRORS.parse }, 400);
      const ip = clientIp(request);
      if (Array.isArray(body)) {
        if (body.length === 0) return json({ jsonrpc: "2.0", id: null, error: ERRORS.invalidRequest }, 400);
        if (body.length > maxBatch) return json({ jsonrpc: "2.0", id: null, error: ERRORS.batchTooLarge }, 400);
        const replies: RpcResponse[] = [];
        for (const entry of body) replies.push(await handle(entry, ip, cfg));
        return json(replies);
      }
      const reply = await handle(body, ip, cfg);
      return json(reply, reply.error?.code === ERRORS.rateLimited.code ? 429 : 200);
    },
  };
}

export type Paymaster = ReturnType<typeof createPaymaster>;

/** The process-wide proxy the route serves, so its rate limits and IPO cache are shared across requests. */
export const paymaster = createPaymaster();
