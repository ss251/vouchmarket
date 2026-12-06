import { describe, expect, test } from "bun:test";
import { basicAccountAbi } from "@bloxchain/sdk/abi";
import { encodeAbiParameters, encodeErrorResult, encodeFunctionData, getAddress, parseAbi, toFunctionSelector, type Abi, type Address, type Hex } from "viem";
import type { Chain } from "../src/chain.ts";
import { loadConfig, DASHBOARD_ORIGIN, VERCEL_ORIGIN, PREVIEW_ORIGINS } from "../src/config.ts";
import { parseDeployments } from "../src/deployments.ts";
import { RingEventBus } from "../src/events.ts";
import { q96ToUsd } from "../src/format.ts";
import { Indexer } from "../src/indexer.ts";
import { callOf, decodeCallArguments, decodeMetaCall, decodeRevert, refusalOf } from "../src/refusals.ts";
import { IndexerRunner } from "../src/runner.ts";
import { clientAddress } from "../src/server.ts";
import { MemoryMarketStore } from "../src/store.ts";
import { ManualClock, ManualScheduler, ORIGIN, example, startTestServer } from "./harness.ts";

const STRANGER = getAddress("0x00000000000000000000000000000000000000a1");
const TREASURY = getAddress("0x00000000000000000000000000000000000000b2");
const OWNER = getAddress("0x00000000000000000000000000000000000000c3");
const TOKEN = getAddress("0x00000000000000000000000000000000000000d4");

describe("clientAddress", () => {
  const options = { clientIpHeader: "cf-connecting-ip" };
  const forged = new Headers({ "cf-connecting-ip": "9.9.9.9" });
  test("takes the configured header when the socket is loopback", () => {
    for (const socket of ["127.0.0.1", "127.3.4.5", "::1", "::ffff:127.0.0.1"]) expect(clientAddress(forged, socket, options)).toBe("9.9.9.9");
  });
  test("ignores a forged header from any other address", () => {
    for (const socket of ["203.0.113.7", "10.0.0.2", "::ffff:10.0.0.2", "2001:db8::1", "128.127.0.1"]) expect(clientAddress(forged, socket, options)).toBe(socket);
  });
  test("ignores the header when none is configured, and falls back to the socket when it is absent", () => {
    expect(clientAddress(forged, "127.0.0.1", {})).toBe("127.0.0.1");
    expect(clientAddress(new Headers(), "127.0.0.1", options)).toBe("127.0.0.1");
  });
  test("takes the first address of a list", () => {
    expect(clientAddress(new Headers({ "cf-connecting-ip": "1.2.3.4, 5.6.7.8" }), "127.0.0.1", options)).toBe("1.2.3.4");
  });
  test("X-Forwarded-For counts only when trusted, and a configured header wins over it", () => {
    const both = new Headers({ "x-forwarded-for": "7.7.7.7", "cf-connecting-ip": "1.1.1.1" });
    expect(clientAddress(both, "203.0.113.7", { trustProxy: false })).toBe("203.0.113.7");
    expect(clientAddress(both, "203.0.113.7", { trustProxy: true })).toBe("7.7.7.7");
    expect(clientAddress(both, "127.0.0.1", { trustProxy: true, ...options })).toBe("1.1.1.1");
  });
});

describe("the rate limiter client address, end to end", () => {
  test("a configured header splits buckets for requests that arrive from loopback", async () => {
    const t = startTestServer({ clientIpHeader: "cf-connecting-ip", rateLimit: { ratePerSecond: 20, burst: 1 } });
    const as = (ip: string) => t.get("/v1/health", { "CF-Connecting-IP": ip });
    expect((await as("1.1.1.1")).status).toBe(200);
    expect((await as("1.1.1.1")).status).toBe(429);
    expect((await as("2.2.2.2")).status).toBe(200);
    t.stop();
  });
  test("without the setting the header is ignored", async () => {
    const t = startTestServer({ rateLimit: { ratePerSecond: 20, burst: 1 } });
    expect((await t.get("/v1/health", { "CF-Connecting-IP": "1.1.1.1" })).status).toBe(200);
    expect((await t.get("/v1/health", { "CF-Connecting-IP": "2.2.2.2" })).status).toBe(429);
    t.stop();
  });
  test("the server binds the host it is given", () => {
    const t = startTestServer({ hostname: "127.0.0.1" });
    expect(t.running.server.hostname).toBe("127.0.0.1");
    t.stop();
  });
});

describe("hosting settings", () => {
  test("the host defaults to loopback and API_HOST overrides it", () => {
    expect(loadConfig({}).host).toBe("127.0.0.1");
    expect(loadConfig({ API_HOST: " 0.0.0.0 " }).host).toBe("0.0.0.0");
  });
  test("API_CLIENT_IP_HEADER is lower-cased, and absent when empty", () => {
    expect(loadConfig({ API_CLIENT_IP_HEADER: "CF-Connecting-IP" }).clientIpHeader).toBe("cf-connecting-ip");
    expect(loadConfig({ API_CLIENT_IP_HEADER: "" }).clientIpHeader).toBeUndefined();
  });
  test("RPC_URL, DEPLOYMENTS_FILE and the indexer settings are read from the environment", () => {
    const c = loadConfig({ RPC_URL: " http://rpc.example ", DEPLOYMENTS_FILE: "/x/d.json", INDEXER_START_BLOCK: "123", INDEXER_INTERVAL_MS: "5000" });
    expect([c.rpcUrls, c.deploymentsFile, c.startBlock, c.indexIntervalMs]).toEqual([["http://rpc.example"], "/x/d.json", 123n, 5000]);
    expect([loadConfig({}).rpcUrls, loadConfig({}).startBlock, loadConfig({}).indexIntervalMs]).toEqual([[], undefined, 12000]);
    expect(loadConfig({ RPC_URL: "https://a.example, https://b.example,," }).rpcUrls).toEqual(["https://a.example", "https://b.example"]);
  });
});

describe("CORS with the default origins", () => {
  const config = loadConfig({});
  const t = startTestServer({ allowedOrigins: config.allowedOrigins, clientIpHeader: undefined });
  const allowed = ["https://vouchmarket.xyz", "https://vouchmarket.vercel.app", "http://localhost", "http://localhost:3000", "http://127.0.0.1:5173"];
  const refused = ["https://evil.example", "https://vouchmarket.xyz.evil.example", "https://vouchmarket.vercel.app.evil.example", "https://www.vouchmarket.xyz", "http://localhost.evil.example", "https://localhost:3000", "null"];
  const quote = example("agent-ai-bull-quote.request.json");

  test("the dashboard and localhost are the defaults", () => {
    expect(config.allowedOrigins).toEqual([DASHBOARD_ORIGIN, VERCEL_ORIGIN, PREVIEW_ORIGINS, "localhost"]);
  });
  test("a GET from any of them answers with CORS headers", async () => {
    for (const origin of allowed) expect((await t.get("/v1/agents", { Origin: origin })).headers.get("access-control-allow-origin")).toBe("*");
  });
  test("the stream answers with CORS headers", async () => {
    const controller = new AbortController();
    const res = await fetch(t.base + "/v1/stream", { headers: { Origin: DASHBOARD_ORIGIN, Accept: "text/event-stream" }, signal: controller.signal });
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    controller.abort();
  });
  test("a POST is allowed from the dashboard and localhost, and from no other origin", async () => {
    const withPreparer = startTestServer({ allowedOrigins: config.allowedOrigins, preparer: (await import("./harness.ts")).examplePreparer() });
    for (const origin of allowed) expect((await withPreparer.post("/v1/agents/ai-bull/quote", quote, { Origin: origin })).headers.get("access-control-allow-origin")).toBe(origin);
    for (const origin of refused) expect((await withPreparer.post("/v1/agents/ai-bull/quote", quote, { Origin: origin })).headers.get("access-control-allow-origin")).toBeNull();
    withPreparer.stop();
  });
  test("preflight on a POST route, a GET route and the stream", async () => {
    const ask = (path: string, method: string, origin: string) => fetch(t.base + path, { method: "OPTIONS", headers: { Origin: origin, "Access-Control-Request-Method": method, "Access-Control-Request-Headers": "content-type" } });
    for (const origin of allowed) {
      const post = await ask("/v1/ipos/momentum-v2/bids/prepare", "POST", origin);
      expect([post.status, post.headers.get("access-control-allow-origin")]).toEqual([204, origin]);
      expect(post.headers.get("access-control-allow-methods")).toContain("POST");
      for (const path of ["/v1/agents/ai-bull/refusals", "/v1/stream"]) {
        const get = await ask(path, "GET", origin);
        expect([get.status, get.headers.get("access-control-allow-origin")]).toEqual([204, "*"]);
      }
    }
    for (const origin of refused) expect((await ask("/v1/swaps/prepare", "POST", origin)).headers.get("access-control-allow-origin")).toBeNull();
  });
});

describe("GET /v1/agents/:name/refusals", () => {
  const t = startTestServer();
  const rows = example("agent-ai-bull-refusals.json").data as Array<{ id: string; call: string; time: string }>;
  test("lists newest first and pages", async () => {
    const body = await (await t.get("/v1/agents/ai-bull/refusals")).json();
    expect(body.data.map((r: { id: string }) => r.id)).toEqual([...rows].sort((a, b) => Date.parse(b.time) - Date.parse(a.time)).map((r) => r.id));
    const first = await (await t.get("/v1/agents/ai-bull/refusals?limit=1")).json();
    expect(first.data).toHaveLength(1);
    if (rows.length > 1) expect(first.nextCursor).not.toBeNull();
  });
  test("filters by call", async () => {
    const call = rows[0]!.call;
    const body = await (await t.get("/v1/agents/ai-bull/refusals?call=" + call)).json();
    expect(body.data.length).toBe(rows.filter((r) => r.call === call).length);
    expect((await t.get("/v1/agents/ai-bull/refusals?call=nonsense")).status).toBe(400);
  });
  test("an unknown agent is a 404 and an agent with none is an empty list", async () => {
    expect((await t.get("/v1/agents/nobody/refusals")).status).toBe(404);
    expect((await (await t.get("/v1/agents/fedwatch/refusals")).json()).data).toEqual([]);
  });
});

describe("q96ToUsd", () => {
  test("rounds to the nearest micro-dollar instead of truncating a floored tick", () => {
    const tick = 2n ** 96n / 10n ** 14n;
    expect(q96ToUsd(97n * tick)).toBe("0.970000");
    expect(q96ToUsd(50n * tick)).toBe("0.500000");
    expect(q96ToUsd(0n)).toBe("0.000000");
  });
});

describe("IndexerRunner", () => {
  const setup = (tick: () => Promise<void>, redact: string[] = []) => {
    const clock = new ManualClock();
    const scheduler = new ManualScheduler();
    const store = new MemoryMarketStore();
    const lines: string[] = [];
    const runner = new IndexerRunner({ tick, store, clock, scheduler, intervalMs: 1000, maxBackoffMs: 8000, log: (m) => lines.push(m), redact });
    return { clock, scheduler, store, lines, runner };
  };
  test("a failing chain never throws: it marks the data stale, backs off and goes on", async () => {
    let calls = 0;
    const s = setup(async () => {
      calls++;
      throw new Error("rpc down");
    });
    s.runner.start();
    await s.runner.pass();
    expect(calls).toBe(1);
    expect((await s.store.asOf()).stale).toBe(true);
    expect(s.runner.consecutiveFailures).toBe(1);
    await s.runner.pass();
    expect(calls).toBe(1);
    s.clock.advance(1999);
    await s.runner.pass();
    expect(calls).toBe(1);
    s.clock.advance(1);
    await s.runner.pass();
    expect(calls).toBe(2);
    s.clock.advance(4000);
    await s.runner.pass();
    expect(calls).toBe(3);
    s.runner.stop();
  });
  test("the wait doubles after each failure and stops at the cap", async () => {
    const s = setup(async () => {
      throw new Error("rpc down");
    });
    const waits: number[] = [];
    for (let i = 0; i < 6; i++) {
      s.lines.length = 0;
      await s.runner.pass();
      waits.push(Number(/retrying in (\d+) s/.exec(s.lines[0]!)![1]));
      s.clock.advance(60_000);
    }
    expect(waits).toEqual([2, 4, 8, 8, 8, 8]);
  });
  test("a pass that succeeds resets the backoff and says so", async () => {
    let fail = true;
    const s = setup(async () => {
      if (fail) throw new Error("rpc down");
    });
    await s.runner.pass();
    fail = false;
    s.clock.advance(5000);
    await s.runner.pass();
    expect(s.runner.consecutiveFailures).toBe(0);
    expect(s.lines.at(-1)).toContain("recovered");
    await s.runner.pass();
  });
  test("the scheduler fires passes, one at a time", async () => {
    let running = 0;
    let peak = 0;
    let release: () => void = () => {};
    const s = setup(async () => {
      running++;
      peak = Math.max(peak, running);
      await new Promise<void>((r) => (release = r));
      running--;
    });
    s.runner.start();
    s.scheduler.fire(1000);
    s.scheduler.fire(1000);
    expect(peak).toBe(1);
    release();
    s.runner.stop();
    expect(s.scheduler.active(1000)).toBe(0);
  });
  test("a log line never carries a secret", async () => {
    const s = setup(async () => {
      throw new Error("request to https://rpc.example/key-123 failed\nmore");
    }, ["https://rpc.example/key-123"]);
    await s.runner.pass();
    expect(s.lines.join("\n")).not.toContain("key-123");
    expect(s.lines.join("\n")).toContain("[hidden]");
  });
});

const errors = parseAbi(["error SignerNotAuthorized(address signer)", "error OverTradeLimit(uint256 amount, uint256 limit)"]);

describe("refusal decoding", () => {
  test("names a revert and maps it to a refusal code", () => {
    const named = decodeRevert(encodeErrorResult({ abi: errors, errorName: "SignerNotAuthorized", args: [STRANGER] }));
    expect(named).toEqual({ name: "SignerNotAuthorized", args: [STRANGER] });
    expect(refusalOf(named, null)).toMatchObject({ code: "signer_not_authorized", revert: `SignerNotAuthorized(${STRANGER})` });
  });
  test("an unrecognised or empty revert becomes unknown, never a guess", () => {
    expect(decodeRevert("0x")).toBeNull();
    expect(decodeRevert("0xdeadbeef")).toBeNull();
    expect(refusalOf(null, null).code).toBe("unknown");
  });
  test("recognises the calls a treasury refuses by selector", () => {
    expect(callOf(toFunctionSelector("transfer(address,uint256)"))).toBe("transfer");
    expect(callOf(toFunctionSelector("approve(address,uint256)"))).toBe("approve");
    expect(callOf(toFunctionSelector("trade(address,bool,uint256,uint256)"))).toBe("trade");
    expect(callOf("0x12345678")).toBe("other");
  });
  test("reads the recipient and amount of a transfer and the asset and side of a trade", () => {
    const transfer = encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [OWNER, 5n]);
    expect(decodeCallArguments("transfer", transfer)).toEqual({ to: OWNER, amount: 5n, asset: null, buy: null });
    const trade = encodeAbiParameters([{ type: "address" }, { type: "bool" }, { type: "uint256" }, { type: "uint256" }], [TOKEN, true, 7n, 1n]);
    expect(decodeCallArguments("trade", trade)).toEqual({ to: null, amount: 7n, asset: TOKEN, buy: true });
    expect(decodeCallArguments("transfer", "0x")).toEqual({ to: null, amount: null, asset: null, buy: null });
  });
  test("reads who signed and what was asked from a relayed request, and nothing from other input", () => {
    const params = encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [OWNER, 5n]);
    expect(decodeMetaCall(metaCall(params))).toEqual({ signer: STRANGER, target: TOKEN, selector: toFunctionSelector("transfer(address,uint256)"), params });
    expect(decodeMetaCall("0x12345678")).toBeNull();
  });
});

function metaCall(params: Hex): Hex {
  const zero = "0x0000000000000000000000000000000000000000";
  const meta = {
    txRecord: {
      txId: 0n,
      releaseTime: 0n,
      status: 0,
      params: { requester: STRANGER, target: TOKEN, value: 0n, gasLimit: 0n, operationType: ("0x" + "00".repeat(32)) as Hex, executionSelector: toFunctionSelector("transfer(address,uint256)"), executionParams: params },
      message: ("0x" + "00".repeat(32)) as Hex,
      resultHash: ("0x" + "00".repeat(32)) as Hex,
      payment: { recipient: zero as Address, nativeTokenAmount: 0n, erc20TokenAddress: zero as Address, erc20TokenAmount: 0n },
    },
    params: { chainId: 11155111n, nonce: 0n, handlerContract: zero as Address, handlerSelector: "0x00000000" as Hex, action: 0, deadline: 0n, maxGasPrice: 0n, signer: STRANGER },
    message: ("0x" + "00".repeat(32)) as Hex,
    signature: "0x" as Hex,
    data: "0x" as Hex,
  };
  return encodeFunctionData({ abi: basicAccountAbi as Abi, functionName: "requestAndApproveExecution", args: [meta] });
}

describe("Indexer treasury refusals", () => {
  const REVERT_BLOCK = 103n;
  const hash = ("0x" + "ab".repeat(32)) as Hex;
  const deployments = parseDeployments({ governed: { treasuries: { "ai-bull": { account: TREASURY, owner: OWNER } } }, ens: { contracts: {}, names: {}, transactions: [{ block: "101" }] } });

  function fakeChain(replays: Array<Hex | null>): Chain & { replayed: number } {
    const input = metaCall(encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [OWNER, 5n * 10n ** 18n]));
    const chain = {
      replayed: 0,
      blockNumber: async () => 105n,
      time: async (n: bigint) => 1_796_000_000 + Number(n),
      block: async (n: bigint) => ({ number: n, timestamp: 1_796_000_000 + Number(n), transactions: n === REVERT_BLOCK ? [{ hash, from: STRANGER, to: TREASURY, input, blockNumber: n }] : [] }) as never,
      logs: async () => [],
      read: async (call: { functionName: string }) => {
        if (call.functionName === "decimals") return 18;
        if (call.functionName === "symbol") return "tTOKEN";
        if (call.functionName === "name") return "Test token";
        throw new Error("not readable in this test");
      },
      receipt: async () => ({ status: "reverted", blockNumber: REVERT_BLOCK, logs: [] }) as never,
      transaction: async () => ({ from: STRANGER, to: TREASURY, input, blockNumber: REVERT_BLOCK }),
      replay: async () => replays[Math.min(chain.replayed++, replays.length - 1)] ?? null,
      records: async () => {
        throw new Error("no ENS in this test");
      },
    };
    return chain as never;
  }

  test("finds a call that reverted outside the account, names the revert and publishes it once", async () => {
    const revert = encodeErrorResult({ abi: errors, errorName: "SignerNotAuthorized", args: [STRANGER] });
    const chain = fakeChain([null, revert]);
    const store = new MemoryMarketStore();
    const bus = new RingEventBus();
    const indexer = new Indexer({ chain, deployments, store, bus, clock: new ManualClock() });
    await indexer.tick();
    const [refusal] = await store.refusals("ai-bull.vouchmarket.eth");
    expect(refusal).toMatchObject({
      id: hash + ":0",
      agent: "ai-bull.vouchmarket.eth",
      treasury: TREASURY,
      signer: STRANGER,
      call: "transfer",
      target: TOKEN,
      to: OWNER,
      amount: "5",
      outcome: "reverted",
      refusal: { code: "signer_not_authorized" },
      tx: { hash, block: 103 },
    });
    expect(chain.replayed).toBe(2);
    const events = bus.since(0).filter((e) => e.type === "treasury_refused");
    expect(events).toHaveLength(1);
    await indexer.tick();
    expect(await store.refusals("ai-bull.vouchmarket.eth")).toHaveLength(1);
    expect(bus.since(0).filter((e) => e.type === "treasury_refused")).toHaveLength(1);
  });

  test("a revert it cannot name is kept with the code unknown", async () => {
    const store = new MemoryMarketStore();
    await new Indexer({ chain: fakeChain([null]), deployments, store, bus: new RingEventBus(), clock: new ManualClock() }).tick();
    expect((await store.refusals("ai-bull.vouchmarket.eth"))[0]?.refusal.code).toBe("unknown");
  });

  test("a chain that cannot be read makes the pass throw, and the next pass starts again", async () => {
    const chain = fakeChain([null]);
    let down = true;
    const inner = chain.block;
    chain.block = async (n) => {
      if (down) throw new Error("rpc down");
      return inner(n);
    };
    const store = new MemoryMarketStore();
    const indexer = new Indexer({ chain, deployments, store, bus: new RingEventBus(), clock: new ManualClock() });
    await expect(indexer.tick()).rejects.toThrow("rpc down");
    down = false;
    await indexer.tick();
    expect(await store.refusals("ai-bull.vouchmarket.eth")).toHaveLength(1);
  });
});

describe("the dashboard's server key", () => {
  const KEY = "k".repeat(40);
  test("a request carrying the key skips the rate limiter, and the limit still holds for every other request", async () => {
    const t = startTestServer({ webKey: KEY, rateLimit: { ratePerSecond: 20, burst: 1 } });
    expect((await t.get("/v1/health")).status).toBe(200);
    expect((await t.get("/v1/health")).status).toBe(429);
    for (let i = 0; i < 5; i++) expect((await t.get("/v1/health", { "X-Vouch-Web-Key": KEY })).status).toBe(200);
    expect((await t.get("/v1/health", { "X-Vouch-Web-Key": "x".repeat(40) })).status).toBe(429);
    expect((await t.get("/v1/health", { "X-Vouch-Web-Key": KEY.slice(1) })).status).toBe(429);
    expect((await t.get("/v1/health")).status).toBe(429);
    t.stop();
  });
  test("the key exempts reads only: a write carrying it still counts against the limit", async () => {
    const t = startTestServer({ webKey: KEY, rateLimit: { ratePerSecond: 20, burst: 1 } });
    expect((await t.post("/v1/agents/ai-bull/quote", {}, { "X-Vouch-Web-Key": KEY })).status).not.toBe(429);
    expect((await t.post("/v1/agents/ai-bull/quote", {}, { "X-Vouch-Web-Key": KEY })).status).toBe(429);
    expect((await t.get("/v1/health", { "X-Vouch-Web-Key": KEY })).status).toBe(200);
    t.stop();
  });
  test("without a configured key the header changes nothing", async () => {
    const t = startTestServer({ rateLimit: { ratePerSecond: 20, burst: 1 } });
    expect((await t.get("/v1/health", { "X-Vouch-Web-Key": KEY })).status).toBe(200);
    expect((await t.get("/v1/health", { "X-Vouch-Web-Key": KEY })).status).toBe(429);
    t.stop();
  });
  test("API_WEB_KEY is optional, trimmed, and refused when shorter than 32 characters", () => {
    expect(loadConfig({}).webKey).toBeUndefined();
    expect(loadConfig({ API_WEB_KEY: ` ${KEY} ` }).webKey).toBe(KEY);
    expect(() => loadConfig({ API_WEB_KEY: "short" })).toThrow(/at least 32/);
  });
});
