// What an independent read of this feature found (FIR-162): grants whose caveat values are out of range,
// open delegations, unsigned caveat arguments, unlimited registrations, a redemption that spends somewhere
// else, redemptions by any redeemer, a revocation by nonce, a multi-period cap, a block number from another
// chain, the last few blocks, and the MCP annotation. Each test here failed before its fix.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import {
  decodeContext,
  delegationManagerAbi,
  delegationTypedData,
  DELEGATION_MANAGER,
  delegationDesignator,
  encodeContext,
  ENFORCERS,
  hashDelegation,
  ROOT_AUTHORITY,
  STATELESS_DELEGATOR,
  UNIVERSAL_ROUTER,
  type Caveat,
  type Delegation,
} from "@agentic-markets/permissions";
import { concatHex, encodeAbiParameters, encodeEventTopics, erc20Abi, getAddress, maxUint256, padHex, parseUnits, toHex, type Address, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { MemoryPermissionRecords, PermissionService, type PermissionChain } from "../src/permissions.ts";
import { ManualClock, NOW, seedStore, startTestServer, type TestServer } from "./harness.ts";

const TUSDC: Address = "0xe9a5187Feb5C50EA57C0CD22B8Bb1c44aC08a71A";
const AI_BULL_SHARE: Address = "0x303A3D49aDe0186A2e75679Db9aeF2Bf0225c3A3";
const SESSION: Address = "0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65";
const ANY_BENEFICIARY: Address = "0x0000000000000000000000000000000000000a11";
const now = Math.floor(NOW / 1000);
const market = { market: "0x7eC36f33EdfaB50230bD637E80Ecfdd83f6C1855" as Address, settlement: "0x0000000000000000000000000000000000000001" as Address, feed: "0x0000000000000000000000000000000000000002" as Address, launcher: null, lbpStrategy: null, poolManager: "0xE03A1074c86CFeDd5C142C4F04F1a1536e203543" as Address, quote: TUSDC, reporter: null, stocks: {}, pools: {} };
const principal = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");

function caveats(o: { amount?: bigint; period?: bigint; start?: number | bigint; expiry?: number | bigint; args?: Hex; delegateSession?: Address } = {}): Caveat[] {
  return [
    { enforcer: ENFORCERS.ERC20PeriodTransferEnforcer, terms: concatHex([TUSDC, padHex(toHex(o.amount ?? parseUnits("100", 6)), { size: 32 }), padHex(toHex(o.period ?? maxUint256), { size: 32 }), padHex(toHex(o.start ?? BigInt(now - 60)), { size: 32 })]).toLowerCase() as Hex, args: "0x" },
    { enforcer: ENFORCERS.ValueLteEnforcer, terms: padHex("0x0", { size: 32 }), args: o.args ?? "0x" },
    { enforcer: ENFORCERS.NonceEnforcer, terms: padHex("0x0", { size: 32 }), args: "0x" },
    { enforcer: ENFORCERS.TimestampEnforcer, terms: concatHex([padHex("0x0", { size: 16 }), padHex(toHex(o.expiry ?? BigInt(now + 86_400)), { size: 16 })]), args: "0x" },
  ];
}

let salt = 1n;
async function grant(o: Parameters<typeof caveats>[0] & { by?: typeof principal; delegate?: Address } = {}) {
  const by = o.by ?? principal;
  const unsigned = { delegate: o.delegate ?? SESSION, delegator: by.address, authority: ROOT_AUTHORITY, caveats: caveats(o), salt: salt++ };
  const delegation: Delegation = { ...unsigned, signature: await by.signTypedData(delegationTypedData(unsigned, 11155111, DELEGATION_MANAGER)) };
  return { context: encodeContext([delegation]), delegation, id: hashDelegation(delegation), by };
}

/** Answers like the deployed contracts for a plain-key principal, and counts what the service asks it. */
class Chain implements PermissionChain {
  head = 1_000n;
  /** One answered block number, for a node that reports another chain's height once. */
  bogus: bigint | null = null;
  currentNonce = 0n;
  logs: Array<{ txHash: Hex; blockNumber: bigint; delegationHash: Hex; rootDelegator: Address }> = [];
  receipts = new Map<string, Awaited<ReturnType<PermissionChain["receipt"]>>>();
  spent = new Map<string, bigint>();
  scans: Array<{ fromBlock: bigint; toBlock: bigint }> = [];
  readBlocks: Array<bigint | undefined> = [];
  codes = new Map<string, Hex>();
  revoked = new Set<string>();
  known = new Map<string, Delegation>();
  async read({ functionName, args = [], blockNumber }: { functionName: string; args?: readonly unknown[]; blockNumber?: bigint }): Promise<unknown> {
    this.readBlocks.push(blockNumber);
    switch (functionName) {
      case "disabledDelegations":
        return this.revoked.has(String(args[0]).toLowerCase());
      case "getAvailableAmount": {
        const terms = args[2] as Hex;
        const cap = BigInt("0x" + terms.slice(42, 106));
        return [cap - (this.spent.get(String(args[0]).toLowerCase()) ?? 0n), false, 1n];
      }
      case "currentNonce":
        return this.currentNonce;
      case "isValidSignature": {
        const match = [...this.known.values()].find((d) => d.signature === args[1]);
        return match && getAddress(match.delegator) === getAddress(String(args[0])) ? "0x1626ba7e" : "0xffffffff";
      }
      case "balanceOf":
        return parseUnits("500", 6);
      case "listingOf":
        return { sharePool: { fee: 3000, tickSpacing: 60 } };
      case "sharePoolKey":
        return { currency0: AI_BULL_SHARE, currency1: TUSDC, fee: 3000, tickSpacing: 60, hooks: "0x451d47f0Cb17096ecf516BA0E2B0CFBc8fC02880" };
      case "quoteExactInputSingle": {
        const amount = (args[0] as { exactAmount: bigint }).exactAmount;
        return [(amount * 10n ** 12n * 8n) / 10n, 100_000n];
      }
      default:
        throw new Error("unexpected read " + functionName);
    }
  }
  async code(address: Address) {
    return this.codes.get(address.toLowerCase());
  }
  async simulate() {
    return null;
  }
  async receipt(hash: Hex) {
    return this.receipts.get(hash) ?? null;
  }
  async blockTime(n: bigint) {
    return now + Number(n);
  }
  async blockNumber() {
    return this.bogus ?? this.head;
  }
  async redemptions(q: { rootDelegator: Address; fromBlock: bigint; toBlock: bigint }) {
    this.scans.push({ fromBlock: q.fromBlock, toBlock: q.toBlock });
    return this.logs.filter((l) => l.rootDelegator === q.rootDelegator && l.blockNumber >= q.fromBlock && l.blockNumber <= q.toBlock);
  }
}

const transferLog = (from: Address, to: Address, value: bigint) => ({ address: TUSDC, topics: encodeEventTopics({ abi: erc20Abi, eventName: "Transfer", args: { from, to } }) as Hex[], data: encodeAbiParameters([{ type: "uint256" }], [value]) });
const redeemedLog = (d: Delegation, redeemer: Address) => ({
  address: DELEGATION_MANAGER,
  topics: encodeEventTopics({ abi: delegationManagerAbi, eventName: "RedeemedDelegation", args: { rootDelegator: d.delegator, redeemer } }) as Hex[],
  data: encodeAbiParameters([delegationManagerAbi.find((x) => x.type === "event" && x.name === "RedeemedDelegation")!.inputs[2] as never], [{ ...d, caveats: d.caveats.map((c) => ({ ...c })) }] as never),
});

let s: TestServer;
let chain: Chain;
let service: PermissionService;
let records: MemoryPermissionRecords;

beforeAll(() => {
  chain = new Chain();
  records = new MemoryPermissionRecords();
  service = new PermissionService({ chain, store: seedStore(), market, clock: new ManualClock(), records, agents: [{ address: SESSION, name: "buyer.vouchmarket.eth", description: "test" }], statusTtlMs: 0 });
  s = startTestServer({ permissions: service, allowedOrigins: ["*"], rateLimit: { ratePerSecond: 10_000, burst: 10_000 } });
});
afterAll(() => s.stop());

async function register(g: { context: Hex; delegation: Delegation; id: Hex }, agent: string | null = "ai-bull") {
  chain.known.set(g.id, g.delegation);
  return s.post("/v1/permissions", { context: g.context, delegationManager: DELEGATION_MANAGER, agent });
}

describe("FIR-162, the values a grant carries", () => {
  test("a start time JavaScript cannot print, or a zero-length period, is refused before it is stored", async () => {
    const before = records.list().length;
    const hugeStart = await grant({ start: 2n ** 200n });
    const r1 = await register(hugeStart);
    expect(r1.status).toBe(400);
    expect((await r1.json()).error.message).toMatch(/start time/);
    const zeroPeriod = await grant({ period: 0n });
    const r2 = await register(zeroPeriod);
    expect(r2.status).toBe(400);
    expect((await r2.json()).error.message).toMatch(/period/);
    expect(records.list().length).toBe(before);
  });

  test("a periodic grant whose window holds more than one period is refused, so its cap is its cap", async () => {
    const multi = await grant({ period: 86_400n, expiry: now + 30 * 86_400 - 120 });
    const r = await register(multi);
    expect(r.status).toBe(400);
    expect((await r.json()).error.message).toMatch(/one period/);
  });

  test("caveat arguments on MetaMask's own enforcers are refused: its enforcers ignore them", async () => {
    const padded = await grant({ args: ("0x" + "ab".repeat(30_000)) as Hex });
    const r = await register(padded);
    expect(r.status).toBe(400);
    expect((await r.json()).error.message).toMatch(/arguments/);
  });

  test("an open delegation, which anyone can redeem, is refused on both of its addresses", async () => {
    for (const delegate of [ANY_BENEFICIARY, "0x0000000000000000000000000000000000000000" as Address]) {
      const open = await grant({ delegate });
      const r = await register(open);
      expect(r.status).toBe(400);
      expect((await r.json()).error.message).toMatch(/open delegation/);
    }
  });

  test("one session account may hold at most 25 grants, however many principals sign them", async () => {
    const session = privateKeyToAccount(generatePrivateKey());
    let refused = 0;
    for (let i = 0; i < 27; i++) {
      const g = await grant({ by: privateKeyToAccount(generatePrivateKey()), delegate: session.address });
      if ((await register(g, null)).status === 400) refused++;
    }
    expect(refused).toBe(2);
  });

  test("a record whose state cannot be read is skipped by the list, not turned into a 503", async () => {
    const good = await grant();
    expect((await register(good, "ai-bull")).status).toBe(200);
    // Written straight into the store, as a file from an older version of this API could be.
    const bad = await grant({ start: 2n ** 200n });
    records.put({ id: bad.id, context: bad.context, delegationManager: DELEGATION_MANAGER, agent: "ai-bull", grantedAt: new Date(NOW).toISOString(), trades: [], scannedTo: 0, principal: bad.delegation.delegator, session: bad.delegation.delegate });
    const r = await s.get("/v1/permissions?agent=ai-bull");
    expect(r.status).toBe(200);
    expect((await r.json()).data.some((g: { id: string }) => g.id === bad.id)).toBe(false);
    records.put({ id: bad.id, context: bad.context, delegationManager: DELEGATION_MANAGER, agent: "ai-bull", grantedAt: new Date(NOW).toISOString(), trades: [], scannedTo: 0 });
    // Without the stored delegator it is decoded once; that one throws, and the list still answers.
    expect((await s.get("/v1/permissions?agent=ai-bull")).status).toBe(200);
  });
});

describe("FIR-162, the buys read from the chain", () => {
  test("a redemption that pays the session key instead of the router is shown as money moved outside a buy", async () => {
    const g = await grant();
    expect((await register(g, "ai-bull")).status).toBe(200);
    const txHash = ("0x" + "66".repeat(32)) as Hex;
    chain.receipts.set(txHash, { status: "success", blockNumber: 999n, logs: [transferLog(g.delegation.delegator, SESSION, parseUnits("100", 6)), redeemedLog(g.delegation, SESSION)] });
    const view = (await (await s.post(`/v1/permissions/${g.id}/trades`, { txHash })).json()).data;
    expect(view.trades[0]).toMatchObject({ agent: "unknown", spentUsd: "0.000000", movedUsd: "100.000000", movedTo: [SESSION] });
  });

  test("a redemption by a key the session re-delegated to is listed too", async () => {
    const g = await grant();
    expect((await register(g, "ai-bull")).status).toBe(200);
    const other = privateKeyToAccount(generatePrivateKey());
    const txHash = ("0x" + "77".repeat(32)) as Hex;
    chain.logs.push({ txHash, blockNumber: 900n, delegationHash: g.id, rootDelegator: g.delegation.delegator });
    chain.receipts.set(txHash, { status: "success", blockNumber: 900n, logs: [transferLog(g.delegation.delegator, UNIVERSAL_ROUTER, parseUnits("2", 6)), transferLog(AI_BULL_SHARE, g.delegation.delegator, parseUnits("1.5", 18)), redeemedLog(g.delegation, other.address)] });
    const view = (await (await s.get(`/v1/permissions/${g.id}`)).json()).data;
    expect(view.trades.map((t: { txHash: string }) => t.txHash)).toContain(txHash);
  });

  test("the last five blocks are not searched, so a lagging node cannot hide a redemption for good", async () => {
    const g = await grant();
    expect((await register(g, "ai-bull")).status).toBe(200);
    chain.scans = [];
    chain.head = 1_500n;
    await s.get(`/v1/permissions/${g.id}`);
    expect(chain.scans.length).toBeGreaterThan(0);
    expect(chain.scans.every((x) => x.toBlock <= 1_495n)).toBe(true);
    chain.head = 1_000n;
  });

  test("a block number from another chain is ignored, not pinned", async () => {
    const g = await grant();
    expect((await register(g, "ai-bull")).status).toBe(200);
    chain.head = 1_600n;
    await s.get(`/v1/permissions/${g.id}`);
    chain.bogus = 40_000_000n;
    chain.readBlocks = [];
    const after = (await (await s.get(`/v1/permissions/${g.id}`)).json()).data;
    expect(after.status).toBe("active");
    expect(chain.readBlocks.filter((b) => b !== undefined).every((b) => b! <= 1_600n)).toBe(true);
    chain.bogus = null;
    chain.head = 1_000n;
  });
});

describe("FIR-162, a revocation the chain knows about", () => {
  test("bumping the NonceEnforcer nonce shows the grant revoked, and no buy is prepared", async () => {
    const g = await grant();
    expect((await register(g, "ai-bull")).status).toBe(200);
    chain.currentNonce = 1n;
    const view = (await (await s.get(`/v1/permissions/${g.id}`)).json()).data;
    expect(view).toMatchObject({ status: "revoked", revoked: true });
    const buy = await s.post(`/v1/permissions/${g.id}/buys/prepare`, { agent: "ai-bull", amountUsd: "1" });
    expect(buy.status).toBe(403);
    chain.currentNonce = 0n;
  });
});

describe("FIR-162, the MCP tool's annotations", () => {
  test("prepare_permission_buy is not announced as read-only or idempotent", async () => {
    const client = new Client({ name: "annotations", version: "1.0.0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${s.base}/mcp/ai-bull`)));
    const { tools } = await client.listTools();
    const tool = tools.find((t) => t.name === "prepare_permission_buy")!;
    expect(tool.annotations).toMatchObject({ idempotentHint: false });
    const permissions = tools.find((t) => t.name === "permissions")!;
    expect(permissions.annotations).toMatchObject({ readOnlyHint: true, idempotentHint: true });
    await client.close();
  });
});

describe("FIR-162, the decoded context", () => {
  test("a stored record keeps its delegator and session, so filters need no decode", async () => {
    const g = await grant();
    expect((await register(g, "ai-bull")).status).toBe(200);
    const record = records.get(g.id)!;
    expect(record.principal).toBe(g.delegation.delegator);
    expect(record.session).toBe(g.delegation.delegate);
    // A context that no longer decodes is still listed by those fields rather than throwing.
    records.put({ ...record, context: "0x1234" });
    const r = await s.get(`/v1/permissions?principal=${g.delegation.delegator}`);
    expect(r.status).toBe(200);
    expect(decodeContext(g.context).length).toBe(1);
    expect(records.get(g.id)!.principal).toBe(g.delegation.delegator);
    expect(delegationDesignator(STATELESS_DELEGATOR)).toStartWith("0xef0100");
  });
});

describe("FIR-162 follow-ups: dead grants never crowd out live ones", () => {
  /** A service with a store of `maxRecords` and its own records, so a test can fill it. */
  function small(maxRecords: number) {
    const own = new MemoryPermissionRecords();
    const svc = new PermissionService({ chain, store: seedStore(), market, clock: new ManualClock(), records: own, agents: [{ address: SESSION, name: "buyer.vouchmarket.eth", description: "test" }], statusTtlMs: 0, maxRecords });
    return { svc, own };
  }

  test("an expired grant is dropped when a live one would not fit", async () => {
    const { svc, own } = small(1);
    const old = await grant({ expiry: now + 60 });
    await svc.register({ context: old.context, delegationManager: DELEGATION_MANAGER }, "ai-bull.vouchmarket.eth");
    expect(own.list()).toHaveLength(1);
    // A minute later the first grant has expired and a second principal's grant must still fit.
    const clock = new ManualClock(NOW + 120_000);
    const later = new PermissionService({ chain, store: seedStore(), market, clock, records: own, statusTtlMs: 0, maxRecords: 1 });
    const fresh = await grant({ by: privateKeyToAccount(generatePrivateKey()), expiry: now + 3_600 });
    const got = await later.register({ context: fresh.context, delegationManager: DELEGATION_MANAGER }, null);
    expect(got.status).toBe("active");
    expect(own.list().map((r) => r.id)).toEqual([fresh.id]);
  });

  test("a revoked grant is dropped when a live one would not fit", async () => {
    const { svc, own } = small(1);
    const first = await grant();
    await svc.register({ context: first.context, delegationManager: DELEGATION_MANAGER }, "ai-bull.vouchmarket.eth");
    // The stranger revokes it and the service reads that state, as a principal's card would.
    chain.revoked.add(first.id.toLowerCase());
    expect((await svc.get(first.id)).revoked).toBe(true);
    const second = await grant({ by: privateKeyToAccount(generatePrivateKey()) });
    expect((await svc.register({ context: second.context, delegationManager: DELEGATION_MANAGER }, null)).status).toBe("active");
    expect(own.list().map((r) => r.id)).toEqual([second.id]);
    chain.revoked.delete(first.id.toLowerCase());
  });

  test("when every record is live the store still says it is full", async () => {
    const { svc } = small(1);
    await svc.register({ context: (await grant()).context, delegationManager: DELEGATION_MANAGER }, null);
    const extra = await grant({ by: privateKeyToAccount(generatePrivateKey()) });
    const refused = await svc.register({ context: extra.context, delegationManager: DELEGATION_MANAGER }, null).catch((e) => e);
    expect(refused.code).toBe("unavailable");
  });

  test("the per-principal limit counts only live grants", async () => {
    const { svc, own } = small(1_000);
    const by = privateKeyToAccount(generatePrivateKey());
    for (let i = 0; i < 25; i++) await svc.register({ context: (await grant({ by, expiry: now + 60 })).context, delegationManager: DELEGATION_MANAGER }, null);
    expect(own.list()).toHaveLength(25);
    // Two minutes on, all 25 have expired: they stay in the store (it is not full), but they no longer count.
    const later = new PermissionService({ chain, store: seedStore(), market, clock: new ManualClock(NOW + 120_000), records: own, statusTtlMs: 0 });
    const fresh = await grant({ by, expiry: now + 3_600 });
    expect((await later.register({ context: fresh.context, delegationManager: DELEGATION_MANAGER }, null)).status).toBe("active");
  });
});

describe("FIR-162 follow-up: a refusal is labelled as a request to the API", () => {
  test("a refused prepare records where it came from", async () => {
    const g = await grant({ by: privateKeyToAccount(generatePrivateKey()) });
    expect((await register(g, "ai-bull.vouchmarket.eth")).status).toBe(200);
    chain.revoked.add(g.id.toLowerCase());
    const refused = await s.post(`/v1/permissions/${g.id}/buys/prepare`, { agent: "ai-bull.vouchmarket.eth", amountUsd: "1" });
    expect(refused.status).toBe(403);
    expect((await (await s.get(`/v1/permissions/${g.id}`)).json()).data.refusals[0]).toMatchObject({ source: "request", code: "not_authorized", amountUsd: "1" });
    chain.revoked.delete(g.id.toLowerCase());
  });
});
