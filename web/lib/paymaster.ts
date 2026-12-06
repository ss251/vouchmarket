import { createPublicClient, getAddress, http, isAddress, isHex, keccak256, parseAbi, zeroAddress, type Abi, type Address, type Hex } from "viem";
import { sepolia } from "viem/chains";
import deployments from "../../deployments/sepolia.json";
import { apiHeaders } from "./api";
import { API_BASE } from "./config";
import { decodeAccountCalls, decodeStrict, SAFE7579_ADAPTER, SAFE7579_LAUNCHPAD, SAFE_141_SINGLETONS, type Call } from "./paymaster-decode";

export const SEPOLIA_CHAIN_ID = 11155111;
const SEPOLIA_HEX = "0xaa36a7";

/**
 * EntryPoints Alchemy's Sepolia bundler lists in eth_supportedEntryPoints, in the order wallets should prefer them.
 * v0.8 is left out: an EIP-7702 authorization lets a wallet run arbitrary code under an account's address, and no
 * wallet VouchMarket supports needs it.
 */
export const ENTRY_POINTS = ["0x0000000071727De22E5E9d8BAf0edAc6f37da032", "0x5FF137D4b0FDCD49DcA30c7CF57E578a026d2789"] as const;
const V07 = ENTRY_POINTS[0];
const V06 = ENTRY_POINTS[1];

export const PERMIT2 = "0x000000000022D473030F116dDEE9F6B43aC78BA3";

/** Uniswap's Universal Router on Sepolia, the one apps/api/src/chainPreparer.ts prepares every swap for. */
export const UNIVERSAL_ROUTER = "0x3A9D48AB9751398BbFa63ad67599Bb04e4BdF98b";

/** Safe's ProxyFactory 1.4.1, which creates the proxies Reown's v7 accounts run on. */
export const SAFE_PROXY_FACTORY = "0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67";
/** Coinbase Smart Wallet's factories for its v1 and v1.1 accounts. */
export const COINBASE_FACTORIES = ["0x0ba5ed0c6aa8c49038f819e587e2633c4a9f428a", "0xba5ed110efdba3d005bfc882d75358acbbb85842"];

/**
 * The two account contracts VouchMarket sponsors, identified by their deployed code and state on Sepolia:
 * Reown's v7 Safe7579 account (a Safe 1.4.1 proxy from Safe's own factory, the Safe7579 adapter as its fallback
 * handler and no guard) and Coinbase Smart Wallet (an ERC-1967 proxy on Coinbase's implementation). A sender
 * outside these two could run any code at all under callData our decoder read as VouchMarket calls.
 */
const SAFE7579_ACCOUNT_CODE_HASH = "0xd7d408ebcd99b2b70be43e20253d6d92a8ea8fab29bd3be7f55b10032331fb4c";
const ERC1967_PROXY_CODE_HASH = "0xaaa52c8cc8a0e3fd27ce756cc6b4e70c51423e9b597b11f32d3e49f8b1fc890d";
const COINBASE_IMPLEMENTATIONS = ["0x000100abaad02f1cfC8Bbe32bD5a564817339E72"];
/** Safe 1.4.1's storage slots for its guard and its fallback handler. */
const SAFE_GUARD_SLOT = "0x4a204f620c8c5ccdca3fd54d003badd85ba500436a431f0cbda4f558c83e2ea6";
const SAFE_FALLBACK_SLOT = "0x6c9a6c4a39284e37ed1cf53d337577d14212a4870fb976a4366c693b939918d5";
const ERC1967_IMPLEMENTATION_SLOT = "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc";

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
  wrongEntryPoint: { code: -32602, message: "Unsupported entry point: VouchMarket sponsors EntryPoint v0.7 and v0.6." },
  wrongChain: { code: -32602, message: "VouchMarket sponsors gas only on Ethereum Sepolia (chain 0xaa36a7)." },
  refused: { code: -32001, message: "VouchMarket sponsors only the calls its own contracts prepare." },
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

/** The wallet families whose accounts VouchMarket sponsors gas for. */
export type AccountKind = "safe7579" | "coinbase";
export interface AccountState {
  /** Which family a deployed sender belongs to, or null when its code is neither. */
  kind: (sender: Address) => Promise<AccountKind | null>;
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
  /** Onchain reads behind the sender check; the Sepolia RPC by default. */
  state?: AccountState;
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
const tail = (word: string | undefined) => (word && /^0x[0-9a-f]{64}$/i.test(word) ? lower(`0x${word.slice(-40)}`) : null);
const isZeroWord = (word: string | undefined) => !!word && /^0x0{64}$/i.test(word);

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
 * The calls VouchMarket's API prepares and nothing else: tUSDC and listed share tokens may approve Permit2, the
 * market, the router or a listed auction; Permit2 may approve only those share spenders, with our tokens; an
 * auction may take a bid, exit it or claim it; the market may redeem; the router may run one swap.
 */
export interface CallRules {
  /** tUSDC and every share token the IPO list knows. */
  tokens: ReadonlySet<string>;
  /** Every auction the deployments file or the IPO list knows. */
  auctions: ReadonlySet<string>;
  market: string;
  router: string;
}

/** What the deployments file alone allows, before the API's IPO list is read. */
export const STATIC_CALLS: CallRules = {
  tokens: new Set([lower(deployments.market.tUSDC)]),
  auctions: auctionsIn(deployments, new Set()),
  market: lower(deployments.market.VouchMarket),
  router: lower(UNIVERSAL_ROUTER),
};

const permit2Approve = parseAbi(["function approve(address token, address spender, uint160 amount, uint48 expiration)"]);
const erc20Approve = parseAbi(["function approve(address spender, uint256 amount)"]);
/** One ABI per function, because a canonical decode has to name the function it re-encodes. */
const [submitBid, exitBid, claimTokens] = ["function submitBid(uint256 maxPrice, uint128 amount, address owner, bytes hookData)", "function exitBid(uint256 bidId)", "function claimTokens(uint256 bidId)"].map((f) => parseAbi([f]));
const redeemCall = parseAbi(["function redeem(address share, uint256 amount)"]);
const swapCall = parseAbi(["function execute(bytes commands, bytes[] inputs, uint256 deadline)"]);
const isOneOf = (data: Hex, abis: readonly Abi[]) => abis.some((abi) => decodeStrict(abi, data) !== null);
const createProxyWithNonce = parseAbi(["function createProxyWithNonce(address singleton, bytes initializer, uint256 saltNonce)"]);
const createAccount = parseAbi(["function createAccount(bytes[] owners, uint256 nonce)"]);
/** The launchpad call Safe's factory runs on a new proxy: Reown's creating userOp sends it as the initializer. */
const preValidationSetup = parseAbi(["function preValidationSetup(bytes32 initHash, address to, bytes preInit)"]);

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

/** Why a Permit2 approve is not one the API prepares. */
function permit2Reason(data: Hex, r: CallRules): string | null {
  const args = decodeStrict(permit2Approve, data);
  if (!args) return "Permit2 may only be given approve(token, spender, amount, expiration).";
  const [token, spender] = args as [Address, Address, bigint, number];
  if (!r.tokens.has(lower(token))) return `Permit2 may not be told to move ${token}, which is not tUSDC or a listed share.`;
  if (!r.auctions.has(lower(spender)) && lower(spender) !== r.market && lower(spender) !== r.router) return `Permit2 may not approve ${spender}, which is not a listed auction, the market or the router.`;
  return null;
}

/** Why one call is not something VouchMarket's API prepares, or null when it is. */
export function callRefusal(call: Call, r: CallRules): string | null {
  if (call.value > 0n) return `A call to ${call.to} moves ETH.`;
  const to = lower(call.to);
  if (to === lower(PERMIT2)) return permit2Reason(call.data, r);
  if (r.tokens.has(to)) {
    const args = decodeStrict(erc20Approve, call.data);
    if (!args) return `${call.to} may only be given approve(spender, amount).`;
    const [spender] = args as [Address, bigint];
    if (lower(spender) === lower(PERMIT2) || r.auctions.has(lower(spender)) || lower(spender) === r.market || lower(spender) === r.router) return null;
    return `${call.to} may not approve ${spender}, which is not Permit2, a listed auction, the market or the router.`;
  }
  if (r.auctions.has(to)) return isOneOf(call.data, [submitBid, exitBid, claimTokens]) ? null : `${call.to} may only take submitBid, exitBid or claimTokens.`;
  if (to === r.market) return decodeStrict(redeemCall, call.data) ? null : "The market may only be asked to redeem.";
  if (to === r.router) return decodeStrict(swapCall, call.data) ? null : "The router may only run one swap.";
  return `${call.to} is not a VouchMarket contract.`;
}

/** Why a set of calls is refused, or null when every call is one the API prepares. */
export function refusalReason(calls: readonly Call[], rules: CallRules): string | null {
  if (calls.length === 0) return "The userOp makes no calls.";
  for (const c of calls) {
    const reason = callRefusal(c, rules);
    if (reason) return reason;
  }
  return null;
}

/**
 * The factory call a creating userOp carries: v0.7's separate factory and factoryData, or v0.6's initCode
 * (the factory address followed by its calldata).
 */
export function creation(userOp: Record<string, unknown>, entryPoint: string): { factory: string; factoryData: Hex } | null {
  if (lower(entryPoint) === lower(V07) && typeof userOp.factory === "string" && isAddress(userOp.factory) && typeof userOp.factoryData === "string" && isHex(userOp.factoryData)) {
    return { factory: userOp.factory, factoryData: userOp.factoryData };
  }
  if (lower(entryPoint) === lower(V06) && typeof userOp.initCode === "string" && isHex(userOp.initCode) && userOp.initCode.length >= 42) {
    return { factory: `0x${userOp.initCode.slice(2, 42)}`, factoryData: `0x${userOp.initCode.slice(42)}` };
  }
  return null;
}

/** Whether a new sender comes from a factory whose accounts VouchMarket sponsors, and is set up the way we expect. */
function creationRefusal(op: Record<string, unknown>, entryPoint: string, format: string | null): string | null {
  const init = creation(op, entryPoint);
  if (!init) return null;
  if (lower(init.factory) === lower(SAFE_PROXY_FACTORY)) {
    const args = decodeStrict(createProxyWithNonce, init.factoryData);
    if (!args) return `Safe's factory may only be given createProxyWithNonce.`;
    const [singleton, initializer] = args as [Address, Hex, bigint];
    if (lower(singleton) !== lower(SAFE7579_LAUNCHPAD)) return `Safe's factory may only make a proxy on the Safe7579 launchpad, not on ${singleton}.`;
    const launch = decodeStrict(preValidationSetup, initializer);
    if (!launch) return "A new Safe's initializer must be the launchpad's preValidationSetup.";
    const [, to, preInit] = launch as [Hex, Address, Hex];
    if (getAddress(to) !== getAddress(zeroAddress) || preInit !== "0x") return "The launchpad's preValidationSetup may not run anything on the new Safe; its setupSafe does that.";
    return format === "safe7579.setupSafe" ? null : "A new Safe may only start by installing Safe7579 through setupSafe.";
  }
  if (COINBASE_FACTORIES.some((f) => f === lower(init.factory))) return decodeStrict(createAccount, init.factoryData) ? null : "Coinbase's factory may only be given createAccount.";
  return `${init.factory} is not a wallet factory VouchMarket sponsors.`;
}

/** The Sepolia RPC behind the sender check: SEPOLIA_RPC_URL, else the server's Alchemy key. */
export function sepoliaState(env: Record<string, string | undefined> = process.env, ttlMs = 10 * 60_000): AccountState {
  const url = env.SEPOLIA_RPC_URL?.trim() || (env.ALCHEMY_API_KEY?.trim() ? `https://eth-sepolia.g.alchemy.com/v2/${env.ALCHEMY_API_KEY.trim()}` : "");
  const client = url ? createPublicClient({ chain: sepolia, transport: http(url, { retryCount: 1 }) }) : null;
  const seen = new Map<string, { at: number; kind: AccountKind | null }>();
  return {
    async kind(sender) {
      const key = lower(sender);
      const hit = seen.get(key);
      if (hit && Date.now() - hit.at < ttlMs) return hit.kind;
      if (!client) return null;
      let kind: AccountKind | null = null;
      try {
        const code = await client.getCode({ address: sender });
        const hash = code ? keccak256(code) : "";
        if (hash === SAFE7579_ACCOUNT_CODE_HASH) {
          const [singleton, guard, fallback] = await Promise.all([
            client.getStorageAt({ address: sender, slot: "0x0" }),
            client.getStorageAt({ address: sender, slot: SAFE_GUARD_SLOT }),
            client.getStorageAt({ address: sender, slot: SAFE_FALLBACK_SLOT }),
          ]);
          const owner = tail(singleton);
          if (owner && SAFE_141_SINGLETONS.has(owner) && isZeroWord(guard) && tail(fallback) === lower(SAFE7579_ADAPTER)) kind = "safe7579";
        } else if (hash === ERC1967_PROXY_CODE_HASH) {
          const impl = tail(await client.getStorageAt({ address: sender, slot: ERC1967_IMPLEMENTATION_SLOT }));
          if (impl && COINBASE_IMPLEMENTATIONS.some((i) => lower(i) === impl)) kind = "coinbase";
        }
      } catch {
        return null;
      }
      if (seen.size > 5_000) for (const [k, v] of seen) if (Date.now() - v.at >= ttlMs) seen.delete(k);
      seen.set(key, { at: Date.now(), kind });
      return kind;
    },
  };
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
  let state = options.state;
  const accountState = () => (state ??= sepoliaState());

  let live: { at: number; rules: CallRules } | null = null;
  let refreshing: Promise<void> | null = null;

  const config = () => {
    const e = env();
    const apiKey = e.apiKey?.trim() || undefined;
    const policyId = e.policyId?.trim() || undefined;
    return apiKey && policyId ? { apiKey, policyId } : null;
  };

  async function fetchIpoCalls(): Promise<CallRules> {
    const tokens = new Set(STATIC_CALLS.tokens);
    const auctions = new Set(STATIC_CALLS.auctions);
    let cursor: string | null = null;
    for (let page = 0; page < MAX_IPO_PAGES; page++) {
      const url = new URL(`/v1/ipos?status=${IPO_STATUSES}&limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`, apiBase);
      const res = await doFetch(url, { cache: "no-store", headers: apiHeaders(), signal: AbortSignal.timeout(5_000) });
      if (!res.ok) throw new Error(`IPO list answered HTTP ${res.status}`);
      const body: unknown = await res.json();
      const data = isObject(body) && Array.isArray(body.data) ? body.data : null;
      if (!data) throw new Error("IPO list has no data array");
      for (const ipo of data) {
        if (!isObject(ipo)) continue;
        for (const field of ["token", "currency"] as const) {
          const v = ipo[field];
          if (typeof v === "string" && isAddress(v)) tokens.add(lower(v));
        }
        const auction = ipo.auction;
        if (typeof auction === "string" && isAddress(auction)) auctions.add(lower(auction));
      }
      cursor = isObject(body) && typeof body.nextCursor === "string" && body.nextCursor ? body.nextCursor : null;
      if (!cursor) break;
    }
    return { ...STATIC_CALLS, tokens, auctions };
  }

  async function refresh(): Promise<void> {
    try {
      live = { at: now(), rules: await fetchIpoCalls() };
    } catch (err) {
      log(`[paymaster] IPO list unavailable; using ${live ? "the last list" : "deployments only"}: ${scrub(err instanceof Error ? err.message : String(err), [])}`);
      live = { at: now() - ttl + 10_000, rules: live?.rules ?? STATIC_CALLS };
    }
  }

  /** The deployments' contracts plus every auction and share token in the API's IPO list, cached for about a minute. */
  async function rules(): Promise<CallRules> {
    if (apiBase && (!live || now() - live.at >= ttl)) {
      refreshing ??= refresh().finally(() => {
        refreshing = null;
      });
      await refreshing;
    }
    return live?.rules ?? STATIC_CALLS;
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

  /**
   * The state overrides a wallet may ask the bundler's simulation for: a balance for the sender, which is how an
   * unfunded account is estimated. Code, nonce and storage overrides would let a caller simulate anything.
   */
  function estimateOverrides(given: unknown, sender: string): Record<string, unknown> | null {
    if (!isObject(given)) return null;
    const own = given[sender] ?? given[lower(sender)];
    const mine: Record<string, unknown> = isObject(own) ? own : {};
    const balance = typeof mine.balance === "string" && isHex(mine.balance) ? mine.balance : null;
    return balance ? { [sender]: { balance } } : null;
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

    if (userOp.eip7702Auth !== undefined && userOp.eip7702Auth !== null) return fail({ ...ERRORS.refused, data: { reason: "EIP-7702 authorizations are not sponsored." } });
    const decoded = decodeAccountCalls(userOp.callData as Hex);
    if (!decoded.ok) return fail({ ...ERRORS.refused, data: { reason: decoded.reason } });
    const reason = refusalReason(decoded.calls, await rules());
    if (reason) return fail({ ...ERRORS.refused, data: { reason } });
    const factoryReason = creationRefusal(userOp, entryPoint, decoded.format);
    if (factoryReason) return fail({ ...ERRORS.refused, data: { reason: factoryReason } });
    if (!creation(userOp, entryPoint) && !(await accountState().kind(userOp.sender))) {
      return fail({ ...ERRORS.refused, data: { reason: `${userOp.sender} is not a Reown Safe7579 account or a Coinbase Smart Wallet.` } });
    }

    const overrides = method === "eth_estimateUserOperationGas" ? estimateOverrides(params[2], userOp.sender) : null;
    const upstreamParams =
      method === "eth_estimateUserOperationGas"
        ? [userOp, getAddress(entryPoint), ...(overrides ? [overrides] : [])]
        : [userOp, getAddress(entryPoint), SEPOLIA_HEX, { policyId: cfg.policyId }];
    const out = await forward(method, upstreamParams, cfg);
    return "result" in out ? { jsonrpc: "2.0", id, result: out.result } : fail(out.error);
  }

  return {
    rules,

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
