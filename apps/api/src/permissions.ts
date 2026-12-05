// Principal-granted agent permissions (ERC-7715, redeemed under ERC-7710). A principal grants a
// session account, the agent's own key, a tUSDC allowance with an expiry from their MetaMask
// account; the dashboard registers the permission context here. The API checks it, reads its live
// state from MetaMask's DelegationManager and ERC20PeriodTransferEnforcer, and prepares the one
// transaction the agent sends to buy shares with it: redeem the permission into the Universal
// Router, swap, and deliver the shares to the principal, all or nothing. It also prepares the
// principal's revocation. It holds no key and sends nothing, and no VouchMarket contract changes.

import { readFileSync, renameSync, writeFileSync } from "node:fs";
import type { Agent, PreparedTransactions } from "@agentic-markets/api-types";
import { CHAIN_ID } from "@agentic-markets/api-types";
import { vouchMarketAbi } from "@agentic-markets/abis";
import {
  decodeContext,
  decodeGrantTerms,
  delegationDigest,
  delegationTypedData,
  DELEGATION_MANAGER,
  delegationManagerAbi,
  disableDelegationCalldata,
  ERC1271_MAGIC,
  erc1271Abi,
  ENFORCERS,
  GrantTermsError,
  hashDelegation,
  isDelegatedTo,
  nonceEnforcerAbi,
  periodEnforcerAbi,
  periodTerms,
  redeemCalldata,
  ROOT_AUTHORITY,
  routerPaidSwapCalldata,
  selfBatchCalldata,
  STATELESS_DELEGATOR,
  tokenTransfer,
  UNIVERSAL_ROUTER,
  type Delegation,
  type GrantTerms,
  type PermissionAgent,
  type PermissionRefusal,
  type PermissionBuyPrepared,
  type PermissionBuyRequest,
  type PermissionGrant,
  type PermissionsConfig,
  type PermissionStatus,
  type PermissionTrade,
  type PoolKey,
  type RegisterPermissionRequest,
} from "@agentic-markets/permissions";
import {
  createPublicClient,
  decodeErrorResult,
  decodeEventLog,
  erc20Abi,
  fallback,
  getAddress,
  http,
  isAddress,
  isHex,
  parseUnits,
  recoverTypedDataAddress,
  type Abi,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import { sepolia } from "viem/chains";
import type { Clock } from "./clock.ts";
import type { MarketContracts } from "./deployments.ts";
import { ApiException, badRequest, notFound } from "./errors.ts";
import { quantity, usd, usdText, sharesText } from "./format.ts";
import type { MarketStore } from "./store.ts";

export const V4_QUOTER: Address = "0x61B3f2011A92d183C7dbaDBdA940a7555Ccf9227";
const QUOTE_DECIMALS = 6;
/** Grants longer than this are refused: the point is a time-boxed permission. */
export const MAX_DURATION_SECONDS = 30 * 86_400;
const MAX_GRANTS_PER_PRINCIPAL = 25;
/** The same limit for one session account: a stranger cannot fill the store from one address. */
const MAX_GRANTS_PER_SESSION = 25;
/** The whole store's limit; well past any plausible number of real principals. */
const MAX_RECORDS = 1_000;
/** A block number this far past the last read comes from another chain or a broken node, not from a new block. */
const MAX_HEAD_JUMP = 1_000n;
/** Blocks at the very tip are not searched: a lagging node could return an empty answer and hide a redemption. */
const SYNC_CONFIRMATIONS = 5n;
/** MetaMask's ANY_BENEFICIARY: an open delegation, which anyone can redeem. */
const ANY_BENEFICIARY: Address = "0x0000000000000000000000000000000000000a11";
const ZERO_ADDRESS: Address = "0x0000000000000000000000000000000000000000";
const TRADE_DEADLINE_SECONDS = 600;
/** How far back a new grant's redemptions are searched, and how many blocks one sync may cover. */
const LOOKBACK_BLOCKS = 300n;
const LOG_RANGE = 999n;
const MAX_SYNC_RANGES = 5;
/** Refusals worth showing the principal: the permission's own limits, not malformed requests. */
const REFUSALS_KEPT = new Set(["not_authorized", "expired", "insufficient_balance", "market_halted"]);

const quoterAbi = [
  { type: "function", name: "quoteExactInputSingle", stateMutability: "nonpayable", inputs: [{ name: "params", type: "tuple", components: [{ name: "poolKey", type: "tuple", components: [{ name: "currency0", type: "address" }, { name: "currency1", type: "address" }, { name: "fee", type: "uint24" }, { name: "tickSpacing", type: "int24" }, { name: "hooks", type: "address" }] }, { name: "zeroForOne", type: "bool" }, { name: "exactAmount", type: "uint128" }, { name: "hookData", type: "bytes" }] }], outputs: [{ name: "amountOut", type: "uint256" }, { name: "gasEstimate", type: "uint256" }] },
] as const;

const enforcerErrors = [
  ...delegationManagerAbi.filter((x) => x.type === "error"),
  { type: "error", name: "Error", inputs: [{ name: "message", type: "string" }] },
] as const;

/** The reads and calls the permission service needs; tests supply their own. */
export interface PermissionChain {
  /** A contract read, at `blockNumber` when given (a node that has not reached it fails, and the next RPC is tried). */
  read(call: { address: Address; abi: Abi; functionName: string; args?: readonly unknown[]; blockNumber?: bigint }): Promise<unknown>;
  code(address: Address): Promise<Hex | undefined>;
  /** Runs a call without sending it; null when it succeeds, else the revert data (or "0x"). */
  simulate(call: { from: Address; to: Address; data: Hex }): Promise<Hex | null>;
  receipt(hash: Hex): Promise<{ status: "success" | "reverted"; blockNumber: bigint; logs: ReadonlyArray<{ address: Address; topics: readonly Hex[]; data: Hex }> } | null>;
  blockTime(number: bigint): Promise<number>;
  blockNumber(): Promise<bigint>;
  /** The DelegationManager's RedeemedDelegation logs for this principal, whoever redeemed; \`toBlock - fromBlock\` stays under 1,000. */
  redemptions(q: { rootDelegator: Address; fromBlock: bigint; toBlock: bigint }): Promise<Array<{ txHash: Hex; blockNumber: bigint; delegationHash: Hex }>>;
}

export function viemPermissionChain(client: PublicClient): PermissionChain {
  return {
    read: (call) => client.readContract(call as never),
    code: (address) => client.getCode({ address }),
    async simulate({ from, to, data }) {
      try {
        await client.call({ account: from, to, data });
        return null;
      } catch (e) {
        const hit = (e as { walk?: (fn: (x: unknown) => boolean) => unknown }).walk?.((x) => typeof (x as { data?: unknown }).data === "string");
        return ((hit as { data?: Hex } | undefined)?.data ?? "0x") as Hex;
      }
    },
    async receipt(hash) {
      try {
        const r = await client.getTransactionReceipt({ hash });
        return { status: r.status, blockNumber: r.blockNumber, logs: r.logs };
      } catch {
        return null;
      }
    },
    async blockTime(number) {
      return Number((await client.getBlock({ blockNumber: number })).timestamp);
    },
    blockNumber: () => client.getBlockNumber({ cacheTime: 0 }),
    async redemptions({ rootDelegator, fromBlock, toBlock }) {
      const event = delegationManagerAbi.find((x) => x.type === "event" && x.name === "RedeemedDelegation")!;
      const logs = await client.getLogs({ address: DELEGATION_MANAGER, event: event as never, args: { rootDelegator } as never, fromBlock, toBlock, strict: true } as never);
      return (logs as unknown as Array<{ transactionHash: Hex; blockNumber: bigint; args: { delegation: Delegation } }>).map((l) => ({ txHash: l.transactionHash, blockNumber: l.blockNumber, delegationHash: hashDelegation(l.args.delegation) }));
    },
  };
}

export function connectPermissionChain(rpcUrls: string[]): PermissionChain {
  const transports = rpcUrls.map((url) => http(url, { retryCount: 2, retryDelay: 400, timeout: 20_000 }));
  return viemPermissionChain(createPublicClient({ chain: sepolia, transport: transports.length === 1 ? transports[0]! : fallback(transports) }) as PublicClient);
}

/** What the API keeps of a grant: the context itself, and what it learned since. */
export interface PermissionRecord {
  id: Hex;
  context: Hex;
  delegationManager: Address;
  agent: string | null;
  /** The delegator and delegate the context decodes to, kept here so lists and counts need no decode. */
  principal?: Address;
  session?: Address;
  grantedAt: string;
  trades: PermissionTrade[];
  refusals?: PermissionRefusal[];
  /** The last block searched for this grant's redemptions. */
  scannedTo?: number;
}

export interface PermissionRecords {
  list(): PermissionRecord[];
  get(id: Hex): PermissionRecord | undefined;
  put(record: PermissionRecord): void;
  /** Drops a record the chain can no longer redeem, so dead grants never crowd out live ones. */
  delete(id: Hex): void;
}

export class MemoryPermissionRecords implements PermissionRecords {
  protected readonly byId = new Map<string, PermissionRecord>();
  list() {
    return [...this.byId.values()];
  }
  get(id: Hex) {
    return this.byId.get(id.toLowerCase());
  }
  put(record: PermissionRecord) {
    this.byId.set(record.id.toLowerCase(), record);
  }
  delete(id: Hex) {
    this.byId.delete(id.toLowerCase());
  }
}

/**
 * Keeps the records in a JSON file (PERMISSIONS_FILE), written whole on every change, so grants
 * survive a restart when the file sits on a volume. Without a volume the dashboard re-registers
 * the grants it holds, and an agent can always pass its permission context itself.
 */
export class FilePermissionRecords extends MemoryPermissionRecords {
  constructor(private readonly path: string) {
    super();
    try {
      for (const r of JSON.parse(readFileSync(path, "utf8")) as PermissionRecord[]) super.put(r);
    } catch {
      // No file yet: start empty.
    }
  }
  private written = "";

  override put(record: PermissionRecord) {
    const before = JSON.stringify(this.byId.get(record.id.toLowerCase()));
    super.put(record);
    const after = JSON.stringify(record);
    if (after === before) return;
    const all = JSON.stringify(this.list(), null, 1);
    if (all === this.written) return;
    const tmp = this.path + ".tmp";
    writeFileSync(tmp, all);
    renameSync(tmp, this.path);
    this.written = all;
  }
}

export interface PermissionServiceOptions {
  chain: PermissionChain;
  store: MarketStore;
  market: MarketContracts | null;
  clock: Clock;
  records?: PermissionRecords;
  /** Session accounts the market runs, shown in the dashboard's grant form. */
  agents?: PermissionAgent[];
  /** How long a grant's on-chain state is reused before it is read again. */
  statusTtlMs?: number;
  /** How many grants the store holds; the default is the production cap. */
  maxRecords?: number;
}

interface LiveState {
  revoked: boolean;
  available: bigint;
  principalReady: boolean;
  /** The principal bumped the NonceEnforcer nonce, which revokes every grant signed under the old one. */
  nonceStale: boolean;
  readAt: number;
}

/** Whether the DelegationManager can call into the principal's account: MetaMask's EIP-7702 code, or a
 * deployed smart account. An EOA, or one delegating to some other implementation, cannot be spent from. */
function canBeSpentFrom(code: Hex | undefined): boolean {
  if (!code || code === "0x") return false;
  return !code.toLowerCase().startsWith("0xef0100") || isDelegatedTo(code, STATELESS_DELEGATOR);
}

const iso = (seconds: number) => new Date(seconds * 1000).toISOString();
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export class PermissionService {
  private readonly records: PermissionRecords;
  private readonly live = new Map<string, LiveState>();
  /** The highest block any read has seen. Grant state is read at it, so a node behind the others
   * (public RPCs balance across several) cannot show a revoked grant as active again. */
  private head = 0n;

  constructor(private readonly o: PermissionServiceOptions) {
    this.records = o.records ?? new MemoryPermissionRecords();
  }

  private get token(): Address {
    if (!this.o.market) throw new ApiException("unavailable", "The market contracts are not deployed.");
    return this.o.market.quote;
  }

  private nowSeconds() {
    return Math.floor(this.o.clock.now() / 1000);
  }

  config(): PermissionsConfig {
    return {
      chainId: CHAIN_ID,
      standard: "erc-7715",
      delegationManager: DELEGATION_MANAGER,
      token: { address: this.token, symbol: "tUSDC", decimals: QUOTE_DECIMALS },
      sessionImplementation: STATELESS_DELEGATOR,
      agents: this.o.agents ?? [],
      wallet: { allowance: "MetaMask 13.32.1 or later", periodic: "MetaMask 13.23.0 or later" },
      maxDurationSeconds: MAX_DURATION_SECONDS,
    };
  }

  private parse(record: Pick<PermissionRecord, "context">): { delegation: Delegation; terms: GrantTerms } {
    let chain: Delegation[];
    try {
      chain = decodeContext(record.context);
    } catch {
      throw badRequest("context", "The permission context is not an encoded delegation.");
    }
    if (chain.length !== 1) throw badRequest("context", "Only a direct grant from the principal is accepted, not a re-delegation.");
    const delegation = chain[0]!;
    if (!same(delegation.authority, ROOT_AUTHORITY)) throw badRequest("context", "The delegation must be a root grant.");
    try {
      return { delegation, terms: decodeGrantTerms(delegation.caveats) };
    } catch (e) {
      if (e instanceof GrantTermsError) throw badRequest("context", e.message);
      throw e;
    }
  }

  private async agentNamed(name: string): Promise<Agent> {
    const agent = await this.o.store.agent(name);
    if (!agent) throw notFound("agent", `No agent named ${name}.`, { name });
    return agent;
  }

  /** Checks a granted permission and keeps it. Registering the same grant again returns it unchanged. */
  async register(body: RegisterPermissionRequest, agentName: string | null): Promise<PermissionGrant> {
    if (!isHex(body.context)) throw badRequest("context", "context must be the hex permission context the wallet returned.");
    if (!isAddress(body.delegationManager ?? "") || !same(body.delegationManager, DELEGATION_MANAGER)) {
      throw badRequest("delegationManager", `Only MetaMask's DelegationManager ${DELEGATION_MANAGER} on Sepolia is accepted.`);
    }
    const { delegation, terms } = this.parse(body);
    if (same(delegation.delegate, ANY_BENEFICIARY) || same(delegation.delegate, ZERO_ADDRESS)) {
      throw badRequest("context", "The permission must name one session account. An open delegation, which anyone can redeem, is refused.");
    }
    const id = hashDelegation(delegation);
    const existing = this.records.get(id);
    if (existing) return this.reregister(existing);

    if (!same(terms.token, this.token)) throw badRequest("context", "The permission must be for tUSDC, the market's quote token.");
    if (terms.expiry === null) throw badRequest("context", "The permission needs an expiry, so it is time-boxed.");
    const now = this.nowSeconds();
    if (terms.startTime < now - 86_400 || terms.startTime > now + MAX_DURATION_SECONDS) throw badRequest("context", "The permission's start time must be within a day of now and no more than 30 days out.");
    if (terms.expiry <= now) throw new ApiException("expired", "This permission has already expired.");
    if (terms.expiry > now + MAX_DURATION_SECONDS) throw badRequest("context", "A permission may last at most 30 days.");
    if (terms.periodSeconds !== null && terms.periodSeconds <= 0) throw badRequest("context", "The permission's period must be longer than zero.");
    if (terms.periodSeconds !== null && terms.expiry - terms.startTime > terms.periodSeconds) throw badRequest("context", "The permission may cover one period only: its cap would renew before it expires.");
    const known = Object.values(ENFORCERS).map((a) => a.toLowerCase());
    if (delegation.caveats.some((c) => known.includes(c.enforcer.toLowerCase()) && c.args !== "0x")) {
      throw badRequest("context", "MetaMask's own caveats must not carry arguments: its enforcers ignore them.");
    }
    if (terms.redeemers && !terms.redeemers.some((r) => same(r, delegation.delegate))) throw badRequest("context", "The session account is not among the permission's redeemers.");
    // Dead grants never crowd out live ones: the store drops what the chain can no longer redeem first, and
    // the per-principal and per-session limits count only grants that are still live.
    if (this.records.list().length >= (this.o.maxRecords ?? MAX_RECORDS)) this.evictDead();
    if (this.records.list().length >= (this.o.maxRecords ?? MAX_RECORDS)) throw new ApiException("unavailable", "This API holds no room for more permissions.");
    const stored = this.records.list().filter((r) => !this.dead(r));
    if (stored.filter((r) => this.named(r, "principal") && same(this.named(r, "principal")!, delegation.delegator)).length >= MAX_GRANTS_PER_PRINCIPAL) {
      throw badRequest("context", `A principal may register at most ${MAX_GRANTS_PER_PRINCIPAL} live permissions.`);
    }
    if (stored.filter((r) => this.named(r, "session") && same(this.named(r, "session")!, delegation.delegate)).length >= MAX_GRANTS_PER_SESSION) {
      throw badRequest("context", `A session account may hold at most ${MAX_GRANTS_PER_SESSION} live permissions.`);
    }
    if (agentName !== null) await this.agentNamed(agentName);
    await this.verifySignature(delegation);

    const head = await this.o.chain.blockNumber();
    const record: PermissionRecord = { id, context: body.context, delegationManager: DELEGATION_MANAGER, agent: agentName, principal: delegation.delegator, session: delegation.delegate, grantedAt: new Date(this.o.clock.now()).toISOString(), trades: [], scannedTo: Number(head > LOOKBACK_BLOCKS ? head - LOOKBACK_BLOCKS : 0n) };
    const grant = await this.view(record);
    this.records.put(record);
    return grant;
  }

  /**
   * Whether the chain can no longer redeem a record: its own expiry has passed, or the revocation it was
   * read with. A revocation never reverses and an expiry never moves, so a stale read is still true.
   */
  private dead(record: PermissionRecord): boolean {
    const live = this.live.get(record.id);
    if (live?.revoked) return true;
    try {
      const { terms } = this.parse(record);
      return terms.expiry !== null && this.nowSeconds() >= terms.expiry;
    } catch {
      // A context this code cannot read can never be spent through this API either.
      return true;
    }
  }

  /** Drops every dead record, so a full store still takes a live principal's grant. Returns how many went. */
  private evictDead(): number {
    let dropped = 0;
    for (const record of this.records.list()) {
      if (!this.dead(record)) continue;
      this.records.delete(record.id);
      this.live.delete(record.id);
      dropped++;
    }
    if (dropped > 0) console.error(`permissions: dropped ${dropped} expired or revoked record(s) to make room`);
    return dropped;
  }

  /** One of a record's stored fields, decoding the context for a record written before they were stored. */
  private named(record: PermissionRecord, field: "principal" | "session"): Address | null {
    if (field === "principal" ? record.principal : record.session) return (field === "principal" ? record.principal : record.session)!;
    try {
      const { delegation } = this.parse(record);
      return field === "principal" ? delegation.delegator : delegation.delegate;
    } catch {
      return null;
    }
  }

  /** Registering the same grant again returns it unchanged: the context is public, so anyone could otherwise retarget the agent limit. */
  private async reregister(existing: PermissionRecord): Promise<PermissionGrant> {
    return this.view(existing);
  }

  /** The DelegationManager's own check: ERC-1271 for a smart account, ECDSA for a plain key. */
  private async verifySignature(d: Delegation): Promise<void> {
    const digest = delegationDigest(d, CHAIN_ID, DELEGATION_MANAGER);
    const code = await this.o.chain.code(d.delegator);
    if (code && code !== "0x") {
      const answer = await this.o.chain.read({ address: d.delegator, abi: erc1271Abi as unknown as Abi, functionName: "isValidSignature", args: [digest, d.signature] }).catch(() => null);
      if (answer !== ERC1271_MAGIC) throw new ApiException("not_authorized", "The principal's account does not accept this permission's signature.");
      return;
    }
    const signer = await recoverTypedDataAddress({ ...delegationTypedData(d, CHAIN_ID, DELEGATION_MANAGER), signature: d.signature }).catch(() => null);
    if (!signer || !same(signer, d.delegator)) throw new ApiException("not_authorized", "The permission is not signed by the principal.");
  }

  private async state(record: PermissionRecord, terms: GrantTerms, fresh = false): Promise<LiveState> {
    const cached = this.live.get(record.id);
    const ttl = this.o.statusTtlMs ?? 10_000;
    if (!fresh && cached && this.o.clock.now() - cached.readAt < ttl) return cached;
    const latest = await this.o.chain.blockNumber().catch(() => 0n);
    if (this.head === 0n || (latest > this.head && latest - this.head <= MAX_HEAD_JUMP)) this.head = latest > this.head ? latest : this.head;
    else if (latest - this.head > MAX_HEAD_JUMP) console.error(`permissions: ignoring a block number ${latest} past the last read; another chain or a broken node answered`);
    const at = this.head > 0n ? { blockNumber: this.head } : {};
    const { delegation } = this.parse(record);
    const [revoked, available, nonceNow] = await Promise.all([
      this.o.chain.read({ address: DELEGATION_MANAGER, abi: delegationManagerAbi as unknown as Abi, functionName: "disabledDelegations", args: [record.id], ...at }) as Promise<boolean>,
      this.o.chain.read({ address: ENFORCERS.ERC20PeriodTransferEnforcer, abi: periodEnforcerAbi as unknown as Abi, functionName: "getAvailableAmount", args: [record.id, DELEGATION_MANAGER, periodTerms(delegation.caveats)], ...at }) as Promise<readonly [bigint, boolean, bigint]>,
      terms.nonce === null
        ? Promise.resolve<bigint | null>(null)
        : (this.o.chain.read({ address: ENFORCERS.NonceEnforcer, abi: nonceEnforcerAbi as unknown as Abi, functionName: "currentNonce", args: [DELEGATION_MANAGER, delegation.delegator], ...at }) as Promise<bigint>).catch(() => null),
    ]);
    const principalReady = canBeSpentFrom(await this.o.chain.code(delegation.delegator));
    const nonceStale = nonceNow !== null && nonceNow !== terms.nonce;
    const s = { revoked: revoked || nonceStale, available: available[0] > terms.amount ? terms.amount : available[0], principalReady, nonceStale, readAt: this.o.clock.now() };
    this.live.set(record.id, s);
    await this.syncTrades(record.id).catch(() => undefined);
    return s;
  }

  /** Finds the grant's redemptions since the last search, whoever sent them, and records each buy. */
  private async syncTrades(id: Hex): Promise<void> {
    const record = this.records.get(id);
    if (!record) return;
    const { delegation } = this.parse(record);
    const head = await this.o.chain.blockNumber();
    const safe = head > SYNC_CONFIRMATIONS ? head - SYNC_CONFIRMATIONS : 0n;
    const from0 = BigInt(record.scannedTo ?? 0) + 1n;
    let from = from0;
    let scannedTo = record.scannedTo ?? 0;
    const trades = [...record.trades];
    for (let i = 0; i < MAX_SYNC_RANGES && from <= safe; i++) {
      const to = from + LOG_RANGE > safe ? safe : from + LOG_RANGE;
      const found = await this.o.chain.redemptions({ rootDelegator: delegation.delegator, fromBlock: from, toBlock: to });
      for (const r of found) {
        if (!same(r.delegationHash, id) || trades.some((t) => same(t.txHash, r.txHash))) continue;
        const trade = await this.tradeFrom(record, r.txHash).catch(() => null);
        if (trade) trades.push(trade);
      }
      scannedTo = Number(to);
      from = to + 1n;
    }
    if (from === from0) return;
    const fresh = this.records.get(id) ?? record;
    this.records.put({ ...fresh, trades: trades.sort((a, b) => a.blockNumber - b.blockNumber), scannedTo });
  }

  private statusOf(terms: GrantTerms, s: LiveState): PermissionStatus {
    const now = this.nowSeconds();
    if (s.revoked) return "revoked";
    if (terms.expiry !== null && now >= terms.expiry) return "expired";
    if (now < terms.startTime) return "scheduled";
    if (s.available === 0n) return "spent";
    return "active";
  }

  private async view(record: PermissionRecord, fresh = false): Promise<PermissionGrant> {
    const { delegation, terms } = this.parse(record);
    const s = await this.state(record, terms, fresh);
    const latest = this.records.get(record.id) ?? record;
    const sessionName = this.o.agents?.find((a) => same(a.address, delegation.delegate))?.name ?? null;
    return {
      id: record.id,
      standard: "erc-7715",
      kind: terms.kind,
      chainId: CHAIN_ID,
      principal: delegation.delegator,
      session: delegation.delegate,
      sessionName,
      agent: record.agent,
      token: terms.token,
      tokenSymbol: "tUSDC",
      capUsd: usd(terms.amount),
      spentUsd: usd(terms.amount - s.available),
      remainingUsd: usd(s.available),
      periodSeconds: terms.periodSeconds,
      startsAt: iso(terms.startTime),
      expiresAt: terms.expiry === null ? null : iso(terms.expiry),
      revoked: s.revoked,
      status: this.statusOf(terms, s),
      principalReady: s.principalReady,
      delegationManager: record.delegationManager,
      context: record.context,
      grantedAt: record.grantedAt,
      trades: latest.trades,
      refusals: latest.refusals ?? [],
      checkedAt: new Date(s.readAt).toISOString(),
    };
  }

  async list(filter: { principal?: string; session?: string; agent?: string }): Promise<PermissionGrant[]> {
    const picked = this.records.list().filter((r) => {
      const principal = this.named(r, "principal");
      const session = this.named(r, "session");
      return (!filter.principal || (principal !== null && same(principal, filter.principal))) && (!filter.session || (session !== null && same(session, filter.session))) && (!filter.agent || r.agent === null || r.agent === filter.agent);
    });
    const settled = await Promise.allSettled(picked.map((r) => this.view(r)));
    const grants: PermissionGrant[] = [];
    for (const [i, s] of settled.entries()) {
      if (s.status === "fulfilled") grants.push(s.value);
      else console.error(`permissions: skipping ${picked[i]!.id}, whose state could not be read:`, s.reason instanceof Error ? s.reason.message : s.reason);
    }
    return grants.sort((a, b) => b.grantedAt.localeCompare(a.grantedAt) || a.id.localeCompare(b.id));
  }

  private recordOr404(id: string): PermissionRecord {
    const record = isHex(id) ? this.records.get(id) : undefined;
    if (!record) throw notFound("permission", `No permission ${id}.`, { id });
    return record;
  }

  async get(id: string): Promise<PermissionGrant> {
    return this.view(this.recordOr404(id), true);
  }

  /** The principal's revocation: `disableDelegation` from their own account. */
  async prepareRevoke(id: string): Promise<PreparedTransactions<{ permission: Hex; principal: Address }>> {
    const record = this.recordOr404(id);
    const { delegation } = this.parse(record);
    const grant = await this.view(record, true);
    if (grant.revoked) throw new ApiException("already_decided", "This permission is already revoked.");
    return {
      chainId: CHAIN_ID,
      transactions: [{ step: "revoke", description: `Revoke the agent's permission to spend your tUSDC (${usdText(grant.remainingUsd)} left). Only your account can send this.`, to: DELEGATION_MANAGER, data: disableDelegationCalldata(delegation), value: "0" }],
      quote: { permission: record.id, principal: delegation.delegator },
    };
  }

  private async poolKey(share: Address): Promise<PoolKey> {
    const market = this.o.market!.market;
    const listing = (await this.o.chain.read({ address: market, abi: vouchMarketAbi as unknown as Abi, functionName: "listingOf", args: [share] })) as { sharePool: { fee: number; tickSpacing: number } };
    return (await this.o.chain.read({ address: market, abi: vouchMarketAbi as unknown as Abi, functionName: "sharePoolKey", args: [share, listing.sharePool.fee, listing.sharePool.tickSpacing] })) as PoolKey;
  }

  /**
   * The agent's buy: one transaction from the session account to itself. Its first call redeems the
   * permission so the principal's account transfers tUSDC to the Universal Router; its second swaps
   * that tUSDC in the agent's share pool and sends every share to the principal. Either both happen
   * or neither does, so the agent never holds the principal's money or the shares.
   */
  async prepareBuy(id: string, agentName: string, request: PermissionBuyRequest): Promise<PermissionBuyPrepared> {
    const record = this.recordOr404(id);
    try {
      return await this.buy(record, agentName, request);
    } catch (e) {
      if (e instanceof ApiException && REFUSALS_KEPT.has(e.code)) {
        const latest = this.records.get(record.id) ?? record;
        // Re-read above: a trade synced while the buy was prepared must not be overwritten by this refusal.
        const refusal: PermissionRefusal = { at: new Date(this.o.clock.now()).toISOString(), source: "request", agent: agentName, amountUsd: request.amountUsd, code: e.code, reason: e.message };
        this.records.put({ ...latest, refusals: [refusal, ...(latest.refusals ?? [])].slice(0, 10) });
      }
      throw e;
    }
  }

  private async buy(record: PermissionRecord, agentName: string, request: PermissionBuyRequest): Promise<PermissionBuyPrepared> {
    const { delegation, terms } = this.parse(record);
    if (record.agent !== null && record.agent !== agentName) {
      throw new ApiException("not_authorized", `This permission only lets the agent buy ${record.agent}.`, { agent: record.agent });
    }
    const agent = await this.agentNamed(agentName);
    if (agent.status !== "listed" || !agent.pool) throw new ApiException("market_halted", `${agent.name} has no open share pool.`);
    if (agent.pool.halted) throw new ApiException("market_halted", `${agent.name}'s share pool is halted.`);

    const amount = parseUnits(request.amountUsd, QUOTE_DECIMALS);
    if (amount <= 0n) throw new ApiException("invalid_amount", "amountUsd must be more than zero.");
    const slippageBps = request.slippageBps ?? 100;
    if (!Number.isInteger(slippageBps) || slippageBps < 1 || slippageBps > 1_000) throw badRequest("slippageBps", "slippageBps must be a whole number from 1 to 1000.");

    const grant = await this.view(record, true);
    if (grant.status === "revoked") throw new ApiException("not_authorized", "The principal revoked this permission.", { status: grant.status });
    if (grant.status === "expired") throw new ApiException("expired", "This permission has expired.", { expiresAt: grant.expiresAt });
    if (grant.status === "scheduled") throw new ApiException("not_authorized", "This permission has not started yet.", { startsAt: grant.startsAt });
    if (!grant.principalReady) throw new ApiException("not_authorized", "The principal's account is not a MetaMask smart account on Sepolia yet, so the DelegationManager cannot spend from it. The principal upgrades it from the dashboard.", { principal: grant.principal });
    const remaining = parseUnits(grant.remainingUsd, QUOTE_DECIMALS);
    if (amount > remaining) throw new ApiException("insufficient_balance", `The permission has ${usdText(grant.remainingUsd)} tUSDC left.`, { balance: grant.remainingUsd, required: request.amountUsd });
    const balance = (await this.o.chain.read({ address: terms.token, abi: erc20Abi as unknown as Abi, functionName: "balanceOf", args: [delegation.delegator] })) as bigint;
    if (balance < amount) throw new ApiException("insufficient_balance", `The principal holds ${usdText(usd(balance))} tUSDC.`, { balance: usd(balance), required: request.amountUsd });

    const share = getAddress(agent.share.token);
    const key = await this.poolKey(share);
    const zeroForOne = same(key.currency0, terms.token);
    let out: bigint;
    try {
      const q = (await this.o.chain.read({ address: V4_QUOTER, abi: quoterAbi as unknown as Abi, functionName: "quoteExactInputSingle", args: [{ poolKey: key, zeroForOne, exactAmount: amount, hookData: "0x" }] })) as readonly [bigint, bigint];
      out = q[0];
    } catch {
      throw new ApiException("upstream_error", "Uniswap's V4Quoter could not quote this buy.");
    }
    const minOut = (out * BigInt(10_000 - slippageBps)) / 10_000n;
    const now = this.nowSeconds();
    const redeem = { target: DELEGATION_MANAGER, value: 0n, callData: redeemCalldata(record.context, tokenTransfer(terms.token, UNIVERSAL_ROUTER, amount)) };
    const data = selfBatchCalldata([
      redeem,
      { target: UNIVERSAL_ROUTER, value: 0n, callData: routerPaidSwapCalldata({ key, tokenIn: terms.token, tokenOut: share, amountIn: amount, minAmountOut: minOut, recipient: delegation.delegator, deadline: now + TRADE_DEADLINE_SECONDS }) },
    ]);

    const delegated = isDelegatedTo(await this.o.chain.code(delegation.delegate), STATELESS_DELEGATOR);
    const revert = delegated
      ? await this.o.chain.simulate({ from: delegation.delegate, to: delegation.delegate, data })
      : await this.o.chain.simulate({ from: delegation.delegate, to: DELEGATION_MANAGER, data: redeem.callData });
    if (revert !== null) throw new ApiException("not_authorized", `The DelegationManager refuses this redemption: ${explainRevert(revert)}`, { revert });

    const shares = quantity(out, 18);
    const price = Number(request.amountUsd) / Number(shares);
    return {
      chainId: CHAIN_ID,
      permission: record.id,
      agent: agent.name,
      quote: {
        spendUsd: usd(amount),
        estimatedShares: shares,
        minimumShares: quantity(minOut, 18),
        priceUsd: Number.isFinite(price) ? price.toFixed(6) : "0",
        navUsd: agent.nav?.navPerShareUsd ?? null,
        premiumPct: agent.nav && Number(agent.nav.navPerShareUsd) > 0 && Number.isFinite(price) ? Number(((price / Number(agent.nav.navPerShareUsd) - 1) * 100).toFixed(2)) : null,
      },
      transaction: {
        from: delegation.delegate,
        to: delegation.delegate,
        data,
        value: "0",
        description: `With ${grant.principal}'s permission, move ${usdText(usd(amount))} tUSDC into the Universal Router and buy at least ${sharesText(quantity(minOut, 18))} ${agent.share.symbol} for them, in one transaction.`,
      },
      authorization: delegated ? null : { contractAddress: STATELESS_DELEGATOR, chainId: CHAIN_ID },
      remainingUsdAfter: usd(remaining - amount),
      expiresAt: grant.expiresAt,
    };
  }

  /** Records a buy the session account sent, once its receipt shows this permission redeemed. */
  async reportTrade(id: string, txHash: string): Promise<PermissionGrant> {
    const record = this.recordOr404(id);
    if (!isHex(txHash) || txHash.length !== 66) throw badRequest("txHash", "txHash must be a transaction hash.");
    if (!record.trades.some((t) => same(t.txHash, txHash))) {
      const trade = await this.tradeFrom(record, txHash);
      const fresh = this.records.get(record.id) ?? record;
      if (!fresh.trades.some((t) => same(t.txHash, txHash))) this.records.put({ ...fresh, trades: [...fresh.trades, trade].sort((a, b) => a.blockNumber - b.blockNumber) });
    }
    return this.view(this.records.get(record.id)!, true);
  }

  /** Reads a buy from its receipt: the redemption of this grant, the tUSDC it moved, the shares the principal received. */
  private async tradeFrom(record: PermissionRecord, txHash: Hex): Promise<PermissionTrade> {
    const receipt = await this.o.chain.receipt(txHash);
    if (!receipt) throw notFound("transaction", "That transaction has no receipt yet.", { txHash });
    if (receipt.status !== "success") throw new ApiException("bad_request", "That transaction reverted.", { field: "txHash" });
    const { delegation, terms } = this.parse(record);
    let redeemed = false;
    let spent = 0n;
    let shares = 0n;
    let moved = 0n;
    const movedTo = new Set<Address>();
    let shareToken: Address | null = null;
    const agents = (await Promise.all((await this.o.store.agents()).map((a) => this.o.store.agent(a.name)))).filter((a): a is Agent => a !== null);
    for (const log of receipt.logs) {
      if (same(log.address, DELEGATION_MANAGER)) {
        try {
          const ev = decodeEventLog({ abi: delegationManagerAbi, data: log.data, topics: log.topics as [Hex, ...Hex[]] });
          if (ev.eventName === "RedeemedDelegation" && same(hashDelegation(ev.args.delegation as unknown as Delegation), record.id)) redeemed = true;
        } catch {
          // Another event.
        }
        continue;
      }
      try {
        const ev = decodeEventLog({ abi: erc20Abi, data: log.data, topics: log.topics as [Hex, ...Hex[]] });
        if (ev.eventName !== "Transfer") continue;
        if (same(log.address, terms.token) && same(ev.args.from, delegation.delegator)) {
          if (same(ev.args.to, UNIVERSAL_ROUTER)) spent += ev.args.value;
          else {
            moved += ev.args.value;
            movedTo.add(ev.args.to);
          }
        }
        const listed = agents.find((a) => same(a.share.token, log.address));
        if (listed && same(ev.args.to, delegation.delegator)) {
          shares += ev.args.value;
          shareToken = log.address;
        }
      } catch {
        // Not an ERC-20 transfer.
      }
    }
    if (!redeemed) throw new ApiException("bad_request", "That transaction did not redeem this permission.", { field: "txHash" });
    const agent = agents.find((a) => shareToken && same(a.share.token, shareToken));
    return {
      txHash,
      blockNumber: Number(receipt.blockNumber),
      agent: agent?.name ?? "unknown",
      spentUsd: usd(spent),
      shares: quantity(shares, 18),
      ...(moved > 0n ? { movedUsd: usd(moved), movedTo: [...movedTo] } : {}),
      at: iso(await this.o.chain.blockTime(receipt.blockNumber)),
    };
  }
}

/**
 * Session accounts the market runs, from PERMISSION_AGENTS: comma-separated `address` or
 * `address=name` entries, such as `0xabc…=buyer.vouchmarket.eth`.
 */
export function permissionAgentsFromEnv(env: Record<string, string | undefined>): PermissionAgent[] {
  return (env["PERMISSION_AGENTS"] ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean)
    .flatMap((entry) => {
      const [address = "", name] = entry.split("=").map((x) => x.trim());
      if (!isAddress(address)) return [];
      return [{ address: getAddress(address), name: name || null, description: "Buys agent shares with your permission, through VouchMarket's MCP server." }];
    });
}

/** The service main.ts runs: PERMISSION_AGENTS for the form, PERMISSIONS_FILE to keep grants across restarts. */
export function permissionServiceFromEnv(env: Record<string, string | undefined>, o: { rpcUrls: string[]; store: MarketStore; market: MarketContracts | null; clock: Clock }): PermissionService {
  const file = env["PERMISSIONS_FILE"]?.trim();
  return new PermissionService({ chain: connectPermissionChain(o.rpcUrls), store: o.store, market: o.market, clock: o.clock, agents: permissionAgentsFromEnv(env), ...(file ? { records: new FilePermissionRecords(file) } : {}) });
}

/** Names a revert from the DelegationManager or a caveat enforcer in plain words. */
export function explainRevert(data: Hex): string {
  if (!data || data === "0x") return "the call reverted.";
  try {
    const e = decodeErrorResult({ abi: enforcerErrors, data });
    if (e.errorName === "CannotUseADisabledDelegation") return "the principal revoked it.";
    if (e.errorName === "InvalidDelegate") return "only the session account it was granted to can redeem it.";
    if (e.errorName === "Error") return String(e.args[0]);
    return e.errorName + ".";
  } catch {
    return `revert data ${data.slice(0, 10)}.`;
  }
}
