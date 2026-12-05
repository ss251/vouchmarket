import { afterEach, describe, expect, it, vi } from "vitest";
import { getAddress } from "viem";
import { type Chain, Faucet, MemoryCounters, PER_ATTEMPT, PER_HOUR, PER_NETWORK, countersFrom, faucetEnabled, hourlyCap, networkOf } from "./faucet";

const A = "0x9199F82A60C14D8f4EE6740a8fc6EE311c273144";
const B = "0x3Fbe8E068c42560A489023F05E7D4f87Fa0419b4";

function chain(over: Partial<Chain> = {}): Chain {
  return {
    balanceOf: vi.fn(async () => 0n),
    ethBalance: vi.fn(async () => 10n ** 16n),
    estimateCost: vi.fn(async () => 141_000n * 2_000_000_000n),
    transfer: vi.fn(async () => `0x${"aa".repeat(32)}` as const),
    ...over,
  };
}

describe("faucetEnabled", () => {
  it("needs a 32-byte key and an RPC", () => {
    expect(faucetEnabled({})).toBe(false);
    expect(faucetEnabled({ TUSDC_FAUCET_KEY: "0x" + "11".repeat(32) })).toBe(false);
    expect(faucetEnabled({ TUSDC_FAUCET_KEY: "0x" + "11".repeat(32), ALCHEMY_API_KEY: "k" })).toBe(true);
    expect(faucetEnabled({ TUSDC_FAUCET_KEY: "0x1234", SEPOLIA_RPC_URL: "https://rpc" })).toBe(false);
  });
});

describe("Faucet", () => {
  it("sends 1,000 tUSDC (6 decimals) to a new wallet", async () => {
    const c = chain();
    const r = await new Faucet(c).drip(A, "1.1.1.1");
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ amount: "1,000" });
    expect(c.transfer).toHaveBeenCalledWith(A, 1_000_000_000n);
  });

  it("refuses a malformed address", async () => {
    expect((await new Faucet(chain()).drip("0x12", "ip")).status).toBe(400);
    expect((await new Faucet(chain()).drip(undefined, "ip")).status).toBe(400);
  });

  it("refuses a wallet that already holds a drip, and spends no gas finding out", async () => {
    const c = chain({ balanceOf: vi.fn(async () => 2_500_000_000n) });
    const r = await new Faucet(c).drip(A, "ip");
    expect(r.status).toBe(409);
    expect(r.body.error).toContain("2,500");
    expect(c.transfer).not.toHaveBeenCalled();
  });

  it("gives each address one drip a day", async () => {
    let t = 0;
    const f = new Faucet(chain(), () => t);
    expect((await f.drip(A, "x")).status).toBe(200);
    expect((await f.drip(A, "y")).status).toBe(429);
    t = 86_400_001;
    expect((await f.drip(A, "z")).status).toBe(200);
  });

  it("funds at most three wallets an hour from one client address", async () => {
    const f = new Faucet(chain());
    const addrs = [A, B, "0x0d311Ffee10093d4db5B7C30240Cc2Cf295239A1", "0x6F7B40Bdc6BcF6963c84d411bf3388E104A1C1c4"];
    const codes = [];
    for (const a of addrs) codes.push((await f.drip(a, "9.9.9.9")).status);
    expect(codes).toEqual([200, 200, 200, 429]);
  });

  it("checks its ETH against the node's own estimate before sending", async () => {
    const c = chain({ ethBalance: vi.fn(async () => 1000n) });
    const r = await new Faucet(c).drip(A, "ip");
    expect(r.status).toBe(503);
    expect(r.body.error).toMatch(/out of Sepolia ETH/);
    expect(c.estimateCost).toHaveBeenCalledWith(A, 1_000_000_000n);
    expect(c.transfer).not.toHaveBeenCalled();
  });

  it("runs drips one at a time so two never race for a nonce", async () => {
    let active = 0;
    let peak = 0;
    const c = chain({
      transfer: vi.fn(async () => {
        active++;
        peak = Math.max(peak, active);
        await new Promise((ok) => setTimeout(ok, 5));
        active--;
        return `0x${"bb".repeat(32)}` as const;
      }),
    });
    const f = new Faucet(c);
    await Promise.all([f.drip(A, "1"), f.drip(B, "2")]);
    expect(peak).toBe(1);
  });

  it("words a failed transfer without the RPC URL or key", async () => {
    const c = chain({ transfer: vi.fn(async () => { throw new Error("HTTP request failed. URL: https://eth-sepolia.g.alchemy.com/v2/SECRET"); }) });
    const r = await new Faucet(c).drip(A, "ip");
    expect(r.status).toBe(503);
    expect(JSON.stringify(r.body)).not.toContain("SECRET");
    expect(JSON.stringify(r.body)).not.toContain("alchemy");
  });

  it("says plainly when the faucet itself is out of tUSDC", async () => {
    const c = chain({ transfer: vi.fn(async () => { throw new Error("ERC20: transfer amount exceeds balance"); }) });
    expect((await new Faucet(c).drip(A, "ip")).body.error).toMatch(/run out of test USDC/);
  });
});

describe("the limits that keep one person from emptying the faucet", () => {
  const addr = (i: number) => getAddress(`0x${i.toString(16).padStart(40, "0")}`);
  const v6 = (network: number, host: number) => `2001:db8:${network.toString(16)}:1::${host.toString(16)}`;

  it("counts a whole IPv6 /64 as one network, so a fresh address per call buys nothing", async () => {
    const f = new Faucet(chain());
    const codes = [];
    for (let i = 1; i <= 40; i++) codes.push((await f.drip(addr(i), `2001:db8:aaaa:bbbb:${i.toString(16)}::1`)).status);
    expect(codes.filter((c) => c === 200)).toHaveLength(3);
    expect(codes[3]).toBe(429);
  });

  it("counts IPv4, IPv4-mapped IPv6 and compressed forms as the networks they are", () => {
    expect(networkOf("203.0.113.7")).toBe("203.0.113.7");
    expect(networkOf("::ffff:203.0.113.7")).toBe("203.0.113.7");
    expect(networkOf("2001:db8:1:2:3:4:5:6")).toBe("2001:db8:1:2");
    expect(networkOf("2001:0db8:0001:0002::1")).toBe("2001:db8:1:2");
    expect(networkOf("::1")).toBe("0:0:0:0");
    expect(networkOf("fe80::1%eth0")).toBe("fe80:0:0:0");
  });

  it("caps the whole faucet an hour, however many networks are used", async () => {
    let t = 0;
    const f = new Faucet(chain(), () => t);
    const codes = [];
    for (let i = 1; i <= 25; i++) codes.push((await f.drip(addr(i), v6(i, 1))).status);
    expect(codes.filter((c) => c === 200)).toHaveLength(PER_HOUR);
    expect(codes[PER_HOUR]).toBe(429);
    expect((await f.drip(addr(99), v6(99, 1))).body.error).toMatch(/given out its test USDC for this hour/);
    t = 3_600_001;
    expect((await f.drip(addr(99), v6(99, 1))).status).toBe(200);
  });

  it("keeps its last gas when it sends, and says so", async () => {
    const cost = 141_000n * 2_000_000_000n;
    const c = chain({ estimateCost: vi.fn(async () => cost), ethBalance: vi.fn(async () => cost + 1n) });
    const r = await new Faucet(c).drip(A, "ip");
    expect(r.status).toBe(503);
    expect(c.transfer).not.toHaveBeenCalled();
  });

  it("refuses to drip when the shared counter store cannot answer", async () => {
    const counters = { take: vi.fn(async () => { throw new Error("store down"); }) };
    const r = await new Faucet(chain(), Date.now, counters).drip(A, "ip");
    expect(r.status).toBe(503);
    expect(r.body.error).toMatch(/cannot check its limits/);
  });

  it("keeps every counter in Upstash when the deployment has one, so the caps hold across instances", async () => {
    const calls: { url: string; body: unknown }[] = [];
    let n = 0;
    const fake = (async (url: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(url), body: JSON.parse(String(init?.body)) });
      n += 1;
      return Response.json([{ result: n }, { result: n === 1 ? 1 : 0 }]);
    }) as unknown as typeof fetch;
    const counters = countersFrom({ KV_REST_API_URL: "https://kv.test/", KV_REST_API_TOKEN: "tok" }, fake);
    expect(await counters.take("faucet:hour", 2, 3_600_000, 0)).toBe(true);
    expect(await counters.take("faucet:hour", 2, 3_600_000, 0)).toBe(true);
    expect(await counters.take("faucet:hour", 2, 3_600_000, 0)).toBe(false);
    expect(calls[0]!.url).toBe("https://kv.test/pipeline");
    expect(calls[0]!.body).toEqual([["INCR", "faucet:hour"], ["PEXPIRE", "faucet:hour", "3600000", "NX"]]);
    const none = countersFrom({}, fake);
    expect(none instanceof MemoryCounters).toBe(true);
  });

  it("reads the hourly cap from FAUCET_HOURLY_CAP", () => {
    expect(hourlyCap({})).toBe(PER_HOUR);
    expect(hourlyCap({ FAUCET_HOURLY_CAP: "5" })).toBe(5);
    expect(hourlyCap({ FAUCET_HOURLY_CAP: "0" })).toBe(PER_HOUR);
    expect(hourlyCap({ FAUCET_HOURLY_CAP: "many" })).toBe(PER_HOUR);
  });
});

describe("app/api/faucet/route.ts", () => {
  afterEach(() => vi.unstubAllEnvs());
  const post = (headers: Record<string, string>, body = JSON.stringify({ address: "0x12" })) => new Request("https://vouch.test/api/faucet", { method: "POST", headers, body });

  it("takes a drip only as JSON from VouchMarket's own page", async () => {
    vi.stubEnv("TUSDC_FAUCET_KEY", "0x" + "11".repeat(32));
    vi.stubEnv("SEPOLIA_RPC_URL", "https://rpc.invalid");
    const route = await import("../app/api/faucet/route");
    const attempts: Record<string, string>[] = [
      { "content-type": "text/plain", "x-forwarded-for": "198.51.100.9" },
      { "content-type": "application/x-www-form-urlencoded", "x-forwarded-for": "198.51.100.9" },
      { "content-type": "application/json", origin: "https://evil.test", "sec-fetch-site": "cross-site", "x-forwarded-for": "198.51.100.9" },
      { "content-type": "application/json", origin: "https://evil.test", "x-forwarded-for": "198.51.100.9" },
    ];
    for (const headers of attempts) {
      const res = await route.POST(post(headers));
      expect(res.status).toBe(415);
      expect((await res.json()).error).toMatch(/Content-Type: application\/json|VouchMarket's own page/);
    }
    const ours = await route.POST(post({ "content-type": "application/json", origin: "https://vouch.test", "sec-fetch-site": "same-origin", "x-forwarded-for": "198.51.100.9" }));
    expect(ours.status).toBe(400);
    expect((await ours.json()).error).toMatch(/Send the wallet address/);
    const script = await route.POST(post({ "content-type": "application/json; charset=utf-8", "x-forwarded-for": "198.51.100.9" }));
    expect(script.status).toBe(400);
  });

  it("runs on Node, is never cached, and says whether it is on", async () => {
    vi.stubEnv("TUSDC_FAUCET_KEY", "");
    vi.stubEnv("SEPOLIA_RPC_URL", "");
    const route = await import("../app/api/faucet/route");
    expect(route.runtime).toBe("nodejs");
    expect(route.dynamic).toBe("force-dynamic");
    expect(await route.GET().json()).toEqual({ enabled: false, amount: "1,000" });
    expect((await route.POST(post({ "content-type": "application/json" }))).status).toBe(503);
  });
});

describe("finding 12: the hourly cap counts drips, not requests", () => {
  const addr = (i: number) => getAddress(`0x${i.toString(16).padStart(40, "0")}`);
  const v6 = (network: number) => `2001:db9:${network.toString(16)}:1::1`;

  it("asks about wallets that already hold a drip never spend the faucet's hour", async () => {
    const funded = getAddress(`0x${"ab".repeat(20)}`);
    const c = chain({ balanceOf: vi.fn(async (a: string) => (a === funded ? 0n : 1_000_000_000n)) });
    const f = new Faucet(c);
    for (let i = 1; i <= PER_HOUR + 5; i++) expect((await f.drip(addr(i), v6(i))).status).toBe(409);
    expect(c.transfer).not.toHaveBeenCalled();
    const real = await f.drip(funded, v6(99));
    expect(real.status).toBe(200);
    expect(c.transfer).toHaveBeenCalledTimes(1);
  });

  it("still stops the whole faucet once real drips reach the cap", async () => {
    const c = chain();
    const f = new Faucet(c);
    for (let i = 1; i <= PER_HOUR; i++) expect((await f.drip(addr(i), v6(i))).status).toBe(200);
    expect((await f.drip(addr(PER_HOUR + 1), v6(PER_HOUR + 1))).status).toBe(429);
  });
});

describe("finding 13: the per-network window counts drips, not attempts", () => {
  const addr = (i: number) => getAddress(`0x${i.toString(16).padStart(40, "0")}`);
  const NAT = "203.0.113.44";

  it("FIR-139's repro: 25 requests for funded wallets from one IP do not lock out the real visitor behind it", async () => {
    const funded = new Set<number>();
    for (let i = 1; i <= 25; i++) funded.add(i);
    const c = chain({ balanceOf: vi.fn(async (a: string) => (funded.has(Number(BigInt(a))) ? 1_000_000_000n : 0n)) });
    const f = new Faucet(c);
    const codes = [];
    for (let i = 1; i <= 25; i++) codes.push((await f.drip(addr(i), NAT)).status);
    expect(codes).toEqual(Array(25).fill(409));
    expect((await f.drip(addr(99), NAT)).status).toBe(200);
    expect(c.transfer).toHaveBeenCalledTimes(1);
  });

  it("stops a burst from one network before it can spend the reads", async () => {
    const c = chain();
    const f = new Faucet(c);
    const codes: number[] = [];
    for (let i = 1; i <= PER_ATTEMPT + 5; i++) codes.push((await f.drip(addr(1000 + i), NAT)).status);
    expect(codes.slice(0, 3)).toEqual([200, 200, 200]);
    expect(codes.slice(3, PER_ATTEMPT)).toEqual(Array(PER_ATTEMPT - 3).fill(429));
    expect((await f.drip(addr(2000), NAT)).body.error).toMatch(/Too many faucet requests from here/);
    expect(c.balanceOf).toHaveBeenCalledTimes(PER_ATTEMPT);
    expect((await f.drip(addr(3000), "198.51.100.201")).status).toBe(200);
  });

  it("a real drip still sends on the last request inside the attempt budget", async () => {
    const funded = new Set<number>();
    for (let i = 1; i < PER_ATTEMPT; i++) funded.add(i);
    const c = chain({ balanceOf: vi.fn(async (a: string) => (funded.has(Number(BigInt(a))) ? 1_000_000_000n : 0n)) });
    const f = new Faucet(c);
    for (let i = 1; i < PER_ATTEMPT; i++) expect((await f.drip(addr(i), NAT)).status).toBe(409);
    const real = await f.drip(addr(4000), NAT);
    expect(real.status).toBe(200);
    expect(c.transfer).toHaveBeenCalledTimes(1);
    expect(c.transfer).toHaveBeenCalledWith(addr(4000), 1_000_000_000n);
  });

  it("still stops a fourth real drip from one network in the hour", async () => {
    const f = new Faucet(chain());
    const codes = [];
    for (let i = 1; i <= 4; i++) codes.push((await f.drip(addr(i), NAT)).status);
    expect(codes).toEqual([200, 200, 200, 429]);
    expect((await f.drip(addr(50), NAT)).body.error).toMatch(/Three wallets funded from here/);
  });

  it("FIR-160's block: a network over its window never spends the whole faucet's hour", async () => {
    const c = chain();
    const f = new Faucet(c, Date.now, new MemoryCounters(), 6);
    for (let i = 1; i <= 3; i++) expect((await f.drip(addr(i), NAT)).status).toBe(200);
    const blocked = [];
    for (let i = 4; i <= 28; i++) blocked.push((await f.drip(addr(i), NAT)).status);
    expect(blocked.filter((code) => code === 200)).toHaveLength(0);
    const other = await f.drip(addr(50), "198.51.100.200");
    expect(other.status).toBe(200);
    expect(c.transfer).toHaveBeenCalledTimes(4);
  });

  it("spends neither window when the faucet is out of gas", async () => {
    const c = chain({ ethBalance: vi.fn(async () => 1000n) });
    const f = new Faucet(c);
    for (let i = 1; i <= 5; i++) expect((await f.drip(addr(i), NAT)).status).toBe(503);
    c.ethBalance = vi.fn(async () => 10n ** 18n);
    expect((await f.drip(addr(9), NAT)).status).toBe(200);
  });
});

describe("finding 13: one hourly cap across instances", () => {
  const addr = (i: number) => getAddress(`0x${i.toString(16).padStart(40, "0")}`);
  /** The two commands RedisCounters sends, with Upstash's semantics: INCR counts, PEXPIRE NX sets the TTL once. */
  const upstash = () => {
    const store = new Map<string, { n: number; expires: number | null }>();
    const fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
      const [incr, expire] = JSON.parse(String(init?.body)) as [["INCR", string], ["PEXPIRE", string, string, "NX"]];
      const key = incr[1];
      const entry = store.get(key) ?? { n: 0, expires: null };
      entry.n += 1;
      if (entry.expires === null) entry.expires = Date.now() + Number(expire[2]);
      store.set(key, entry);
      return Response.json([{ result: entry.n }, { result: 1 }]);
    }) as unknown as typeof globalThis.fetch;
    return { fetch, store };
  };

  it("holds the cap when two serverless instances share the store", async () => {
    const store = upstash();
    const env = { KV_REST_API_URL: "https://kv.test", KV_REST_API_TOKEN: "tok" };
    const a = new Faucet(chain(), () => Date.parse("2026-12-05T12:00:00Z"), countersFrom(env, store.fetch), 4);
    const b = new Faucet(chain(), () => Date.parse("2026-12-05T12:00:00Z"), countersFrom(env, store.fetch), 4);
    const codes = [];
    for (let i = 1; i <= 3; i++) codes.push((await a.drip(addr(i), `2001:dba:${i}:1::1`)).status);
    codes.push((await b.drip(addr(4), "2001:dba:4:1::1")).status);
    codes.push((await b.drip(addr(5), "2001:dba:5:1::1")).status);
    expect(codes).toEqual([200, 200, 200, 200, 429]);
    expect((await b.drip(addr(7), "2001:dba:7:1::1")).body.error).toMatch(/given out its test USDC for this hour/);
  });

  it("holds the per-network window across instances too", async () => {
    const store = upstash();
    const env = { UPSTASH_REDIS_REST_URL: "https://kv.test", UPSTASH_REDIS_REST_TOKEN: "tok" };
    const a = new Faucet(chain(), () => Date.parse("2026-12-05T12:00:00Z"), countersFrom(env, store.fetch));
    const b = new Faucet(chain(), () => Date.parse("2026-12-05T12:00:00Z"), countersFrom(env, store.fetch));
    expect((await a.drip(addr(1), "2001:dbb:1:1::1")).status).toBe(200);
    expect((await b.drip(addr(2), "2001:dbb:1:1::9")).status).toBe(200);
    expect((await a.drip(addr(3), "2001:dbb:1:1::a")).status).toBe(200);
    expect((await b.drip(addr(4), "2001:dbb:1:1::b")).status).toBe(429);
  });

  it("falls back to this instance's own memory when no store is configured", async () => {
    const f = new Faucet(chain(), Date.now, countersFrom({}), 2);
    expect((await f.drip(addr(1), "2001:dbc:1:1::1")).status).toBe(200);
    expect((await f.drip(addr(2), "2001:dbc:2:1::1")).status).toBe(200);
    expect((await f.drip(addr(3), "2001:dbc:3:1::1")).status).toBe(429);
  });
});
