import { type Address, type Hex, createPublicClient, createWalletClient, erc20Abi, formatUnits, getAddress, http, isAddress, parseUnits } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";
import deployments from "../../deployments/sepolia.json";

export const TUSDC = getAddress(deployments.market.tUSDC);
export const DRIP = "1000";
const DECIMALS = 6;
const DAY = 86_400_000;
const HOUR = 3_600_000;
/** Drips one client network gets an hour, and the whole faucet gets an hour. */
export const PER_NETWORK = 3;
export const PER_HOUR = 20;
/**
 * Requests one client network may make in ten minutes before it is turned away unread. This bounds the chain reads
 * behind the faucet — at most ninety for a network in ten minutes — and it is deliberately far looser than the drip
 * window: a network only reaches it after asking about thirty wallets in ten minutes, which no browser behind a NAT
 * or a carrier does, and FIR-139's twenty-five funded-wallet requests have to leave the next real drip working.
 */
export const PER_ATTEMPT = 30;
const ATTEMPT_WINDOW = 10 * 60_000;
const DEFAULT_HOURLY_CAP = 20;
/** Below this the faucet stops sending, so a drain cannot also take the last of its gas. */
const ETH_FLOOR = 2_000_000_000_000_000n;

export type FaucetEnv = Record<string, string | undefined>;
export type Chain = {
  balanceOf: (a: Address) => Promise<bigint>;
  ethBalance: () => Promise<bigint>;
  estimateCost: (to: Address, amount: bigint) => Promise<bigint>;
  transfer: (to: Address, amount: bigint) => Promise<Hex>;
};
export type Answer = { status: number; body: Record<string, unknown> };

const rpcUrl = (env: FaucetEnv) => env.SEPOLIA_RPC_URL?.trim() || (env.ALCHEMY_API_KEY?.trim() ? `https://eth-sepolia.g.alchemy.com/v2/${env.ALCHEMY_API_KEY.trim()}` : "");

export function faucetEnabled(env: FaucetEnv): boolean {
  return /^0x[0-9a-fA-F]{64}$/.test(env.TUSDC_FAUCET_KEY?.trim() ?? "") && !!rpcUrl(env);
}

/** Drips the whole faucet may send an hour, from FAUCET_HOURLY_CAP. */
export function hourlyCap(env: FaucetEnv): number {
  const n = Number(env.FAUCET_HOURLY_CAP);
  return Number.isInteger(n) && n > 0 ? n : DEFAULT_HOURLY_CAP;
}

// The faucet wallet on Sepolia through viem. The node estimates gas and fees: a first tUSDC transfer to a new holder
// costs about 141k gas, so nothing here assumes a figure.
export function viemChain(env: FaucetEnv): Chain {
  const account = privateKeyToAccount(env.TUSDC_FAUCET_KEY!.trim() as Hex);
  const transport = http(rpcUrl(env), { retryCount: 1 });
  const pub = createPublicClient({ chain: sepolia, transport });
  const wallet = createWalletClient({ chain: sepolia, transport, account });
  return {
    balanceOf: (a) => pub.readContract({ address: TUSDC, abi: erc20Abi, functionName: "balanceOf", args: [a] }),
    ethBalance: () => pub.getBalance({ address: account.address }),
    async estimateCost(to, amount) {
      const [gas, fees] = await Promise.all([pub.estimateContractGas({ account, address: TUSDC, abi: erc20Abi, functionName: "transfer", args: [to, amount] }), pub.estimateFeesPerGas()]);
      return gas * (fees.maxFeePerGas ?? 0n);
    },
    transfer: (to, amount) => wallet.writeContract({ address: TUSDC, abi: erc20Abi, functionName: "transfer", args: [to, amount] }),
  };
}

/**
 * One client network, not one address. A visitor normally holds a whole IPv6 /64, so the first four groups are the
 * identity; IPv4 and the tunnel headers Vercel overwrites are used whole.
 */
export function networkOf(ip: string): string {
  const bare = ip.trim().toLowerCase();
  if (!bare.includes(":")) return bare;
  const mapped = bare.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return mapped[1]!;
  const [head, rest] = bare.split("::") as [string, string | undefined];
  const left = head ? head.split(":") : [];
  const right = rest === undefined ? [] : rest ? rest.split(":") : [];
  const groups = rest === undefined ? left : [...left, ...Array<string>(Math.max(8 - left.length - right.length, 0)).fill("0"), ...right];
  return groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, "") || "0").join(":");
}

/** Fixed-window counters for the faucet's limits, swapped for a shared store by countersFrom. */
export interface Counters {
  /** Counts one attempt against a window and answers whether it is still inside the limit. */
  take(key: string, limit: number, windowMs: number, now: number): Promise<boolean>;
}

export class MemoryCounters implements Counters {
  private hits = new Map<string, { n: number; reset: number }>();
  async take(key: string, limit: number, windowMs: number, now: number): Promise<boolean> {
    if (this.hits.size > 10_000) for (const [k, v] of this.hits) if (v.reset <= now) this.hits.delete(k);
    const entry = this.hits.get(key);
    if (!entry || entry.reset <= now) {
      this.hits.set(key, { n: 1, reset: now + windowMs });
      return true;
    }
    entry.n += 1;
    return entry.n <= limit;
  }
}

/**
 * Upstash Redis through its REST API, so the hourly cap holds across serverless instances. Only the global and
 * per-network windows use it; every address limit today is safe in memory.
 */
export class RedisCounters implements Counters {
  constructor(private url: string, private token: string, private send: typeof globalThis.fetch = globalThis.fetch.bind(globalThis)) {}

  async take(key: string, limit: number, windowMs: number, _now: number): Promise<boolean> {
    const res = await this.send(`${this.url.replace(/\/$/, "")}/pipeline`, {
      method: "POST",
      headers: { authorization: `Bearer ${this.token}`, "content-type": "application/json" },
      body: JSON.stringify([["INCR", key], ["PEXPIRE", key, String(windowMs), "NX"]]),
    });
    if (!res.ok) throw new Error(`counter store answered HTTP ${res.status}`);
    const body: unknown = await res.json();
    const first = Array.isArray(body) ? (body[0] as { result?: unknown } | undefined)?.result : undefined;
    const n = Number(first);
    if (!Number.isFinite(n)) throw new Error("counter store answered without a count");
    return n <= limit;
  }
}

/** The shared counter store when the deployment has one, else this process's own. */
export function countersFrom(env: FaucetEnv, fetch?: typeof globalThis.fetch): Counters {
  const url = env.KV_REST_API_URL?.trim() || env.UPSTASH_REDIS_REST_URL?.trim();
  const token = env.KV_REST_API_TOKEN?.trim() || env.UPSTASH_REDIS_REST_TOKEN?.trim();
  return url && token ? new RedisCounters(url, token, fetch) : new MemoryCounters();
}

// One drip per address a day, three per client network an hour and a global hourly cap, shared across instances
// when the deployment has a counter store, plus a lock so two drips never race for the same nonce.
export class Faucet {
  private byAddress = new Map<string, number>();
  private queue: Promise<unknown> = Promise.resolve();
  private counters: Counters;

  constructor(private chain: Chain, private now: () => number = Date.now, counters?: Counters, private cap = PER_HOUR) {
    this.counters = counters ?? new MemoryCounters();
  }

  drip(raw: unknown, ip: string): Promise<Answer> {
    const run = this.queue.then(() => this.once(raw, ip));
    this.queue = run.catch(() => {});
    return run;
  }

  private async once(raw: unknown, ip: string): Promise<Answer> {
    if (typeof raw !== "string" || !isAddress(raw)) return { status: 400, body: { error: "Send the wallet address to fund as { \"address\": \"0x…\" }." } };
    const to = getAddress(raw);
    const t = this.now();
    const last = this.byAddress.get(to);
    if (last !== undefined && t - last < DAY) return { status: 429, body: { error: "This wallet already got test USDC today. Try again tomorrow." } };
    const network = networkOf(ip);
    // One cheap counter before any chain read, so a burst from one network cannot spend the RPC key.
    let mayAsk: boolean;
    try {
      mayAsk = await this.counters.take(`faucet:attempts:${network}`, PER_ATTEMPT, ATTEMPT_WINDOW, t);
    } catch {
      return { status: 503, body: { error: "The faucet cannot check its limits right now. Try again in a minute." } };
    }
    if (!mayAsk) return { status: 429, body: { error: "Too many faucet requests from here; try again in ten minutes." } };
    const amount = parseUnits(DRIP, DECIMALS);
    try {
      const held = await this.chain.balanceOf(to);
      if (held >= amount) return { status: 409, body: { error: `This wallet already holds ${Number(formatUnits(held, DECIMALS)).toLocaleString("en-US")} test USDC.` } };
      const [cost, eth] = await Promise.all([this.chain.estimateCost(to, amount), this.chain.ethBalance()]);
      if (eth < cost + ETH_FLOOR) return { status: 503, body: { error: "The faucet is out of Sepolia ETH for gas. Tell the VouchMarket team." } };
      // Both windows count drips, so each is spent only once there is a drip to send: a request for a wallet that
      // already holds test USDC, or one that arrives while the faucet is out of gas, leaves them alone. Counting
      // attempts here instead would let three cheap requests lock out every real visitor behind one NAT or carrier.
      // The network window goes first and the faucet's hour only once it allowed: a network that is over its window
      // must not spend the whole faucet's hour, since take() counts before it answers.
      let withinNetwork: boolean;
      let withinHour: boolean;
      try {
        withinNetwork = await this.counters.take(`faucet:network:${network}`, PER_NETWORK, HOUR, t);
        withinHour = withinNetwork ? await this.counters.take("faucet:hour", this.cap, HOUR, t) : false;
      } catch {
        return { status: 503, body: { error: "The faucet cannot check its limits right now. Try again in a minute." } };
      }
      if (!withinNetwork) return { status: 429, body: { error: "Three wallets funded from here this hour. Try again later." } };
      if (!withinHour) return { status: 429, body: { error: "The faucet has given out its test USDC for this hour. Try again later." } };
      const hash = await this.chain.transfer(to, amount);
      this.byAddress.set(to, t);
      return { status: 200, body: { hash, amount: Number(DRIP).toLocaleString("en-US"), token: TUSDC } };
    } catch (e) {
      const m = e instanceof Error ? e.message : String(e);
      const empty = /transfer amount exceeds balance|insufficient balance/i.test(m);
      return { status: 503, body: { error: empty ? "The faucet has run out of test USDC. Tell the VouchMarket team." : "Sepolia did not take the faucet's transfer. Try again in a minute." } };
    }
  }
}
