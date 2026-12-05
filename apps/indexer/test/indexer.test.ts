import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { marketEvents } from "@agentic-markets/api/abi";
import { alchemySepolia, indexerPollingInterval, indexerRpc, indexerRpcEndpoints, indexerStartBlock, PUBLIC_SEPOLIA } from "../src/env.ts";
import { loadDeployments, registriesOf } from "../src/deployments.ts";
import { readNav, swapEvent } from "../src/nav.ts";
import { replayRevert } from "../src/replay.ts";
import { endpoint, hideUrls, isTransient, RollingLimit, spillover } from "../src/rpc.ts";
import { createPublicClient, createTransport, http, HttpRequestError, RpcRequestError, type EIP1193RequestFn, type Transport } from "viem";

const root = join(import.meta.dir, "../../..");
const deployments = loadDeployments({});

describe("the indexer's RPC", () => {
  test("is the public Sepolia nodes at 10 requests a second each, then Alchemy's Sepolia endpoint capped at 10", () => {
    expect(indexerRpcEndpoints({ ALCHEMY_API_KEY: "k3y" })).toEqual([
      ...PUBLIC_SEPOLIA.map((url) => ({ url, requestsPerSecond: 10 })),
      { url: alchemySepolia("k3y"), requestsPerSecond: 10 },
    ]);
    expect(PUBLIC_SEPOLIA).toEqual(["https://sepolia.gateway.tenderly.co", "https://rpc.sepolia.ethpandaops.io"]);
    expect(alchemySepolia("k3y")).toBe("https://eth-sepolia.g.alchemy.com/v2/k3y");
    expect(indexerRpcEndpoints({}).map((e) => e.url)).toEqual(PUBLIC_SEPOLIA);
  });

  test("PONDER_RPC_URLS replaces the public nodes, in order, PONDER_ALCHEMY_RPS moves Alchemy's cap and PONDER_ALCHEMY_FIRST=1 tries it first", () => {
    const env = { ALCHEMY_API_KEY: " k3y ", PONDER_ALCHEMY_RPS: "5", PONDER_RPC_URLS: "https://a.example, https://b.example" };
    expect(indexerRpcEndpoints(env).map((e) => [e.url, e.requestsPerSecond])).toEqual([
      ["https://a.example", 10],
      ["https://b.example", 10],
      [alchemySepolia("k3y"), 5],
    ]);
    expect(indexerRpcEndpoints({ ...env, PONDER_ALCHEMY_FIRST: "1" }).map((e) => e.url)).toEqual([alchemySepolia("k3y"), "https://a.example", "https://b.example"]);
    expect(indexerRpcEndpoints({ ...env, PONDER_ALCHEMY_FIRST: "0" }).map((e) => e.url)).toEqual(["https://a.example", "https://b.example", alchemySepolia("k3y")]);
    expect(() => indexerRpcEndpoints({ ALCHEMY_API_KEY: "k", PONDER_ALCHEMY_RPS: "0" })).toThrow("PONDER_ALCHEMY_RPS");
    expect(() => indexerRpcEndpoints({ PONDER_ALCHEMY_FIRST: "yes" })).toThrow("PONDER_ALCHEMY_FIRST");
  });

  test("polls for new blocks every 6 s unless told otherwise", () => {
    expect(indexerPollingInterval({})).toBe(6000);
    expect(indexerPollingInterval({ PONDER_POLLING_INTERVAL_MS: "12000" })).toBe(12000);
    expect(() => indexerPollingInterval({ PONDER_POLLING_INTERVAL_MS: "100" })).toThrow("PONDER_POLLING_INTERVAL_MS");
  });

  test("never sends an endpoint more than its cap in any second, against a real HTTP server", async () => {
    const hits: Array<{ url: string; at: number }> = [];
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(req) {
        const url = new URL(req.url).pathname;
        hits.push({ url, at: performance.now() });
        const body = (await req.json()) as { id: number };
        if (url === "/down") return new Response("Too Many Requests", { status: 429 });
        return Response.json({ jsonrpc: "2.0", id: body.id, result: "0x1" });
      },
    });
    try {
      const base = `http://127.0.0.1:${server.port}`;
      const transport = indexerRpc({ PONDER_RPC_URLS: `${base}/down,${base}/up` })({ retryCount: 0 } as never);
      const started = performance.now();
      const results = await Promise.all(Array.from({ length: 25 }, () => transport.request({ method: "eth_chainId" })));
      expect(results.every((r) => r === "0x1")).toBe(true);
      expect(hits.filter((h) => h.url === "/up")).toHaveLength(25);
      for (const url of ["/down", "/up"]) {
        const mine = hits.filter((h) => h.url === url).map((h) => h.at);
        for (let i = 10; i < mine.length; i++) expect(mine[i]! - mine[i - 10]!).toBeGreaterThanOrEqual(990);
      }
      expect(performance.now() - started).toBeGreaterThan(2000);
    } finally {
      server.stop(true);
    }
  });
});

describe("which failures count as transient, through viem's real HTTP transport", () => {
  const answers: Record<string, () => Response> = {
    "/429": () => new Response("Too Many Requests", { status: 429 }),
    "/503": () => new Response("unavailable", { status: 503 }),
    "/limit": () => Response.json({ jsonrpc: "2.0", id: 1, error: { code: -32005, message: "limit exceeded" } }),
    "/internal": () => Response.json({ jsonrpc: "2.0", id: 1, error: { code: -32603, message: "internal error" } }),
    "/range": () => Response.json({ jsonrpc: "2.0", id: 1, error: { code: -32600, message: "Under the Free tier plan, you can make eth_getLogs requests with up to a 10 block range." } }),
    "/revert": () => Response.json({ jsonrpc: "2.0", id: 1, error: { code: 3, message: "execution reverted", data: "0xdeadbeef" } }),
  };
  const errorFrom = async (path: string) => {
    const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (req) => answers[new URL(req.url).pathname]!() });
    try {
      await http(`http://127.0.0.1:${server.port}${path}`, { retryCount: 0 })({ retryCount: 0 } as never).request({ method: "eth_getLogs" });
      throw new Error("no error");
    } catch (error) {
      return error;
    } finally {
      server.stop(true);
    }
  };

  test("throttling, an outage and a node's internal error are transient, even wrapped by viem", async () => {
    for (const path of ["/429", "/503", "/limit", "/internal"]) expect([path, isTransient(await errorFrom(path))]).toEqual([path, true]);
  });

  test("a refused span and a revert are not", async () => {
    for (const path of ["/range", "/revert"]) expect([path, isTransient(await errorFrom(path))]).toEqual([path, false]);
  });
});

describe("spilling over down the endpoint list (here Alchemy first, as with PONDER_ALCHEMY_FIRST=1)", () => {
  const fake = (name: string, answers: Array<unknown>, calls: string[]): Transport => () =>
    createTransport({ key: name, name, type: name, retryCount: 0, request: (async () => {
      calls.push(name);
      const a = answers.length > 1 ? answers.shift() : answers[0];
      if (a instanceof Error) throw a;
      return a;
    }) as EIP1193RequestFn });
  const throttled = () => new HttpRequestError({ url: "https://rpc.example", status: 429, details: "Too Many Requests" });
  const at = (perSecond: number, clock = { t: 0 }) => new RollingLimit(perSecond, () => clock.t);

  test("sends everything to Alchemy up to its cap and only the overflow to the public node", async () => {
    const calls: string[] = [];
    const clock = { t: 0 };
    const t = spillover([{ transport: fake("alchemy", ["0xa"], calls), limit: at(10, clock) }, { transport: fake("public", ["0xb"], calls), limit: at(10, clock) }], { retries: 0, delayMs: 0 })({} as never);
    const answers = await Promise.all(Array.from({ length: 15 }, () => t.request({ method: "eth_getBlockByNumber" })));
    expect(answers.filter((a) => a === "0xa")).toHaveLength(10);
    expect(answers.filter((a) => a === "0xb")).toHaveLength(5);
    clock.t = 1000;
    expect(await t.request({ method: "eth_blockNumber" })).toBe("0xa");
  });

  test("moves a request Alchemy throttled to the public node, and goes back to Alchemy for the next", async () => {
    const calls: string[] = [];
    const t = spillover([{ transport: fake("alchemy", [throttled(), "0x2"], calls), limit: at(10) }, { transport: fake("public", ["0x1"], calls), limit: at(10) }], { retries: 0, delayMs: 0 })({} as never);
    expect(await t.request({ method: "eth_blockNumber" })).toBe("0x1");
    expect(await t.request({ method: "eth_blockNumber" })).toBe("0x2");
    expect(calls).toEqual(["alchemy", "public", "alchemy"]);
  });

  test("hands a revert straight back, without trying elsewhere", async () => {
    const calls: string[] = [];
    const revert = new RpcRequestError({ body: {}, url: "https://rpc.example", error: { code: 3, message: "execution reverted", data: "0xdeadbeef" } });
    const t = spillover([{ transport: fake("alchemy", [revert], calls), limit: at(10) }, { transport: fake("public", ["0x1"], calls), limit: at(10) }], { retries: 3, delayMs: 0 })({} as never);
    await expect(t.request({ method: "eth_call" })).rejects.toThrow("execution reverted");
    expect(calls).toEqual(["alchemy"]);
  });

  test("moves an eth_getLogs span one endpoint refuses to the next, and hands the refusal to Ponder only when every endpoint refuses", async () => {
    const range = () => new RpcRequestError({ body: {}, url: "https://rpc.example", error: { code: -32600, message: "Under the Free tier plan, you can make eth_getLogs requests with up to a 10 block range." } });
    const calls: string[] = [];
    const t = spillover([{ transport: fake("alchemy", [range()], calls), limit: at(10) }, { transport: fake("public", [["log"]], calls), limit: at(10) }], { retries: 3, delayMs: 0 })({} as never);
    expect(await t.request({ method: "eth_getLogs" })).toEqual(["log"]);
    expect(calls).toEqual(["alchemy", "public"]);

    const both: string[] = [];
    const waits: number[] = [];
    const refused = spillover([{ transport: fake("alchemy", [range()], both), limit: at(10) }, { transport: fake("public", [range()], both), limit: at(10) }], { retries: 3, delayMs: 1000, sleep: async (ms) => void waits.push(ms) })({} as never);
    await expect(refused.request({ method: "eth_getLogs" })).rejects.toThrow("10 block range");
    expect(both).toEqual(["alchemy", "public"]);
    expect(waits).toEqual([]);
  });

  test("a refused span beside a throttled endpoint backs off for the throttled one without asking the refusing one again", async () => {
    const range = new RpcRequestError({ body: {}, url: "https://rpc.example", error: { code: -32600, message: "block range too large" } });
    const calls: string[] = [];
    const waits: number[] = [];
    const t = spillover([{ transport: fake("public", [throttled(), throttled(), ["log"]], calls), limit: at(100) }, { transport: fake("alchemy", [range], calls), limit: at(100) }], { retries: 4, delayMs: 1000, sleep: async (ms) => void waits.push(ms) })({} as never);
    expect(await t.request({ method: "eth_getLogs" })).toEqual(["log"]);
    expect(calls).toEqual(["public", "alchemy", "public", "public"]);
    expect(waits).toEqual([1000, 2000]);
  });

  test("when every endpoint is throttled, backs off 1, 2, 4 and 8 seconds before giving up", async () => {
    const calls: string[] = [];
    const waits: number[] = [];
    const t = spillover([{ transport: fake("alchemy", [throttled()], calls), limit: at(100) }, { transport: fake("public", [throttled()], calls), limit: at(100) }], { retries: 4, delayMs: 1000, sleep: async (ms) => void waits.push(ms) })({} as never);
    await expect(t.request({ method: "eth_blockNumber" })).rejects.toThrow("HTTP request failed");
    expect(waits).toEqual([1000, 2000, 4000, 8000]);
    expect(calls).toHaveLength(10);
  });

  test("when every endpoint is at its cap, waits for the first free slot instead of exceeding it", async () => {
    const calls: string[] = [];
    const clock = { t: 0 };
    const waits: number[] = [];
    const t = spillover([{ transport: fake("alchemy", ["0xa"], calls), limit: at(1, clock) }], { retries: 0, delayMs: 0, sleep: async (ms) => { waits.push(ms); clock.t += ms; } })({} as never);
    await t.request({ method: "eth_blockNumber" });
    clock.t = 400;
    await t.request({ method: "eth_blockNumber" });
    expect(waits).toEqual([600]);
  });
});

describe("the indexer's start block", () => {
  test("is INDEXER_START_BLOCK when set, else the deployments' first block, as the API's indexer reads it", () => {
    expect(indexerStartBlock({}, 12_264_397n)).toBe(12_264_397);
    expect(indexerStartBlock({ INDEXER_START_BLOCK: "12270000" }, 12_264_397n)).toBe(12_270_000);
    expect(() => indexerStartBlock({ INDEXER_START_BLOCK: "soon" }, 1n)).toThrow("whole number");
    expect(() => indexerStartBlock({}, null)).toThrow("INDEXER_START_BLOCK");
  });
});

describe("ponder.config.ts", async () => {
  const config = (await import("../ponder.config.ts")).default as unknown as {
    chains: { sepolia: { id: number } };
    contracts: Record<string, { address: unknown; startBlock: number; abi: Array<{ name?: string }> }>;
    accounts: Record<string, { address: unknown; startBlock: number }>;
  };
  const market = deployments.market;
  const first = Number(deployments.firstBlock);

  test("indexes the deployed market contracts from the deployments' first block", () => {
    expect(config.chains.sepolia.id).toBe(11155111);
    expect(config.contracts["VouchMarket"]!.address).toBe(market.market);
    expect(config.contracts["CharterSettlement"]!.address).toBe(market.settlement);
    expect(config.contracts["VouchPriceFeed"]!.address).toBe(market.feed);
    expect(config.contracts["PoolManager"]!.address).toBe(market.poolManager);
    expect(config.contracts["Registry"]!.address).toEqual(registriesOf(deployments));
    for (const c of Object.values(config.contracts)) expect(c.startBlock).toBe(first);
    for (const a of Object.values(config.accounts)) expect(a.startBlock).toBe(first);
  });

  test("finds every listing's auction and treasury from the market's AgentListed event", () => {
    const agentListed = marketEvents.find((e) => e.name === "AgentListed")!;
    for (const [source, parameter] of [[config.contracts["Auction"]!, "auction"], [config.accounts["ListedTreasury"]!, "treasury"]] as const) {
      const found = source.address as { address: string; event: { name: string }; parameter: string };
      expect(found.address).toBe(market.market);
      expect(found.event).toBe(agentListed);
      expect(found.parameter).toBe(parameter);
    }
  });

  test("follows the calls sent to the deployments' own treasuries", () => {
    expect(config.accounts["Treasury"]!.address).toEqual(deployments.treasuries.map((t) => t.account));
  });
});

describe("Ponder, patched to keep reverted transactions (patches/ponder@0.18.9.patch)", async () => {
  const ponderDir = dirname(dirname(dirname(Bun.resolveSync("ponder", join(root, "apps/indexer")))));
  const version = (JSON.parse(readFileSync(join(ponderDir, "package.json"), "utf8")) as { version: string }).version;
  const { buildEvents } = (await import(join(ponderDir, "dist/esm/runtime/events.js"))) as { buildEvents: (input: Record<string, unknown>) => Array<{ transactionReceipt?: { status: string } }> };

  test("hands a reverted call to a treasury to its handler, beside a successful one", () => {
    const chainId = 11155111;
    const to = "0x00000000000000000000000000000000000000b2";
    const tx = (transactionIndex: number) => ({ blockNumber: 10, transactionIndex, hash: `0x${transactionIndex}`, from: "0x00000000000000000000000000000000000000a1", to });
    const events = buildEvents({
      eventCallbacks: [{ filter: { type: "transaction", chainId, fromAddress: undefined, toAddress: to, fromBlock: 0, toBlock: undefined, hasTransactionReceipt: true } }],
      blocks: [{ number: 10, timestamp: 1 }],
      logs: [],
      transactions: [tx(0), tx(1)],
      transactionReceipts: [{ blockNumber: 10, transactionIndex: 0, status: "success" }, { blockNumber: 10, transactionIndex: 1, status: "reverted" }],
      traces: [],
      childAddresses: new Map(),
      chainId,
    });
    expect(events.map((e) => e.transactionReceipt?.status)).toEqual(["success", "reverted"]);
  });

  test("is registered for the installed version, and both images copy it in before installing", () => {
    const patched = (JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { patchedDependencies: Record<string, string> }).patchedDependencies;
    expect(existsSync(join(root, patched[`ponder@${version}`]!))).toBe(true);
    for (const file of ["deploy/railway/Dockerfile", "deploy/railway/indexer/Dockerfile"]) {
      const text = readFileSync(join(root, file), "utf8");
      expect(text.indexOf("COPY patches patches")).toBeGreaterThan(-1);
      expect(text.indexOf("COPY patches patches")).toBeLessThan(text.indexOf("bun install"));
    }
  });
});

describe("replaying a reverted treasury call", () => {
  const call = { from: "0x00000000000000000000000000000000000000a1", to: "0x00000000000000000000000000000000000000b2", data: "0x1234", blockNumber: 100n } as const;

  test("reads the state of the block before the call", async () => {
    let asked: bigint | undefined;
    await replayRevert({ call: async (a) => void (asked = a.blockNumber) }, call);
    expect(asked).toBe(99n);
  });

  test("returns null when the replay does not revert, the revert data when it does, and 0x when it reverts bare", async () => {
    expect(await replayRevert({ call: async () => "0x" }, call)).toBeNull();
    const withData = Object.assign(new Error("reverted"), { walk: (fn: (x: unknown) => boolean) => [{ data: "0xdeadbeef" }].find(fn) });
    expect(await replayRevert({ call: async () => Promise.reject(withData) }, call)).toBe("0xdeadbeef");
    expect(await replayRevert({ call: async () => Promise.reject(new Error("execution reverted")) }, call)).toBe("0x");
  });
});

describe("a NAV sample", () => {
  const contracts = { market: "0x00000000000000000000000000000000000000e5", feed: "0x00000000000000000000000000000000000000e7", spy: "0x00000000000000000000000000000000000000f9" } as const;
  const a = { share: "0x00000000000000000000000000000000000000a5", poolId: `0x${"77".repeat(32)}` } as const;
  const b = { share: "0x00000000000000000000000000000000000000a6", poolId: `0x${"88".repeat(32)}` } as const;
  type Asked = { contracts: Array<{ address: string; functionName: string; args: readonly unknown[] }>; allowFailure: boolean; blockNumber: bigint; multicallAddress: string };

  test("reads every listing's NAV per share and pool slot0, and tSPY's feed price, in one multicall at the sampled block", async () => {
    const asked: Asked[] = [];
    const client = {
      multicall: async (q: Asked) => {
        asked.push(q);
        return q.contracts.map((c) =>
          c.functionName === "navPerShare" ? { status: "success" as const, result: c.args[0] === a.share ? 1_140_000n : 980_000n }
          : c.functionName === "getSlot0" ? { status: "success" as const, result: [c.args[0] === a.poolId ? 2n ** 96n : 2n ** 95n, 0, 0, 10_000] as const }
          : { status: "success" as const, result: { price: 680_000_000n, updatedAt: 1n, marketOpen: true, stale: false } },
        );
      },
    };
    expect(await readNav(client, contracts, [a, b], 12_270_000n)).toEqual([
      { navPerShare: 1_140_000n, sqrtPriceX96: 2n ** 96n, spyPrice: 680_000_000n },
      { navPerShare: 980_000n, sqrtPriceX96: 2n ** 95n, spyPrice: 680_000_000n },
    ]);
    expect(asked).toHaveLength(1);
    expect(asked[0]!.blockNumber).toBe(12_270_000n);
    expect(asked[0]!.allowFailure).toBe(true);
    expect(asked[0]!.multicallAddress).toBe("0xcA11bde05977b3631167028862bE2a173976CA11");
    expect(asked[0]!.contracts.map((c) => [c.address, c.functionName, c.args[0]])).toEqual([
      [contracts.market, "navPerShare", a.share],
      ["0xE1Dd9c3fA50EDB962E442f60DfBc432e24537E4C", "getSlot0", a.poolId],
      [contracts.market, "navPerShare", b.share],
      ["0xE1Dd9c3fA50EDB962E442f60DfBc432e24537E4C", "getSlot0", b.poolId],
      [contracts.feed, "priceOf", contracts.spy],
    ]);
  });

  test("keeps a sub-call that reverts as null, reads no tSPY price where the deployments have none, and makes no call with no listing", async () => {
    let calls = 0;
    const client = {
      multicall: async (q: Asked) => {
        calls++;
        return q.contracts.map((c) => (c.functionName === "navPerShare" ? { status: "failure" as const, error: new Error("execution reverted") } : { status: "success" as const, result: [0n, 0, 0, 0] as const }));
      },
    };
    expect(await readNav(client, { ...contracts, spy: null }, [a], 1n)).toEqual([{ navPerShare: null, sqrtPriceX96: 0n, spyPrice: null }]);
    expect(await readNav(client, contracts, [], 1n)).toEqual([]);
    expect(calls).toBe(1);
  });

  test("watches Uniswap v4's Swap, keyed by pool id, for the blocks a share pool's price moved", () => {
    expect(swapEvent.name).toBe("Swap");
    expect(swapEvent.inputs[0]).toEqual({ name: "id", type: "bytes32", indexed: true });
  });
});

describe("vouch-indexer on Railway", () => {
  const settings = JSON.parse(readFileSync(join(root, "deploy/railway/indexer/service.json"), "utf8")) as { workspaceId: string; service: string; instance: { dockerfilePath: string; healthcheckPath: string; numReplicas: number } };
  const dockerfile = readFileSync(join(root, settings.instance.dockerfilePath), "utf8");

  test("targets the owner's own workspace, with Ponder's readiness as the health check and one replica", () => {
    expect(settings.workspaceId).toBe("6d2963c5-6012-4b66-9a98-df59719c1ae4");
    expect(settings.service).toBe("vouch-indexer");
    expect(existsSync(join(root, settings.instance.dockerfilePath))).toBe(true);
    expect(settings.instance.healthcheckPath).toBe("/ready");
    expect(settings.instance.numReplicas).toBe(1);
  });

  test("indexes each deployment into its own schema and publishes it under the views schema the API reads", () => {
    expect(dockerfile).toContain("ponder start");
    expect(dockerfile).toContain("RAILWAY_DEPLOYMENT_ID");
    expect(dockerfile).toContain('--views-schema \\"${PONDER_VIEWS_SCHEMA:-vouch}\\"');
    expect(dockerfile).toContain("bun install --frozen-lockfile --production");
  });

  test("holds no keys", () => {
    expect(dockerfile).not.toMatch(/KEY|SECRET|TOKEN|\.env|RPC_URL=|postgres:\/\//);
    expect(JSON.stringify(settings)).not.toMatch(/KEY|SECRET|TOKEN|RPC_URL/i);
  });
});

describe("an endpoint's key never reaches an error the indexer logs", () => {
  const KEY = "k3yInThePath0123456789";
  const answers: Record<string, () => Response> = {
    "/revert": () => Response.json({ jsonrpc: "2.0", id: 1, error: { code: 3, message: "execution reverted", data: "0xdeadbeef" } }),
    "/429": () => new Response("Too Many Requests", { status: 429 }),
    "/range": () => Response.json({ jsonrpc: "2.0", id: 1, error: { code: -32600, message: "eth_getLogs is limited to a 10 block range" } }),
  };
  const everything = (error: unknown) => {
    const parts: string[] = [Bun.inspect(error), String(error)];
    for (let e = error as Record<string, unknown> | undefined, depth = 0; e && depth < 8; e = e["cause"] as typeof e, depth++) parts.push(...["message", "shortMessage", "details", "url", "stack"].map((k) => String(e![k] ?? "")), JSON.stringify(e["metaMessages"] ?? []));
    return parts.join("\n");
  };
  const failure = async (answer: string, method: string) => {
    const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => answers[answer]!() });
    try {
      const url = `http://127.0.0.1:${server.port}/v2/${KEY}`;
      await spillover([endpoint(url, 10)], { retries: 0, delayMs: 0 })({ retryCount: 0 } as never).request({ method, params: [] });
      throw new Error("no error");
    } catch (error) {
      return { error, origin: `http://127.0.0.1:${server.port}` };
    } finally {
      server.stop(true);
    }
  };

  test("a revert, a throttle and a refused span name the endpoint's origin, never the key in its path", async () => {
    for (const [answer, method] of [["/revert", "eth_call"], ["/429", "eth_blockNumber"], ["/range", "eth_getLogs"]] as const) {
      const { error, origin } = await failure(answer, method);
      const text = everything(error);
      expect([answer, text.includes(KEY)]).toEqual([answer, false]);
      expect([answer, text.includes(`${origin}/[hidden]`)]).toEqual([answer, true]);
    }
  });

  test("an error whose message will not take a write leaves it as it is instead of throwing", async () => {
    const url = `http://127.0.0.1:8545/v2/${KEY}`;
    const frozen = Object.freeze({ message: `boom ${url}` });
    const writable = { message: `caused by ${url}`, cause: frozen };
    expect(hideUrls(writable, [url])).toBe(writable);
    expect(writable.message).toBe("caused by http://127.0.0.1:8545/[hidden]");
    expect(frozen.message).toBe(`boom ${url}`);
  });

  test("the revert keeps its class and data, so a replay still reads the refusal", async () => {
    const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => answers["/revert"]!() });
    try {
      const client = createPublicClient({ transport: indexerRpc({ PONDER_RPC_URLS: `http://127.0.0.1:${server.port}/v2/${KEY}` }) });
      expect(await replayRevert(client as never, { from: "0x00000000000000000000000000000000000000a1", to: "0x00000000000000000000000000000000000000b2", data: "0x1234", blockNumber: 100n })).toBe("0xdeadbeef");
    } finally {
      server.stop(true);
    }
  });
});
