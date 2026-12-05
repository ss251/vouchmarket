// The /v1/permissions routes and the agent's MCP tools, over a stand-in chain that answers like
// MetaMask's DelegationManager, ERC20PeriodTransferEnforcer, VouchMarket and V4Quoter. The grants
// are real delegations signed with real keys; the fork test in packages/permissions runs the same
// flow against the deployed contracts.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import {
  decodeContext,
  delegationManagerAbi,
  delegationTypedData,
  DELEGATION_MANAGER,
  delegationDesignator,
  disableDelegationCalldata,
  encodeContext,
  ENFORCERS,
  hashDelegation,
  ROOT_AUTHORITY,
  smartAccountAbi,
  STATELESS_DELEGATOR,
  UNIVERSAL_ROUTER,
  type Caveat,
  type Delegation,
} from "@agentic-markets/permissions";
import { concatHex, decodeAbiParameters, decodeFunctionData, encodeAbiParameters, encodeErrorResult, encodeEventTopics, erc20Abi, getAddress, padHex, parseUnits, recoverTypedDataAddress, toHex, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { FilePermissionRecords, MemoryPermissionRecords, PermissionService, permissionAgentsFromEnv, type PermissionChain } from "../src/permissions.ts";
import { ManualClock, NOW, seedStore, startTestServer, type TestServer } from "./harness.ts";

const TUSDC: Address = "0xe9a5187Feb5C50EA57C0CD22B8Bb1c44aC08a71A";
const AI_BULL_SHARE: Address = "0x303A3D49aDe0186A2e75679Db9aeF2Bf0225c3A3";
const POOL_MANAGER: Address = "0xE03A1074c86CFeDd5C142C4F04F1a1536e203543";
const now = Math.floor(NOW / 1000);
// Anvil's development keys: worthless anywhere real.
const principal = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");
const plainKeyPrincipal = privateKeyToAccount("0x8b3a350cf5c34c9194ca85829a2df0ec3153be0318b5e2d3348e872092edffba");
const stranger = privateKeyToAccount("0x92db14e403b83dfe3df233f83dfa3a0d7096f21ca9b0d6d6b8d88b2b4ec1564e");
const SESSION: Address = "0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65";
const DELEGATED_SESSION: Address = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC";

const market = { market: "0x7eC36f33EdfaB50230bD637E80Ecfdd83f6C1855" as Address, settlement: "0x0000000000000000000000000000000000000001" as Address, feed: "0x0000000000000000000000000000000000000002" as Address, launcher: null, lbpStrategy: null, poolManager: POOL_MANAGER, quote: TUSDC, reporter: null, stocks: {}, pools: {} };

function caveats(o: { amount?: bigint; expiry?: number | null; token?: Address; start?: number } = {}): Caveat[] {
  const out: Caveat[] = [
    { enforcer: ENFORCERS.ERC20PeriodTransferEnforcer, terms: concatHex([o.token ?? TUSDC, padHex(toHex(o.amount ?? parseUnits("100", 6)), { size: 32 }), padHex("0x" + "f".repeat(64) as Hex, { size: 32 }), padHex(toHex(o.start ?? now - 60), { size: 32 })]).toLowerCase() as Hex, args: "0x" },
    { enforcer: ENFORCERS.ValueLteEnforcer, terms: padHex("0x0", { size: 32 }), args: "0x" },
    { enforcer: ENFORCERS.NonceEnforcer, terms: padHex("0x0", { size: 32 }), args: "0x" },
  ];
  if (o.expiry !== null) out.push({ enforcer: ENFORCERS.TimestampEnforcer, terms: concatHex([padHex("0x0", { size: 16 }), padHex(toHex(o.expiry ?? now + 86_400), { size: 16 })]), args: "0x" });
  return out;
}

let salt = 1n;
async function grant(o: Parameters<typeof caveats>[0] & { by?: typeof principal; signer?: typeof principal; session?: Address } = {}): Promise<{ context: Hex; delegation: Delegation }> {
  const by = o.by ?? principal;
  const unsigned = { delegate: o.session ?? SESSION, delegator: by.address, authority: ROOT_AUTHORITY, caveats: caveats(o), salt: salt++ };
  const signature = await (o.signer ?? by).signTypedData(delegationTypedData(unsigned, 11155111, DELEGATION_MANAGER));
  const delegation = { ...unsigned, signature };
  return { context: encodeContext([delegation]), delegation };
}

/** A chain that answers like the deployed contracts, from state the test sets. */
class FakeChain implements PermissionChain {
  codes = new Map<string, Hex>([[principal.address.toLowerCase(), delegationDesignator(STATELESS_DELEGATOR)], [DELEGATED_SESSION.toLowerCase(), delegationDesignator(STATELESS_DELEGATOR)]]);
  revoked = new Set<string>();
  spent = new Map<string, bigint>();
  receipts = new Map<string, Awaited<ReturnType<PermissionChain["receipt"]>>>();
  logs: Array<{ txHash: Hex; blockNumber: bigint; delegationHash: Hex; rootDelegator: Address; redeemer: Address }> = [];
  simulated: Array<{ from: Address; to: Address; data: Hex }> = [];
  head = 1_000n;
  /** Grants revoked from a block on, for reads pinned to a block. */
  revokedAt = new Map<string, bigint>();
  readBlocks: Array<bigint | undefined> = [];
  async read({ address, functionName, args = [], blockNumber }: { address: Address; functionName: string; args?: readonly unknown[]; blockNumber?: bigint }): Promise<unknown> {
    this.readBlocks.push(blockNumber);
    switch (functionName) {
      case "disabledDelegations": {
        const key = String(args[0]).toLowerCase();
        const from = this.revokedAt.get(key);
        return this.revoked.has(key) || (from !== undefined && (blockNumber ?? this.head) >= from);
      }
      case "getAvailableAmount": {
        const terms = args[2] as Hex;
        const cap = BigInt("0x" + terms.slice(42, 106));
        return [cap - (this.spent.get(String(args[0]).toLowerCase()) ?? 0n), false, 1n];
      }
      case "isValidSignature": {
        const [delegation] = [...this.contexts.values()].filter((d) => getAddress(d.delegator) === getAddress(address));
        const match = [...this.contexts.values()].find((d) => d.signature === args[1]);
        if (!match || !delegation) return "0xffffffff";
        const signer = await recoverTypedDataAddress({ ...delegationTypedData(match, 11155111, DELEGATION_MANAGER), signature: match.signature });
        return getAddress(signer) === getAddress(address) ? "0x1626ba7e" : "0xffffffff";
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
  contexts = new Map<string, Delegation>();
  know(d: Delegation) {
    this.contexts.set(hashDelegation(d), d);
  }
  async code(address: Address) {
    return this.codes.get(address.toLowerCase());
  }
  async simulate(call: { from: Address; to: Address; data: Hex }) {
    this.simulated.push(call);
    for (const id of this.revoked) if (call.data.toLowerCase().includes(id.slice(2, 20))) return encodeErrorResult({ abi: delegationManagerAbi, errorName: "CannotUseADisabledDelegation" });
    return null;
  }
  async receipt(hash: Hex) {
    return this.receipts.get(hash) ?? null;
  }
  async blockTime(n: bigint) {
    return now + Number(n);
  }
  async blockNumber() {
    return this.head;
  }
  async redemptions(q: { rootDelegator: Address; redeemer: Address; fromBlock: bigint; toBlock: bigint }) {
    return this.logs.filter((l) => l.rootDelegator === q.rootDelegator && l.redeemer === q.redeemer && l.blockNumber >= q.fromBlock && l.blockNumber <= q.toBlock);
  }
}

const transferLog = (token: Address, from: Address, to: Address, value: bigint) => ({ address: token, topics: encodeEventTopics({ abi: erc20Abi, eventName: "Transfer", args: { from, to } }) as Hex[], data: encodeAbiParameters([{ type: "uint256" }], [value]) });
const redeemedLog = (d: Delegation, redeemer: Address) => ({
  address: DELEGATION_MANAGER,
  topics: encodeEventTopics({ abi: delegationManagerAbi, eventName: "RedeemedDelegation", args: { rootDelegator: d.delegator, redeemer } }) as Hex[],
  data: encodeAbiParameters([delegationManagerAbi.find((x) => x.type === "event" && x.name === "RedeemedDelegation")!.inputs[2] as never], [{ ...d, caveats: d.caveats.map((c) => ({ ...c })) }] as never),
});

let s: TestServer;
let chain: FakeChain;
let clock: ManualClock;
let service: PermissionService;

beforeAll(() => {
  chain = new FakeChain();
  clock = new ManualClock();
  service = new PermissionService({ chain, store: seedStore(), market, clock, records: new MemoryPermissionRecords(), agents: [{ address: SESSION, name: "buyer.vouchmarket.eth", description: "test" }], statusTtlMs: 0 });
  s = startTestServer({ permissions: service, allowedOrigins: ["*"] });
});
afterAll(() => s.stop());

async function register(g: { context: Hex; delegation: Delegation }, agent: string | null = "ai-bull") {
  chain.know(g.delegation);
  return s.post("/v1/permissions", { context: g.context, delegationManager: DELEGATION_MANAGER, agent });
}

describe("registering a principal's grant", () => {
  test("config names MetaMask's DelegationManager, tUSDC and the market's session accounts", async () => {
    const r = await s.get("/v1/permissions/config");
    expect(r.status).toBe(200);
    const c = (await r.json()).data;
    expect(c).toMatchObject({ chainId: 11155111, standard: "erc-7715", delegationManager: DELEGATION_MANAGER, token: { address: TUSDC, symbol: "tUSDC", decimals: 6 }, sessionImplementation: STATELESS_DELEGATOR });
    expect(c.agents[0].address).toBe(SESSION);
  });

  test("checks the signature on-chain and reads the cap and expiry from the caveats", async () => {
    const g = await grant();
    const r = await register(g);
    expect(r.status).toBe(200);
    const p = (await r.json()).data;
    expect(p).toMatchObject({ id: hashDelegation(g.delegation), standard: "erc-7715", kind: "allowance", principal: principal.address, session: SESSION, sessionName: "buyer.vouchmarket.eth", agent: "ai-bull.vouchmarket.eth", capUsd: "100.000000", spentUsd: "0.000000", remainingUsd: "100.000000", status: "active", revoked: false, expiresAt: new Date((now + 86_400) * 1000).toISOString() });
    const again = await register(g, "fedwatch");
    expect((await again.json()).data.agent).toBe("ai-bull.vouchmarket.eth");
  });

  test("a plain-key principal is checked with ECDSA, as the DelegationManager does", async () => {
    const g = await grant({ by: plainKeyPrincipal });
    expect((await register(g, null)).status).toBe(200);
  });

  test("a grant from an account MetaMask has not upgraded yet says so, and no buy is prepared until it is", async () => {
    const g = await grant({ by: plainKeyPrincipal });
    const r = await register(g);
    expect((await r.json()).data).toMatchObject({ status: "active", principalReady: false });
    const id = hashDelegation(g.delegation);
    const simulated = chain.simulated.length;
    const buy = await s.post(`/v1/permissions/${id}/buys/prepare`, { agent: "ai-bull", amountUsd: "1" });
    expect(buy.status).toBe(403);
    expect((await buy.json()).error.message).toMatch(/not a MetaMask smart account/);
    expect(chain.simulated.length).toBe(simulated);
    // Another wallet's EIP-7702 code is no better: the DelegationManager calls MetaMask's interface.
    chain.codes.set(plainKeyPrincipal.address.toLowerCase(), delegationDesignator(stranger.address));
    expect((await (await s.get(`/v1/permissions/${id}`)).json()).data.principalReady).toBe(false);
    chain.codes.set(plainKeyPrincipal.address.toLowerCase(), delegationDesignator(STATELESS_DELEGATOR));
    expect((await (await s.get(`/v1/permissions/${id}`)).json()).data.principalReady).toBe(true);
    expect((await s.post(`/v1/permissions/${id}/buys/prepare`, { agent: "ai-bull", amountUsd: "1" })).status).toBe(200);
    chain.codes.delete(plainKeyPrincipal.address.toLowerCase());
  });

  test("refuses what the market cannot honour or cannot trust", async () => {
    const cases: Array<[Promise<{ context: Hex; delegation: Delegation }>, number, RegExp]> = [
      [grant({ token: "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238" }), 400, /tUSDC/],
      [grant({ expiry: null }), 400, /expiry/],
      [grant({ expiry: now + 40 * 86_400 }), 400, /30 days/],
      [grant({ expiry: now - 1 }), 410, /expired/],
      [grant({ signer: stranger }), 403, /signature/],
      [grant({ by: plainKeyPrincipal, signer: stranger }), 403, /not signed/],
    ];
    for (const [pending, status, message] of cases) {
      const r = await register(await pending);
      expect(r.status).toBe(status);
      expect((await r.json()).error.message).toMatch(message);
    }
    const g = await grant();
    expect((await s.post("/v1/permissions", { context: g.context, delegationManager: "0x56D56e07e3d6Ee5a24e30203A37a0a460f42D7A3" })).status).toBe(400);
    expect((await s.post("/v1/permissions", { context: "0x1234", delegationManager: DELEGATION_MANAGER })).status).toBe(400);
    const chained = encodeContext([g.delegation, g.delegation]);
    expect((await (await s.post("/v1/permissions", { context: chained, delegationManager: DELEGATION_MANAGER })).json()).error.message).toMatch(/re-delegation/);
    expect((await s.post("/v1/permissions", { context: g.context, delegationManager: DELEGATION_MANAGER, agent: "nobody" })).status).toBe(404);
  });

  test("lists by principal, session and agent", async () => {
    const mine = (await (await s.get(`/v1/permissions?principal=${principal.address}`)).json()).data;
    expect(mine.length).toBeGreaterThan(0);
    expect(mine.every((p: { principal: string }) => p.principal === principal.address)).toBe(true);
    const fedwatch = (await (await s.get("/v1/permissions?agent=fedwatch")).json()).data;
    expect(fedwatch.every((p: { agent: string | null }) => p.agent === null)).toBe(true);
    expect((await (await s.get(`/v1/permissions?session=${stranger.address}`)).json()).data).toEqual([]);
    expect((await s.get("/v1/permissions?principal=nope")).status).toBe(400);
  });
});

describe("the agent's buy", () => {
  test("is one self-call from the session account: redeem into the router, then swap to the principal", async () => {
    const g = await grant();
    await register(g);
    const id = hashDelegation(g.delegation);
    const r = await s.post(`/v1/permissions/${id}/buys/prepare`, { agent: "ai-bull", amountUsd: "25", slippageBps: 50 });
    expect(r.status).toBe(200);
    const b = (await r.json()).data;
    expect(b.transaction).toMatchObject({ from: SESSION, to: SESSION, value: "0" });
    expect(b.authorization).toEqual({ contractAddress: STATELESS_DELEGATOR, chainId: 11155111 });
    expect(b.quote).toMatchObject({ spendUsd: "25.000000", estimatedShares: "20", minimumShares: "19.9" });
    expect(b.remainingUsdAfter).toBe("75.000000");
    const outer = decodeFunctionData({ abi: smartAccountAbi, data: b.transaction.data });
    const [calls] = decodeAbiParameters([{ type: "tuple[]", components: [{ name: "target", type: "address" }, { name: "value", type: "uint256" }, { name: "callData", type: "bytes" }] }], outer.args[1]);
    expect(calls.map((c) => c.target)).toEqual([DELEGATION_MANAGER, UNIVERSAL_ROUTER]);
    const redeem = decodeFunctionData({ abi: delegationManagerAbi, data: calls[0]!.callData });
    expect(redeem.functionName).toBe("redeemDelegations");
    expect(decodeContext((redeem.args as unknown as readonly [readonly Hex[]])[0][0]!)[0]!.delegate).toBe(SESSION);
    // Without EIP-7702 code yet, only the redemption is simulated, from the session account.
    expect(chain.simulated.at(-1)).toMatchObject({ from: SESSION, to: DELEGATION_MANAGER });
  });

  test("simulates the whole batch once the session account runs MetaMask's EIP-7702 code", async () => {
    const g = await grant({ session: DELEGATED_SESSION });
    await register(g);
    const r = await s.post(`/v1/permissions/${hashDelegation(g.delegation)}/buys/prepare`, { agent: "ai-bull", amountUsd: "10" });
    const b = (await r.json()).data;
    expect(b.authorization).toBeNull();
    expect(chain.simulated.at(-1)).toMatchObject({ from: DELEGATED_SESSION, to: DELEGATED_SESSION, data: b.transaction.data });
  });

  test("keeps to the agent the principal named, the amount left and the expiry", async () => {
    const g = await grant({ amount: parseUnits("30", 6), expiry: now + 3_600 });
    await register(g);
    const id = hashDelegation(g.delegation);
    const fedwatch = await s.post(`/v1/permissions/${id}/buys/prepare`, { agent: "fedwatch", amountUsd: "5" });
    expect(fedwatch.status).toBe(403);
    chain.spent.set(id, parseUnits("20", 6));
    const over = await s.post(`/v1/permissions/${id}/buys/prepare`, { agent: "ai-bull", amountUsd: "10.5" });
    expect(over.status).toBe(422);
    expect((await over.json()).error.details).toMatchObject({ balance: "10.000000", required: "10.5" });
    expect((await s.post(`/v1/permissions/${id}/buys/prepare`, { agent: "ai-bull", amountUsd: "0" })).status).toBe(400);
    clock.advance(3_601_000);
    const late = await s.post(`/v1/permissions/${id}/buys/prepare`, { agent: "ai-bull", amountUsd: "1" });
    expect(late.status).toBe(410);
    expect((await (await s.get(`/v1/permissions/${id}`)).json()).data.status).toBe("expired");
    clock.advance(-3_601_000);
  });

  test("a spent grant says so", async () => {
    const g = await grant({ amount: parseUnits("5", 6) });
    await register(g);
    const id = hashDelegation(g.delegation);
    chain.spent.set(id, parseUnits("5", 6));
    expect((await (await s.get(`/v1/permissions/${id}`)).json()).data).toMatchObject({ status: "spent", remainingUsd: "0.000000", spentUsd: "5.000000" });
  });
});

describe("revoking", () => {
  test("prepares disableDelegation for the principal, and every later buy is refused", async () => {
    const g = await grant();
    await register(g);
    const id = hashDelegation(g.delegation);
    const r = await s.post(`/v1/permissions/${id}/revoke/prepare`, {});
    expect(r.status).toBe(200);
    const p = (await r.json()).data;
    expect(p.transactions).toEqual([{ step: "revoke", description: expect.stringContaining("Revoke"), to: DELEGATION_MANAGER, data: disableDelegationCalldata(g.delegation), value: "0" }]);
    expect(p.quote).toEqual({ permission: id, principal: principal.address });
    chain.revoked.add(id.toLowerCase());
    expect((await (await s.get(`/v1/permissions/${id}`)).json()).data).toMatchObject({ status: "revoked", revoked: true });
    const buy = await s.post(`/v1/permissions/${id}/buys/prepare`, { agent: "ai-bull", amountUsd: "1" });
    expect(buy.status).toBe(403);
    expect((await buy.json()).error.message).toMatch(/revoked/);
    expect((await s.post(`/v1/permissions/${id}/revoke/prepare`, {})).status).toBe(409);
    const refusals = (await (await s.get(`/v1/permissions/${id}`)).json()).data.refusals;
    expect(refusals[0]).toMatchObject({ agent: "ai-bull.vouchmarket.eth", amountUsd: "1", code: "not_authorized", reason: "The principal revoked this permission." });
    expect((await s.get("/v1/permissions/0x" + "ab".repeat(32))).status).toBe(404);
  });

  test("an RPC node behind the others cannot show a revoked grant as active again", async () => {
    const g = await grant();
    await register(g);
    const id = hashDelegation(g.delegation);
    chain.head = 1_010n;
    chain.revokedAt.set(id.toLowerCase(), 1_010n);
    expect((await (await s.get(`/v1/permissions/${id}`)).json()).data.status).toBe("revoked");
    chain.head = 1_004n;
    expect((await (await s.get(`/v1/permissions/${id}`)).json()).data.status).toBe("revoked");
    expect(chain.readBlocks.at(-1)).toBe(1_010n);
    chain.head = 1_000n;
  });
});

describe("the buys made with a grant", () => {
  test("are found from the DelegationManager's logs, whoever sent them, and read from the receipt", async () => {
    const g = await grant();
    await register(g);
    const id = hashDelegation(g.delegation);
    const txHash = ("0x" + "77".repeat(32)) as Hex;
    chain.head = 1_010n;
    chain.logs.push({ txHash, blockNumber: 1_005n, delegationHash: id, rootDelegator: principal.address, redeemer: SESSION });
    chain.receipts.set(txHash, {
      status: "success",
      blockNumber: 1_005n,
      logs: [transferLog(TUSDC, principal.address, UNIVERSAL_ROUTER, parseUnits("25", 6)), redeemedLog(g.delegation, SESSION), transferLog(TUSDC, UNIVERSAL_ROUTER, POOL_MANAGER, parseUnits("25", 6)), transferLog(AI_BULL_SHARE, POOL_MANAGER, principal.address, parseUnits("19.5", 18))],
    });
    chain.spent.set(id, parseUnits("25", 6));
    const p = (await (await s.get(`/v1/permissions/${id}`)).json()).data;
    expect(p.trades).toEqual([{ txHash, blockNumber: 1_005, agent: "ai-bull.vouchmarket.eth", spentUsd: "25.000000", shares: "19.5", at: new Date((now + 1_005) * 1000).toISOString() }]);
    expect(p.spentUsd).toBe("25.000000");
    // Reporting the same transaction again changes nothing; one that did not redeem this grant is refused.
    expect((await (await s.post(`/v1/permissions/${id}/trades`, { txHash })).json()).data.trades.length).toBe(1);
    const other = ("0x" + "78".repeat(32)) as Hex;
    chain.receipts.set(other, { status: "success", blockNumber: 1_006n, logs: [transferLog(TUSDC, principal.address, UNIVERSAL_ROUTER, 1n)] });
    expect((await s.post(`/v1/permissions/${id}/trades`, { txHash: other })).status).toBe(400);
  });
});

describe("on the agent's MCP endpoint", () => {
  let client: Client;
  beforeAll(async () => {
    client = new Client({ name: "test", version: "1.0.0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${s.base}/mcp/ai-bull`)));
  });
  afterAll(() => client.close());

  test("permissions lists this agent's grants for a session account, without the context", async () => {
    const r = await client.callTool({ name: "permissions", arguments: { session: SESSION } });
    const items = (r.structuredContent as { items: Array<Record<string, unknown>> }).items;
    expect(items.length).toBeGreaterThan(0);
    expect(items.every((i) => i["session"] === SESSION && !("context" in i))).toBe(true);
  });

  test("prepare_permission_buy prepares the session account's transaction, and passes refusals on", async () => {
    const g = await grant();
    await register(g);
    const ok = await client.callTool({ name: "prepare_permission_buy", arguments: { permissionId: hashDelegation(g.delegation), amountUsd: "12.5" } });
    expect(ok.isError).toBeFalsy();
    expect((ok.structuredContent as { transaction: { to: string } }).transaction.to).toBe(SESSION);
    const over = await client.callTool({ name: "prepare_permission_buy", arguments: { permissionId: hashDelegation(g.delegation), amountUsd: "1000" } });
    expect(over.isError).toBe(true);
    expect((over.content as Array<{ text: string }>)[0]!.text).toMatch(/insufficient_balance/);
  });
});

describe("configuration and storage", () => {
  test("PERMISSION_AGENTS names the market's session accounts", () => {
    expect(permissionAgentsFromEnv({ PERMISSION_AGENTS: ` ${SESSION}=buyer.vouchmarket.eth, nonsense, ${DELEGATED_SESSION}` }).map((a) => [a.address, a.name])).toEqual([[SESSION, "buyer.vouchmarket.eth"], [DELEGATED_SESSION, null]]);
    expect(permissionAgentsFromEnv({})).toEqual([]);
  });

  test("a file keeps the grants across a restart", async () => {
    const dir = mkdtempSync(join(tmpdir(), "permissions-"));
    try {
      const file = join(dir, "grants.json");
      const g = await grant();
      chain.know(g.delegation);
      const first = new PermissionService({ chain, store: seedStore(), market, clock, records: new FilePermissionRecords(file) });
      await first.register({ context: g.context, delegationManager: DELEGATION_MANAGER }, null);
      const second = new PermissionService({ chain, store: seedStore(), market, clock, records: new FilePermissionRecords(file) });
      expect((await second.get(hashDelegation(g.delegation))).capUsd).toBe("100.000000");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
