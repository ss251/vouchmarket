import { erc20Abi, getAddress, isAddress, keccak256, parseUnits, toBytes, zeroAddress, zeroHash, type Abi, type Address, type Hex } from "viem";
import { charterSettlementAbi, universalResolverAbi, erc8004IdentityRegistryAbi, erc8004IdentityRegistryAddress, lbpStrategyAbi, universalResolverAddress, vouchMarketAbi, vouchPriceFeedAbi, feedReadingsOf, type FeedReading } from "@agentic-markets/abis";
import { LAUNCH_STRATEGIES } from "@agentic-markets/agents/strategies";
import { charterSentences, type RawCharter } from "@agentic-markets/ens/charter";
export { charterSentences };
import { decodePaymentPreference, encodeEntry } from "@agentic-markets/ens/erc7930";
import { readRegistrationFile } from "@agentic-markets/ens/erc8004";
import { accountsKey, checkConsent, decodeAccounts, proofKey, type ConsentCheck } from "@agentic-markets/ens/ensip28";
import { PERMIT2 } from "@agentic-markets/fleet/ipo";
import { readInnerOutcomes } from "@bloxchain/sdk";
import type {
  Agent,
  AgentHistory,
  AgentStatus,
  Approval,
  Bid,
  BidStatus,
  Charter,
  Delisting,
  Ens,
  Erc8004Link,
  Fleet,
  Holding,
  HistoryPoint,
  HistoryRange,
  Ipo,
  IpoStatus,
  Market,
  NewStreamEvent,
  Portfolio,
  Position,
  Price,
  PriceHistory,
  SourceState,
  Trade,
  TreasuryRefusal,
  TxRef,
} from "@agentic-markets/api-types";
import { auctionEvents, auctionReads, feedEvents, marketEvents, poolManagerEvents, registryEvents, settlementEvents, stateViewAbi, STATE_VIEW, treasuryEvents } from "./abi.ts";
import type { Chain, ChainLog, NavSample } from "./chain.ts";
import { MAX_LOG_RANGE } from "./chain.ts";
import { isoTime } from "./clock.ts";
import type { Clock } from "./clock.ts";
import type { Deployments } from "./deployments.ts";
import type { EventBus } from "./events.ts";
import { fixed, percentChange, priceText, q96ToUsd, quantity, sharesText, usd, usdText, valueOf } from "./format.ts";
import { newLedger } from "./ledger.ts";
import type { AgentLedger, BidRecord, PricePost } from "./ledger.ts";
import { callOf, decodeCallArguments, decodeMetaCall, decodeRevert, refusalOf } from "./refusals.ts";
import type { MemoryMarketStore } from "./store.ts";

const EXPLORER = "https://sepolia.etherscan.io";
const BLOCK_SECONDS = 12;
const NAV_EVENT_INTERVAL_SECONDS = 10;
const SHARE_DECIMALS = 18;
const QUOTE_DECIMALS = 6;
const ENS_TEXTS = ["alias", "description", "url", "avatar", "agent-context", "agent-endpoint[mcp]", "agent-endpoint[web]", "nav", "holdings", "last-trade", "share-token", "treasury"];
const ENS_DATAS = ["charter-hash", "payment-preference", "vouch-status"];
const REPLAY_ATTEMPTS = 3;
const MAX_SAMPLES = 2000;
const SHARE = 10n ** 18n;

export interface IndexerOptions {
  chain: Chain;
  deployments: Deployments;
  store: MemoryMarketStore;
  bus: EventBus;
  clock: Clock;
  /** The parent name of the fleet. */
  parent?: string;
  /** First block to scan; defaults to the lowest block of the deployments file. */
  startBlock?: bigint;
  /** Seconds the redemption window of a delisted agent stays open, shown as `closesAt`. */
  redemptionWindowSeconds?: number;
  /** This API's public origin, such as https://vouch-api-production-3bd738b5.up.railway.app: an agent-endpoint[mcp] at <origin>/mcp/<label> is this server's own. */
  publicOrigin?: string;
}

interface TokenInfo {
  symbol: string;
  name: string;
  decimals: number;
}

type Pending = NewStreamEvent;
/** Where an event sits on chain: the log's block and index. */
type At = { block: bigint; index: number };
/** A snapshot of chain state at the head belongs after the head block's logs. */
const SNAPSHOT_INDEX = Number.MAX_SAFE_INTEGER;
const pos = (log: ChainLog): At => ({ block: log.blockNumber, index: log.logIndex });

const lower = (a: string) => a.toLowerCase();
const logKey = (log: ChainLog) => `${log.transactionHash}:${log.logIndex}:${log.eventName}`;
const ref = (hash: Hex, block: bigint): TxRef => ({ hash: hash.toLowerCase(), block: Number(block), url: `${EXPLORER}/tx/${hash.toLowerCase()}` });
const bigint = (v: unknown) => v as bigint;
const address = (v: unknown) => getAddress(v as string);
const labelOf = (name: string) => name.split(".")[0]!;
const round2 = (n: number) => Math.round(n * 100) / 100;

/** `momentum-v2` is version 2 of `momentum`; a name without a suffix is version 1. */
export function lineageOf(label: string): { family: string; version: number } {
  const m = /^(.*)-v(\d+)$/.exec(label);
  return m ? { family: m[1]!, version: Number(m[2]) } : { family: label, version: 1 };
}

/**
 * Fills the store and the event bus from the chain. `tick()` scans the blocks since the last tick in
 * ranges of at most 1,000 blocks, then reads the current state; it throws when the chain cannot be
 * read, and the next call starts from the last block that was fully processed.
 */
export class Indexer {
  private readonly o: IndexerOptions;
  private readonly parent: string;
  private cursor: bigint | null = null;
  private readonly agents = new Map<string, AgentLedger>();
  private readonly byShare = new Map<string, AgentLedger>();
  private readonly byTreasury = new Map<string, AgentLedger>();
  private readonly byAuction = new Map<string, AgentLedger>();
  private readonly byPool = new Map<string, AgentLedger>();
  private readonly prices = new Map<string, PricePost[]>();
  private readonly stale = new Set<string>();
  /** What the reporter read for each token in the round behind its newest post or stale mark, by lower-cased token; null when that call carried no readings. */
  private readonly readings = new Map<string, FeedReading | null>();
  private readonly tokens = new Map<string, TokenInfo>();
  private readonly times = new Map<bigint, number>();
  private readonly samples = new Map<string, HistoryPoint[]>();
  /** NAV samples by share, from a chain that keeps them (`navSamples`): the history since listing, across restarts. */
  private readonly navRows = new Map<string, NavSample[]>();
  private readonly navSeen = new Set<string>();
  private readonly seenTxs = new Set<string>();
  /** Logs already applied: a pass that fails after reading a chunk scans that chunk again, and it must not count or publish a log twice. */
  private readonly applied = new Set<string>();
  private lastBuilt: Built[] = [];
  private readonly portfolios = new Map<string, Portfolio>();
  private readonly lastPriceKey = new Map<string, string>();
  private readonly raises = new Map<string, bigint>();
  private readonly registrations = new Map<string, { at: number; entry: Erc8004Entry }>();
  private readonly reverse = new Map<Address, { at: number; name: string | null }>();
  private nextApproval = 1;
  /** Events a pass will publish, each with the log that produced it, so a pass publishes them in chain order. */
  private pending: Array<{ event: Pending; at: At | null }> = [];
  private headTime = 0;

  constructor(options: IndexerOptions) {
    this.o = options;
    this.parent = options.parent ?? "vouchmarket.eth";
    const { deployments } = options;
    for (const a of deployments.agents) {
      const l = this.ledger(a.name);
      l.node = a.node;
      l.resolver = a.resolver;
    }
    for (const t of deployments.treasuries) {
      const l = this.ledger(`${t.label}.${this.parent}`);
      l.treasury = t.account;
      l.owner = t.owner;
      this.byTreasury.set(lower(t.account), l);
    }
  }

  /** The newest block that was fully processed, or null before the first tick. */
  get scanned(): bigint | null {
    return this.cursor;
  }

  private ledger(name: string): AgentLedger {
    let l = this.agents.get(name);
    if (!l) {
      l = newLedger(name, labelOf(name));
      this.agents.set(name, l);
    }
    return l;
  }

  private async timeOf(block: bigint): Promise<number> {
    const cached = this.times.get(block);
    if (cached !== undefined) return cached;
    const t = await this.o.chain.time(block);
    this.times.set(block, t);
    return t;
  }

  private async read<T>(call: { address: Address; abi: Abi | readonly unknown[]; functionName: string; args?: readonly unknown[] }): Promise<T> {
    return (await this.o.chain.read(call as never)) as T;
  }

  private async tryRead<T>(call: { address: Address; abi: Abi | readonly unknown[]; functionName: string; args?: readonly unknown[] }): Promise<T | null> {
    try {
      return await this.read<T>(call);
    } catch {
      return null;
    }
  }

  private async token(address_: Address): Promise<TokenInfo> {
    const key = lower(address_);
    const known = this.tokens.get(key);
    if (known) return known;
    const [symbol, name, decimals] = await Promise.all([
      this.tryRead<string>({ address: address_, abi: erc20Abi, functionName: "symbol" }),
      this.tryRead<string>({ address: address_, abi: erc20Abi, functionName: "name" }),
      this.tryRead<number>({ address: address_, abi: erc20Abi, functionName: "decimals" }),
    ]);
    const info = { symbol: symbol ?? address_, name: name ?? symbol ?? address_, decimals: decimals ?? 18 };
    this.tokens.set(key, info);
    return info;
  }

  private symbolOfStock(token: Address): string | null {
    const stocks = this.o.deployments.market?.stocks ?? {};
    return Object.entries(stocks).find(([, a]) => lower(a) === lower(token))?.[0] ?? null;
  }

  async tick(): Promise<void> {
    const { chain, deployments } = this.o;
    const head = await chain.blockNumber();
    this.headTime = await this.timeOf(head);
    const first = this.cursor === null ? (this.o.startBlock ?? deployments.firstBlock ?? head) : this.cursor + 1n;
    let from = first;
    while (from <= head) {
      const to = from + MAX_LOG_RANGE - 1n > head ? head : from + MAX_LOG_RANGE - 1n;
      await this.scan(from, to);
      this.cursor = to;
      from = to + 1n;
    }
    await this.refresh(head);
  }

  private async logs(addresses: Address[], events: readonly unknown[], from: bigint, to: bigint): Promise<ChainLog[]> {
    if (addresses.length === 0) return [];
    return this.o.chain.logs({ addresses, events: events as never, fromBlock: from, toBlock: to });
  }

  private async scan(from: bigint, to: bigint): Promise<void> {
    const market = this.o.deployments.market;
    const listings = market ? await this.logs([market.market], marketEvents, from, to) : [];
    for (const log of listings) {
      if (log.eventName !== "AgentListed" || this.applied.has(logKey(log))) continue;
      await this.onListed(log);
      this.applied.add(logKey(log));
    }

    if (this.o.chain.navSamples) {
      for (const s of await this.o.chain.navSamples(from, to)) {
        const key = `${lower(s.share)}:${s.blockNumber}`;
        if (this.navSeen.has(key)) continue;
        this.navSeen.add(key);
        const list = this.navRows.get(lower(s.share)) ?? [];
        list.push(s);
        this.navRows.set(lower(s.share), list);
      }
    }

    const auctions = [...this.byAuction.keys()].map(address);
    const treasuries = [...this.byTreasury.keys()].map(address);
    const registries = [...new Set(this.o.deployments.agents.flatMap((a) => (a.registry ? [a.registry] : [])))];
    const [marketLogs, settlementLogs, feedLogs, auctionLogs, poolLogs, treasuryLogs, registryLogs] = await Promise.all([
      Promise.resolve(listings),
      market ? this.logs([market.settlement], settlementEvents, from, to) : [],
      market ? this.logs([market.feed], feedEvents, from, to) : [],
      this.logs(auctions, auctionEvents, from, to),
      market?.poolManager ? this.logs([market.poolManager], poolManagerEvents, from, to) : [],
      this.logs(treasuries, treasuryEvents, from, to),
      this.logs(registries, registryEvents, from, to),
    ]);

    const feedInputs = await this.feedInputs(feedLogs, from, to);
    const all = [...marketLogs, ...settlementLogs, ...feedLogs, ...auctionLogs, ...poolLogs, ...registryLogs].sort((a, b) => Number(a.blockNumber - b.blockNumber) || a.logIndex - b.logIndex);
    const heldApprovedIn = new Map<string, bigint>();
    const liquidations = new Map<string, number>();
    for (const log of all) {
      if (log.eventName !== "Liquidated") continue;
      const key = liquidationKey(log, address(log.args["asset"]));
      liquidations.set(key, (liquidations.get(key) ?? 0) + 1);
    }
    for (const log of all) {
      if (this.applied.has(logKey(log))) continue;
      const time = await this.timeOf(log.blockNumber);
      this.applied.add(logKey(log));
      switch (log.eventName) {
        case "AgentListed":
          break;
        case "BidSubmitted":
          this.onBid(log, time);
          break;
        case "BidExited":
          this.onExit(log);
          break;
        case "TokensClaimed":
          this.byAuction.get(lower(log.address))?.bids.forEach((b, id) => id === String(log.args["bidId"]) && (b.claimed = true));
          break;
        case "Initialize":
          this.onInitialize(log, time);
          break;
        case "PricePosted":
          this.onPrice(log, feedInputs);
          break;
        case "PriceMarkedStale":
          this.onMarkedStale(log, feedInputs);
          break;
        case "TradeSettled":
          this.onSettled(log, time, heldApprovedIn, liquidations);
          break;
        case "TradeHeld":
          this.onHeld(log, time);
          break;
        case "HeldTradeApproved":
          this.onApproved(log, time, heldApprovedIn);
          break;
        case "TradeCancelled":
          this.onCancelled(log, time);
          break;
        case "Liquidated":
          this.onLiquidated(log, time);
          break;
        case "Delisted":
          await this.onDelisted(log, time);
          break;
        case "RedemptionOpened":
          this.onRedemptionOpened(log, time);
          break;
        case "Redeemed":
          this.onRedeemed(log, time);
          break;
        case "LabelUnregistered":
          this.onUnregistered(log, time);
          break;
        default:
          break;
      }
    }
    await this.scanTreasuryCalls(from, to, treasuryLogs);
  }

  private async onListed(log: ChainLog): Promise<void> {
    const a = log.args;
    const name = String(a["name"]);
    const l = this.ledger(name);
    l.node = a["node"] as Hex;
    l.treasury = address(a["treasury"]);
    const sponsor = address(a["sponsor"]);
    const time = await this.timeOf(log.blockNumber);
    l.listing = { node: l.node, share: address(a["share"]), sponsor, auction: address(a["auction"]), poolId: a["poolId"] as Hex, supply: bigint(a["totalSupply"]), block: log.blockNumber, hash: log.transactionHash, time };
    this.byShare.set(lower(l.listing.share), l);
    this.byTreasury.set(lower(l.treasury), l);
    this.byAuction.set(lower(l.listing.auction), l);
    this.byPool.set(lower(l.listing.poolId), l);
    this.emit("fleet", name, time, { kind: "spawned", name, previous: this.previousOf(l) }, pos(log));
  }

  private previousOf(l: AgentLedger): string | null {
    const { family, version } = lineageOf(l.label);
    if (version <= 1) return null;
    const candidates = [version - 1 === 1 ? family : `${family}-v${version - 1}`];
    for (const label of candidates) if (this.agents.has(`${label}.${this.parent}`)) return `${label}.${this.parent}`;
    return null;
  }

  private emit<T extends NewStreamEvent["type"]>(type: T, agent: string | null, timeSec: number, data: Extract<NewStreamEvent, { type: T }>["data"], at: At | null = null): void {
    this.pending.push({ event: { type, time: isoTime(timeSec * 1000), agent, data } as unknown as Pending, at });
  }

  private onBid(log: ChainLog, time: number): void {
    const l = this.byAuction.get(lower(log.address));
    if (!l) return;
    const id = String(log.args["id"]);
    const bid: BidRecord = { id, owner: address(log.args["owner"]), price: bigint(log.args["price"]), amount: bigint(log.args["amount"]), block: log.blockNumber, hash: log.transactionHash, time, filled: null, refund: null, claimed: false };
    l.bids.set(id, bid);
    this.emit("bid", l.name, time, this.bidObject(l, bid, "active", 0n, 0n, null), pos(log));
  }

  private onExit(log: ChainLog): void {
    const l = this.byAuction.get(lower(log.address));
    const bid = l?.bids.get(String(log.args["bidId"]));
    if (!bid) return;
    bid.filled = bigint(log.args["tokensFilled"]);
    bid.refund = bigint(log.args["currencyRefunded"]);
  }

  private onInitialize(log: ChainLog, time: number): void {
    const l = this.byPool.get(lower(String(log.args["id"])));
    if (!l || l.migration) return;
    l.migration = { block: log.blockNumber, hash: log.transactionHash, time };
    this.emit("fleet", l.name, time, { kind: "listed", name: l.name, previous: this.previousOf(l) }, pos(log));
    this.transition(l, "listed", time, pos(log));
  }

  private transition(l: AgentLedger, status: AgentStatus, time: number, at: At | null = null): void {
    if (l.status === status) return;
    this.emit("agent", l.name, time, { agent: l.name, status, previous: l.status }, at);
    l.status = status;
  }

  private onPrice(log: ChainLog, inputs: Map<string, Hex>): void {
    const token = lower(address(log.args["token"]));
    const reading = readingOf(inputs, log, token);
    const list = this.prices.get(token) ?? [];
    this.stale.delete(token);
    this.readings.set(token, reading);
    list.push({ block: log.blockNumber, hash: log.transactionHash, observedAt: Number(log.args["observedAt"]), price: bigint(log.args["price"]), marketOpen: Boolean(log.args["marketOpen"]), stale: false, reading });
    this.prices.set(token, list);
  }

  private onMarkedStale(log: ChainLog, inputs: Map<string, Hex>): void {
    const token = lower(address(log.args["token"]));
    this.stale.add(token);
    this.readings.set(token, readingOf(inputs, log, token));
  }

  /**
   * The inputs of the transactions behind a chunk's feed logs, by lower-cased hash: the reporter appends what it
   * read after each call's arguments. From the chain's record of feed calls when it keeps one, otherwise one
   * transaction read per call not applied yet.
   */
  private async feedInputs(logs: ChainLog[], from: bigint, to: bigint): Promise<Map<string, Hex>> {
    const fresh = logs.filter((l) => !this.applied.has(logKey(l)));
    if (fresh.length === 0) return new Map();
    if (this.o.chain.feedInputs) return this.o.chain.feedInputs(from, to);
    const inputs = new Map<string, Hex>();
    await mapLimit([...new Set(fresh.map((l) => lower(l.transactionHash)))], 8, async (hash) => {
      inputs.set(hash, (await this.o.chain.transaction(hash as Hex)).input);
    });
    return inputs;
  }

  private priceAt(token: Address, block: bigint): PricePost | null {
    const list = this.prices.get(lower(token)) ?? [];
    let found: PricePost | null = null;
    for (const p of list) if (p.block <= block) found = p;
    return found;
  }

  /**
   * A liquidation's swap logs TradeSettled before the settlement logs Liquidated for the same sale; the sale is
   * the liquidation's trade (onLiquidated), so its TradeSettled adds none.
   */
  private onSettled(log: ChainLog, time: number, approvedIn: Map<string, bigint>, liquidations: Map<string, number>): void {
    const l = this.byTreasury.get(lower(address(log.args["treasury"])));
    if (!l) return;
    const sale = liquidationKey(log, address(log.args["tokenIn"]));
    const pending = liquidations.get(sale) ?? 0;
    if (pending > 0) {
      liquidations.set(sale, pending - 1);
      return;
    }
    const quote = this.o.deployments.market!.quote;
    const tokenIn = address(log.args["tokenIn"]);
    const tokenOut = address(log.args["tokenOut"]);
    const buy = lower(tokenIn) === lower(quote);
    const asset = buy ? tokenOut : tokenIn;
    const amountIn = bigint(log.args["amountIn"]);
    const amountOut = bigint(log.args["amountOut"]);
    const symbol = this.symbolOfStock(asset) ?? asset;
    const base = { quantity: quantity(buy ? amountOut : amountIn, SHARE_DECIMALS), notionalUsd: usd(buy ? amountIn : amountOut), fillPriceUsd: usd(bigint(log.args["execPrice"])), reporterPriceUsd: usd(bigint(log.args["feedPrice"])) };
    const heldId = approvedIn.get(log.transactionHash);
    if (heldId !== undefined) {
      const link = l.held.get(String(heldId));
      const trade = link ? l.trades.get(link.tradeId) : undefined;
      if (trade) {
        Object.assign(trade, base, { status: "approved" as const });
        this.emit("trade", l.name, time, trade, pos(log));
      }
      return;
    }
    const id = `${log.transactionHash}:${log.logIndex}`;
    const trade: Trade = {
      id,
      agent: l.name,
      side: buy ? "buy" : "sell",
      symbol,
      token: asset,
      ...base,
      path: "auto",
      status: "filled",
      reason: `${buy ? "Bought" : "Sold"} ${sharesText(base.quantity)} ${symbol} for ${usdText(base.notionalUsd)} USDC at ${priceText(base.fillPriceUsd!)}.`,
      rule: { id: "unreported", inputs: {} },
      realMarket: null,
      refusal: null,
      approval: null,
      tx: ref(log.transactionHash, log.blockNumber),
      time: isoTime(time * 1000),
    };
    l.trades.set(id, trade);
    this.emit("trade", l.name, time, trade, pos(log));
  }

  private approvalFor(l: AgentLedger, kind: "trade" | "liquidation", time: number, hash: Hex, block: bigint, summary: string, trade: Trade | null): Approval {
    const id = `apr_${this.nextApproval++}`;
    const approval: Approval = {
      id,
      kind,
      agent: l.name,
      treasury: l.treasury!,
      approvers: [],
      role: "guardian",
      status: "pending",
      trade,
      summary,
      requestedAt: isoTime(time * 1000),
      expiresAt: isoTime(time * 1000),
      decidedAt: null,
      decidedBy: null,
      request: ref(hash, block),
      decision: null,
    };
    l.approvals.set(id, approval);
    return approval;
  }

  private onHeld(log: ChainLog, time: number): void {
    const l = this.byTreasury.get(lower(address(log.args["treasury"])));
    if (!l) return;
    const asset = address(log.args["asset"]);
    const buy = Boolean(log.args["buy"]);
    const amountIn = bigint(log.args["amountIn"]);
    const symbol = this.symbolOfStock(asset) ?? asset;
    const price = this.priceAt(asset, log.blockNumber)?.price ?? 0n;
    const notional = buy ? amountIn : valueOf(amountIn, price, SHARE_DECIMALS);
    const qty = buy ? (price === 0n ? 0n : (amountIn * SHARE) / price) : amountIn;
    const id = `${log.transactionHash}:${log.logIndex}`;
    const trade: Trade = {
      id,
      agent: l.name,
      side: buy ? "buy" : "sell",
      symbol,
      token: asset,
      quantity: quantity(qty, SHARE_DECIMALS),
      notionalUsd: usd(notional),
      fillPriceUsd: null,
      reporterPriceUsd: usd(price),
      path: "held",
      status: "held",
      reason: `${buy ? "Wants to buy" : "Wants to sell"} ${usdText(usd(notional))} USDC of ${symbol}, above the automatic limit.`,
      rule: { id: "unreported", inputs: {} },
      realMarket: null,
      refusal: null,
      approval: null,
      tx: ref(log.transactionHash, log.blockNumber),
      time: isoTime(time * 1000),
    };
    const approval = this.approvalFor(l, "trade", time, log.transactionHash, log.blockNumber, `${l.label} wants to ${trade.side} ${usdText(trade.notionalUsd)} USDC of ${symbol}, above its automatic limit.`, trade);
    trade.approval = { id: approval.id, status: "pending" };
    l.trades.set(id, trade);
    l.held.set(String(log.args["id"]), { tradeId: id, approvalId: approval.id });
    this.emit("trade", l.name, time, trade, pos(log));
    this.emit("approval", l.name, time, approval, pos(log));
  }

  private heldOf(log: ChainLog): { l: AgentLedger; trade: Trade; approval: Approval } | null {
    const heldId = String(log.args["id"]);
    for (const l of this.agents.values()) {
      const link = l.held.get(heldId);
      const trade = link && l.trades.get(link.tradeId);
      const approval = link && l.approvals.get(link.approvalId);
      if (link && trade && approval) return { l, trade, approval };
    }
    return null;
  }

  private onApproved(log: ChainLog, time: number, approvedIn: Map<string, bigint>): void {
    const found = this.heldOf(log);
    if (!found) return;
    approvedIn.set(log.transactionHash, bigint(log.args["id"]));
    Object.assign(found.approval, { status: "approved", decidedAt: isoTime(time * 1000), decidedBy: address(log.args["guardian"]), decision: ref(log.transactionHash, log.blockNumber) });
    found.trade.approval = { id: found.approval.id, status: "approved" };
    this.emit("approval", found.l.name, time, found.approval, pos(log));
  }

  private onCancelled(log: ChainLog, time: number): void {
    const found = this.heldOf(log);
    if (!found) return;
    Object.assign(found.approval, { status: "denied", decidedAt: isoTime(time * 1000), decision: ref(log.transactionHash, log.blockNumber) });
    found.trade.status = "denied";
    found.trade.approval = { id: found.approval.id, status: "denied" };
    this.emit("approval", found.l.name, time, found.approval, pos(log));
    this.emit("trade", found.l.name, time, found.trade, pos(log));
  }

  private onLiquidated(log: ChainLog, time: number): void {
    const l = this.byTreasury.get(lower(address(log.args["treasury"])));
    if (!l) return;
    const asset = address(log.args["asset"]);
    const amountIn = bigint(log.args["amountIn"]);
    const amountOut = bigint(log.args["amountOut"]);
    l.liquidations.push({ asset, amountIn, amountOut, block: log.blockNumber, hash: log.transactionHash, time });
    const symbol = this.symbolOfStock(asset) ?? asset;
    const id = `${log.transactionHash}:${log.logIndex}`;
    const price = amountIn === 0n ? 0n : (amountOut * SHARE) / amountIn;
    const trade: Trade = {
      id,
      agent: l.name,
      side: "sell",
      symbol,
      token: asset,
      quantity: quantity(amountIn, SHARE_DECIMALS),
      notionalUsd: usd(amountOut),
      fillPriceUsd: usd(price),
      reporterPriceUsd: usd(this.priceAt(asset, log.blockNumber)?.price ?? 0n),
      path: "liquidation",
      status: "filled",
      reason: `The guardian sold the whole ${symbol} balance after delisting.`,
      rule: { id: "liquidation", inputs: {} },
      realMarket: null,
      refusal: null,
      approval: null,
      tx: ref(log.transactionHash, log.blockNumber),
      time: isoTime(time * 1000),
    };
    l.trades.set(id, trade);
    this.emit("trade", l.name, time, trade, pos(log));
  }

  private async onDelisted(log: ChainLog, time: number): Promise<void> {
    if (lower(log.address) !== lower(this.o.deployments.market!.market)) return;
    const l = [...this.agents.values()].find((a) => a.node && lower(a.node) === lower(String(log.args["node"])));
    if (!l) return;
    const by = log.transactionFrom ?? (await this.o.chain.transaction(log.transactionHash)).from;
    l.delist = { block: log.blockNumber, hash: log.transactionHash, time, reason: Number(log.args["reason"]), navPerShare: bigint(log.args["navPerShare"]), by };
    this.transition(l, "delisting", time, pos(log));
    const approval = this.approvalFor(l, "liquidation", time, log.transactionHash, log.blockNumber, `${l.label} was delisted: the guardian approves selling its holdings.`, null);
    l.approvals.set(approval.id, approval);
    this.emit("approval", l.name, time, approval, pos(log));
    this.emit("delisting", l.name, time, this.delistingObject(l, false)!, pos(log));
  }

  private onRedemptionOpened(log: ChainLog, time: number): void {
    const l = [...this.agents.values()].find((a) => a.node && lower(a.node) === lower(String(log.args["node"])));
    if (!l) return;
    l.redemption = { block: log.blockNumber, hash: log.transactionHash, time, pot: bigint(log.args["pot"]), outstanding: bigint(log.args["outstandingShares"]), payoutPerShare: bigint(log.args["payoutPerShare"]) };
    this.transition(l, "redeemable", time, pos(log));
    const liquidation = [...l.approvals.values()].find((a) => a.kind === "liquidation");
    if (liquidation && liquidation.status === "pending") {
      const sale = l.liquidations[l.liquidations.length - 1];
      Object.assign(liquidation, { status: "approved", decidedAt: isoTime((sale?.time ?? time) * 1000), decision: sale ? ref(sale.hash, sale.block) : null });
      this.emit("approval", l.name, time, liquidation, pos(log));
    }
    this.emit("delisting", l.name, time, this.delistingObject(l, true)!, pos(log));
  }

  private onRedeemed(log: ChainLog, time: number): void {
    const l = [...this.agents.values()].find((a) => a.node && lower(a.node) === lower(String(log.args["node"])));
    if (!l) return;
    l.redeems.push({ holder: address(log.args["holder"]), shares: bigint(log.args["shares"]), payout: bigint(log.args["payout"]), block: log.blockNumber, time });
    const d = this.delistingObject(l, true);
    if (d) this.emit("delisting", l.name, time, d, pos(log));
  }

  /** An ENSv2 token id is the label's hash with its low 32 bits replaced by a version, so the name is matched on the rest. */
  private onUnregistered(log: ChainLog, time: number): void {
    const id = bigint(log.args["tokenId"]) >> 32n;
    const registry = lower(log.address);
    const entry = this.o.deployments.agents.find((a) => a.registry && lower(a.registry) === registry && BigInt(keccak256(toBytes(a.label))) >> 32n === id);
    const l = entry ? this.agents.get(entry.name) : undefined;
    if (!l) return;
    l.nameRemoved = { block: log.blockNumber, hash: log.transactionHash, time };
    const d = this.delistingObject(l, l.redemption !== null);
    if (d) this.emit("delisting", l.name, time, d, pos(log));
  }

  private async scanTreasuryCalls(from: bigint, to: bigint, logs: ChainLog[]): Promise<void> {
    const candidates = new Set<Hex>();
    for (const log of logs) if (log.eventName === "TransactionEvent" && Number(log.args["status"]) === 6) candidates.add(log.transactionHash);
    const treasuries = new Set(this.byTreasury.keys());
    if (this.o.chain.transactionsTo && treasuries.size > 0) {
      for (const hash of await this.o.chain.transactionsTo([...treasuries].map(address), from, to)) candidates.add(hash);
    } else if (treasuries.size > 0) {
      const numbers: bigint[] = [];
      for (let n = from; n <= to; n++) numbers.push(n);
      await mapLimit(numbers, 8, async (n) => {
        const block = await this.o.chain.block(n);
        for (const tx of block.transactions) if (tx.to && treasuries.has(lower(tx.to))) candidates.add(tx.hash);
      });
    }
    const ordered = [...candidates].filter((h) => !this.seenTxs.has(h));
    const found = await Promise.all(ordered.map((hash) => this.treasuryCall(hash)));
    for (const item of found.flat().sort((a, b) => Number(a.block - b.block) || a.refusal.id.localeCompare(b.refusal.id))) {
      item.ledger.refusals.set(item.refusal.id, item.refusal);
      if (item.trade) item.ledger.trades.set(item.trade.id, item.trade);
      const at = { block: item.block, index: item.logIndex };
      this.emit("treasury_refused", item.ledger.name, item.time, item.refusal, at);
      if (item.trade) this.emit("trade", item.ledger.name, item.time, item.trade, at);
    }
    for (const hash of ordered) this.seenTxs.add(hash);
  }

  private async treasuryCall(hash: Hex): Promise<Array<{ ledger: AgentLedger; refusal: TreasuryRefusal; trade: Trade | null; block: bigint; logIndex: number; time: number }>> {
    const { chain, deployments } = this.o;
    const [receipt, tx] = await Promise.all([chain.receipt(hash), chain.transaction(hash)]);
    const ledger = tx.to ? this.byTreasury.get(lower(tx.to)) : undefined;
    const call = decodeMetaCall(tx.input);
    if (!ledger || !call || !tx.to) return [];
    const failures: Array<{ logIndex: number; outcome: "reverted" | "failed"; revert: ReturnType<typeof decodeRevert> }> = [];
    if (receipt.status === "reverted") {
      let raw: Hex | null = null;
      for (let attempt = 0; attempt < REPLAY_ATTEMPTS && raw === null; attempt++) raw = await chain.replay({ from: tx.from, to: tx.to, data: tx.input, blockNumber: receipt.blockNumber });
      failures.push({ logIndex: 0, outcome: "reverted", revert: raw ? decodeRevert(raw) : null });
    } else {
      const outcomes = readInnerOutcomes({ logs: receipt.logs }, { address: tx.to, abi: charterSettlementAbi as Abi });
      for (const o of outcomes) {
        if (o.statusName !== "FAILED") continue;
        const id = "0x" + o.txId.toString(16).padStart(64, "0");
        const log = [...receipt.logs].reverse().find((l) => lower(l.address) === lower(tx.to!) && lower(l.topics[1] ?? "") === id);
        failures.push({ logIndex: log?.logIndex ?? 0, outcome: "failed", revert: o.result ? decodeRevert(o.result) : null });
      }
    }
    const time = await this.timeOf(receipt.blockNumber);
    const kind = callOf(call.selector);
    const args = decodeCallArguments(kind, call.params);
    const isTrade = kind === "trade" || kind === "requestTrade";
    const subject = isTrade ? args.asset : call.target;
    const info = subject ? await this.token(subject) : null;
    const symbol = subject ? this.symbolOfStock(subject) ?? info?.symbol ?? null : null;
    const decimals = isTrade ? (args.buy ? QUOTE_DECIMALS : SHARE_DECIMALS) : info?.decimals ?? 18;
    return failures.map((f) => {
      const refusal = refusalOf(f.revert, symbol);
      const id = `${hash}:${f.logIndex}`;
      const out: TreasuryRefusal = {
        id,
        agent: ledger.name,
        treasury: tx.to!,
        signer: call.signer,
        signerRole: "other",
        call: kind,
        target: call.target,
        symbol,
        to: args.to,
        amount: args.amount === null ? null : quantity(args.amount, decimals),
        outcome: f.outcome,
        refusal,
        tx: ref(hash, receipt.blockNumber),
        time: isoTime(time * 1000),
      };
      let trade: Trade | null = null;
      if (isTrade && args.asset && args.amount !== null && args.buy !== null && deployments.market) {
        const price = this.priceAt(args.asset, receipt.blockNumber)?.price ?? 0n;
        const notional = args.buy ? args.amount : valueOf(args.amount, price, SHARE_DECIMALS);
        const qty = args.buy ? (price === 0n ? 0n : (args.amount * SHARE) / price) : args.amount;
        trade = {
          id,
          agent: ledger.name,
          side: args.buy ? "buy" : "sell",
          symbol: symbol ?? args.asset,
          token: args.asset,
          quantity: quantity(qty, SHARE_DECIMALS),
          notionalUsd: usd(notional),
          fillPriceUsd: null,
          reporterPriceUsd: usd(price),
          path: kind === "trade" ? "auto" : "held",
          status: "refused",
          reason: `Tried to ${args.buy ? "buy" : "sell"} ${usdText(usd(notional))} USDC of ${symbol ?? args.asset}.`,
          rule: { id: "unreported", inputs: {} },
          realMarket: null,
          refusal,
          approval: null,
          tx: out.tx,
          time: out.time,
        };
      }
      return { ledger, refusal: out, trade, block: receipt.blockNumber, logIndex: f.logIndex, time };
    });
  }

  private delistingObject(l: AgentLedger, liquidated: boolean): Delisting | null {
    const d = l.delist;
    const m = this.o.deployments.market;
    if (!d || !m) return null;
    const approval = [...l.approvals.values()].find((a) => a.kind === "liquidation");
    const settled = l.redemption !== null || liquidated;
    const proceeds = l.liquidations.reduce((s, x) => s + x.amountOut, 0n);
    const redeemed = l.redeems.reduce((s, x) => s + x.shares, 0n);
    const paid = l.redeems.reduce((s, x) => s + x.payout, 0n);
    const next = this.nextOf(l);
    return {
      reason: d.reason === 1 ? "nav_floor" : "guardian_halt",
      message:
        d.reason === 1
          ? `NAV per share fell to ${priceText(usd(d.navPerShare))} USDC, below the charter's floor.`
          : `The guardian halted the agent at a NAV per share of ${priceText(usd(d.navPerShare))} USDC.`,
      triggeredAt: isoTime(d.time * 1000),
      triggeredBy: d.by,
      trigger: ref(d.hash, d.block),
      liquidation: {
        status: settled ? "settled" : "pending_approval",
        approvalId: approval?.id ?? "",
        proceedsUsd: usd(settled ? proceeds : 0n),
        settledAt: settled ? isoTime((l.liquidations[l.liquidations.length - 1]?.time ?? l.redemption?.time ?? d.time) * 1000) : null,
      },
      redemption: l.redemption
        ? {
            contract: m.market,
            payoutPerShareUsd: usd(l.redemption.payoutPerShare),
            redeemedShares: quantity(redeemed, SHARE_DECIMALS),
            remainingShares: quantity(l.redemption.outstanding > redeemed ? l.redemption.outstanding - redeemed : 0n, SHARE_DECIMALS),
            paidUsd: usd(paid),
            holdersPaid: new Set(l.redeems.map((r) => r.holder)).size,
            closesAt: isoTime((l.redemption.time + (this.o.redemptionWindowSeconds ?? 172_800)) * 1000),
          }
        : null,
      nameRemovedAt: l.nameRemoved ? isoTime(l.nameRemoved.time * 1000) : null,
      replacement: next?.name ?? null,
    };
  }

  private nextOf(l: AgentLedger): AgentLedger | null {
    const { family, version } = lineageOf(l.label);
    for (const other of this.agents.values()) {
      const o = lineageOf(other.label);
      if (o.family === family && o.version === version + 1 && other.listing) return other;
    }
    return null;
  }

  private async blockTimeFor(block: bigint, head: bigint): Promise<number> {
    return block <= head ? this.timeOf(block) : this.headTime + Number(block - head) * BLOCK_SECONDS;
  }

  private async readEns(l: AgentLedger): Promise<{ addr: Address | null; texts: Record<string, string>; datas: Record<string, Hex>; resolver: Address; consents: ConsentCheck[] | null } | null> {
    try {
      const link = this.ensip25Key(l);
      const chainId = this.o.deployments.chainId;
      const listingKey = accountsKey(chainId);
      const r = await this.o.chain.records(l.name, { coinTypes: [60n], texts: link ? [...ENS_TEXTS, link] : ENS_TEXTS, datas: [...ENS_DATAS, listingKey] });
      const raw = r.addresses["60"];
      const addr = raw && raw !== "0x" && raw.length === 42 ? getAddress(raw) : null;
      const datas = Object.fromEntries(Object.entries(r.datas).filter(([, v]) => v !== "0x")) as Record<string, Hex>;
      let consents: ConsentCheck[] | null = null;
      if (datas[listingKey] && l.node) {
        let listed: Address[] = [];
        try {
          listed = decodeAccounts(datas[listingKey]);
        } catch {
          consents = [];
        }
        if (listed.length) {
          const proofs = await this.o.chain.records(l.name, { datas: listed.map((a) => proofKey(chainId, a)) });
          for (const [k, v] of Object.entries(proofs.datas)) if (v !== "0x") datas[k] = v as Hex;
          const node = l.node;
          consents = await Promise.all(listed.map((account) => checkConsent({ node, accountChainId: BigInt(chainId), account, proof: proofs.datas[proofKey(chainId, account)] as Hex | undefined, recordsChainId: chainId, nowSeconds: BigInt(this.headTime) })));
        }
      }
      return { addr, resolver: r.resolver, texts: Object.fromEntries(Object.entries(r.texts).filter(([, v]) => v !== "")), datas, consents };
    } catch {
      return null;
    }
  }

  private agentIdOf(l: AgentLedger): string | null {
    return this.o.deployments.agents.find((a) => a.name === l.name)?.agentId ?? null;
  }

  /** ENSIP-25's text key on the name for the agent's ERC-8004 entry: the registry as an ERC-7930 address, then the id. */
  private ensip25Key(l: AgentLedger): string | null {
    const id = this.agentIdOf(l);
    return id ? `agent-registration[${encodeEntry({ chainId: BigInt(this.o.deployments.chainId), token: erc8004IdentityRegistryAddress })}][${id}]` : null;
  }

  /** Primary names, read at most once every five minutes per address. */
  private async primaryNames(addresses: Address[]): Promise<Record<Address, string>> {
    const found = await Promise.all(
      [...new Set(addresses.filter((a) => a !== zeroAddress).map((a) => getAddress(a)))].map(async (a) => {
        const cached = this.reverse.get(a);
        let name = cached && this.o.clock.now() - cached.at < 300_000 ? cached.name : undefined;
        if (name === undefined) {
          const r = await this.tryRead<readonly [string, Address, Address]>({ address: universalResolverAddress, abi: universalResolverAbi, functionName: "reverse", args: [a, 60n] });
          name = r?.[0] || null;
          this.reverse.set(a, { at: this.o.clock.now(), name });
        }
        return [a, name] as const;
      }),
    );
    const out: Record<Address, string> = {};
    for (const [a, name] of found) if (name) out[a] = name;
    return out;
  }

  /** The agent's IdentityRegistry entry, read at most once a minute. */
  private async readErc8004(l: AgentLedger): Promise<Erc8004Entry | null> {
    const agentId = this.agentIdOf(l);
    if (!agentId) return null;
    const cached = this.registrations.get(agentId);
    if (cached && this.o.clock.now() - cached.at < 60_000) return cached.entry;
    const call = (functionName: "tokenURI" | "ownerOf" | "getAgentWallet") => this.tryRead<string>({ address: erc8004IdentityRegistryAddress, abi: erc8004IdentityRegistryAbi, functionName, args: [BigInt(agentId)] });
    const [uri, owner, wallet] = await Promise.all([call("tokenURI"), call("ownerOf"), call("getAgentWallet")]);
    const entry: Erc8004Entry = { agentId, uri, owner: owner ? getAddress(owner) : null, wallet: wallet && wallet !== zeroAddress ? getAddress(wallet) : null };
    if (uri !== null) this.registrations.set(agentId, { at: this.o.clock.now(), entry });
    return entry;
  }

  private async refresh(head: bigint): Promise<void> {
    const { deployments, store, bus } = this.o;
    const m = deployments.market;
    const live = await this.readLive(head);
    const built: Built[] = [];
    const failed: string[] = [];
    await mapLimit([...this.agents.values()], 4, async (l) => {
      try {
        built.push(await this.build(l, head, live));
      } catch {
        failed.push(l.name);
      }
    });
    built.sort((a, b) => a.agent.name.localeCompare(b.agent.name));

    const counts: Market["counts"] = { scheduled: 0, auction: 0, ended: 0, listed: 0, delisting: 0, redeemable: 0, closed: 0, failed: 0 };
    let navTotal = 0n;
    let raisedTotal = 0n;
    let paidTotal = 0n;
    for (const b of built) {
      counts[b.agent.status]++;
      if (b.agent.status === "listed" && b.navQuote !== null) navTotal += b.navQuote;
      if (b.raised !== null) raisedTotal += b.raised;
      paidTotal += b.ledger.redeems.reduce((s, r) => s + r.payout, 0n);
    }

    for (const b of built) this.store(b, head);
    const prices = [...live.values()].map((p) => this.priceObject(p, built));
    for (const p of prices) {
      store.upsertPrice(p);
      this.storePriceHistory(p);
    }
    const marketOpen = [...live.values()].some((p) => p.marketOpen);
    const market: Market = {
      name: this.parent,
      chainId: deployments.chainId,
      marketOpen,
      counts,
      totals: { navUsd: usd(navTotal), raisedUsd: usd(raisedTotal), paidOutUsd: usd(paidTotal) },
      contracts: {
        liquidityLauncher: m?.launcher ?? null,
        lbpStrategy: m?.lbpStrategy ?? null,
        poolManager: m?.poolManager ?? null,
        permit2: PERMIT2,
        usdc: m?.quote ?? null,
        charterSettlement: m?.settlement ?? null,
        priceReporter: m?.reporter ?? null,
        identityRegistry: erc8004IdentityRegistryAddress,
        universalResolver: universalResolverAddress,
      },
      explorer: EXPLORER,
    };
    store.setMarket(market);
    const fleet: Fleet = {
      parent: this.parent,
      agents: built.map((b) => ({ name: b.agent.name, status: b.agent.status, version: b.agent.version, previous: b.agent.lineage.previous })),
    };
    store.setFleet(fleet);
    this.lastBuilt = built;
    this.portfolios.clear();
    this.o.store.setPortfolioReader((address) => this.portfolioOf(address as Address));
    store.setHealth({ ok: failed.length === 0, block: Number(head), sources: { sepolia: failed.length === 0 ? "ok" : "degraded", priceFeed: priceFeedState([...live.values()], this.headTime) } });
    store.setAsOf({ block: Number(head), time: isoTime(this.headTime * 1000), stale: failed.length > 0 });

    const queue = this.inChainOrder([...this.pending, ...this.derivedEvents(built, prices, head)]);
    this.pending = [];
    for (const e of queue) bus.publish(e.event);
    if (failed.length > 0) throw new Error(`${failed.length} agent(s) could not be read`);
  }

  /**
   * A pass's events in chain order: each carries the block it happened in and its place there, so a fill, a refusal,
   * a status change and a price posted in the same pass are numbered together and a feed read in order never steps
   * back in time. A snapshot with no place of its own keeps its emission order, after the positioned ones.
   */
  private inChainOrder(queued: Array<{ event: Pending; at: At | null }>): Array<{ event: Pending; at: At | null }> {
    const positioned = queued.filter((q) => q.at !== null).map((q, i) => ({ q, i }));
    positioned.sort((a, b) => Number(a.q.at!.block - b.q.at!.block) || a.q.at!.index - b.q.at!.index || a.i - b.i);
    const rest = queued.filter((q) => q.at === null);
    return [...positioned.map((x) => x.q), ...rest];
  }

  private derivedEvents(built: Built[], prices: Price[], head: bigint): Array<{ event: Pending; at: At | null }> {
    const out: Array<{ event: Pending; at: At | null }> = [];
    /** A snapshot of chain state as it stands at the head: it belongs after anything the head's block holds. */
    const snapshot = { block: head, index: SNAPSHOT_INDEX };
    const since = (value: number | null) => isoTime(Math.min(value ?? this.headTime, this.headTime) * 1000);
    const now = isoTime(this.headTime * 1000);
    for (const b of built) {
      const l = b.ledger;
      if (l.status !== b.agent.status) {
        out.push({ event: { type: "agent", time: since(statusSince(l, b.ipo, b.agent.status)), agent: l.name, data: { agent: l.name, status: b.agent.status, previous: l.status } }, at: atBlock(statusBlock(l, b.ipo, b.agent.status), snapshot) });
        l.status = b.agent.status;
      }
      if (b.ipo && l.ipoStatus !== b.ipo.status) {
        out.push({ event: { type: "ipo", time: since(statusSince(l, b.ipo, b.ipo.status)), agent: l.name, data: b.ipo }, at: atBlock(statusBlock(l, b.ipo, b.ipo.status), snapshot) });
        l.ipoStatus = b.ipo.status;
      }
      if (b.agent.nav && b.navKey !== l.navKey && this.headTime - l.navEventAt >= NAV_EVENT_INTERVAL_SECONDS) {
        out.push({ event: { type: "nav", time: now, agent: l.name, data: { agent: l.name, nav: b.agent.nav, sharePriceUsd: b.agent.sharePriceUsd, premiumPct: b.agent.premiumPct, returnPct: b.agent.returnPct, alphaPct: b.agent.alphaPct } }, at: snapshot });
        l.navKey = b.navKey;
        l.navEventAt = this.headTime;
      }
    }
    for (const p of prices) {
      const key = p.priceUsd + (p.onChain?.updatedAt ?? "");
      if (this.lastPriceKey.get(p.symbol) === key) continue;
      this.lastPriceKey.set(p.symbol, key);
      out.push({ event: { type: "price", time: now, agent: null, data: p }, at: snapshot });
    }
    return out;
  }

  private async readLive(head: bigint): Promise<Map<string, LivePrice>> {
    const m = this.o.deployments.market;
    if (!m) return new Map();
    const read = await Promise.all(
      Object.entries(m.stocks).map(async ([symbol, token]): Promise<[string, LivePrice]> => {
        const [raw, info, slot] = await Promise.all([
          this.read<{ price: bigint; updatedAt: bigint; marketOpen: boolean; stale: boolean }>({ address: m.feed, abi: vouchPriceFeedAbi, functionName: "priceOf", args: [token] }),
          this.token(token),
          m.pools[symbol] ? this.tryRead<readonly [bigint, number, number, number]>({ address: STATE_VIEW, abi: stateViewAbi, functionName: "getSlot0", args: [m.pools[symbol]] }) : Promise.resolve(null),
        ]);
        const stockIsToken0 = lower(token) < lower(m.quote);
        return [
          symbol,
          {
            symbol,
            token,
            info,
            price: raw.price,
            updatedAt: Number(raw.updatedAt),
            marketOpen: raw.marketOpen,
            stale: raw.stale || this.stale.has(lower(token)),
            spot: slot && slot[0] > 0n ? spotPrice(slot[0], stockIsToken0) : null,
            poolId: m.pools[symbol] ?? null,
          },
        ];
      }),
    );
    return new Map(read);
  }

  private roleOf(l: AgentLedger, signer: Address, guardian: Address | null, operator: Address | null): TreasuryRefusal["signerRole"] {
    const s = lower(signer);
    if ((l.owner && s === lower(l.owner)) || (l.listing && s === lower(l.listing.sponsor))) return "sponsor";
    if (guardian && s === lower(guardian)) return "guardian";
    if (operator && s === lower(operator)) return "agent";
    return "other";
  }

  private async build(l: AgentLedger, head: bigint, live: Map<string, LivePrice>): Promise<Built> {
    const { deployments } = this.o;
    const m = deployments.market;
    const listing = l.listing;
    const treasury = l.treasury;
    const [ens, registration] = await Promise.all([this.readEns(l), this.readErc8004(l)]);
    const erc8004 = registration ? erc8004Verdict({ name: l.name, chainId: deployments.chainId, entry: registration, linkRecord: ens?.texts[this.ensip25Key(l)!] }) : null;
    const quoteInfo = m ? await this.token(m.quote) : null;

    let charterRaw: RawCharter | null = null;
    let charterHash: Hex = ("0x" + "0".repeat(64)) as Hex;
    let spent = 0n;
    let cash = 0n;
    let balances: Array<{ token: Address; amount: bigint }> = [];
    if (m && treasury) {
      const raw = await this.tryRead<RawCharter>({ address: m.settlement, abi: charterSettlementAbi, functionName: "charterOf", args: [treasury] });
      if (raw && raw.guardian !== zeroAddress) {
        charterRaw = raw;
        const [hash, s] = await Promise.all([
          this.read<Hex>({ address: m.settlement, abi: charterSettlementAbi, functionName: "charterHash", args: [treasury] }),
          this.read<bigint>({ address: m.settlement, abi: charterSettlementAbi, functionName: "spentToday", args: [treasury] }),
        ]);
        charterHash = hash;
        spent = s;
        balances = await Promise.all(raw.assets.map(async (token) => ({ token, amount: await this.read<bigint>({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [treasury] }) })));
      }
      cash = await this.read<bigint>({ address: m.quote, abi: erc20Abi, functionName: "balanceOf", args: [treasury] });
    }

    const assets = charterRaw ? await Promise.all(charterRaw.assets.map(async (token) => ({ symbol: this.symbolOfStock(token) ?? (await this.token(token)).symbol, token, maxWeightPct: charterRaw!.maxWeightBps / 100 }))) : [];
    const charter: Charter = charterRaw
      ? {
          hash: charterHash,
          plain: charterSentences(charterRaw, assets.map((a) => a.symbol)),
          assets,
          autoLimitUsd: usd(charterRaw.maxTradeQuote),
          dailyLimitUsd: usd(charterRaw.dailyLimitQuote),
          spentTodayUsd: usd(spent),
          bandOpenBps: charterRaw.bandBpsOpen,
          bandClosedBps: charterRaw.bandBpsClosed,
          navFloorPerShareUsd: usd(charterRaw.navFloorPerShare),
          expiresAt: isoTime(Number(charterRaw.expiry) * 1000),
          settlement: m!.settlement,
        }
      : { hash: charterHash, plain: [], assets: [], autoLimitUsd: usd(0n), dailyLimitUsd: usd(0n), spentTodayUsd: usd(0n), bandOpenBps: 0, bandClosedBps: 0, navFloorPerShareUsd: usd(0n), expiresAt: isoTime(0), settlement: m?.settlement ?? zeroAddress };

    const guardian = charterRaw?.guardian ?? null;
    for (const r of l.refusals.values()) r.signerRole = this.roleOf(l, r.signer as Address, guardian, ens?.addr ?? null);
    for (const a of l.approvals.values()) {
      a.approvers = guardian ? [guardian] : [];
      if (charterRaw) a.expiresAt = charter.expiresAt;
      if (a.status === "approved" && a.decidedBy === null) a.decidedBy = guardian;
      if (a.status === "pending" && charterRaw && Number(charterRaw.expiry) < this.headTime) a.status = "expired";
      if (a.trade) a.trade.approval = { id: a.id, status: a.status };
    }

    const share = listing ? await this.readShare(l, head, cash) : null;

    const spyLive = live.get("tSPY");
    const spyThen = l.migration && spyLive ? this.priceAt(spyLive.token, l.migration.block)?.price ?? null : null;
    const returnPct = share?.ipoPrice != null && share.navPerShare !== null ? percentChange(share.navPerShare, share.ipoPrice) : null;
    const spyPct = share && spyLive && spyThen ? percentChange(spyLive.price, spyThen) : null;
    const alpha = returnPct !== null && spyPct !== null ? round2(returnPct - spyPct) : null;
    const premium = share?.sharePrice != null && share.navPerShare ? percentChange(share.sharePrice, share.navPerShare) : null;

    const holdings = this.holdings(l, balances, assets, live, share?.navQuote ?? null);
    this.patchReasons(l, ens?.texts["last-trade"]);

    const filled = [...l.trades.values()].filter((x) => (x.status === "filled" || x.status === "approved") && x.path !== "liquidation").sort((a, b) => Date.parse(b.time) - Date.parse(a.time));
    const lastTrade = filled[0] ? { side: filled[0].side, symbol: filled[0].symbol, notionalUsd: filled[0].notionalUsd, reason: filled[0].reason, time: filled[0].time } : null;

    const assetsGone = balances.every((b) => b.amount === 0n);
    const delisting = this.delistingObject(l, l.delist !== null && assetsGone);
    const status = share?.status ?? "scheduled";

    const nav = share?.nav ?? null;
    const lineage = { previous: this.previousOf(l), next: this.nextOf(l)?.name ?? null };
    const { family, version } = lineageOf(l.label);
    const operator = ens?.addr ?? zeroAddress;
    const sponsor = listing?.sponsor ?? l.owner ?? zeroAddress;
    const names = await this.primaryNames([operator, sponsor, guardian ?? zeroAddress]);
    const agent: Agent = {
      name: l.name,
      label: l.label,
      version,
      status,
      lineage,
      strategy: strategyOf(l.label, family, ens?.texts ?? {}),
      operator,
      treasury: { address: treasury ?? zeroAddress, kind: "bloxchain-basic-account", url: `${EXPLORER}/address/${treasury ?? zeroAddress}`, sponsor, guardian: guardian ?? zeroAddress },
      share: share ? share.token : { token: zeroAddress, symbol: l.label.toUpperCase(), decimals: SHARE_DECIMALS, totalSupply: "0", outstanding: "0" },
      pool: share?.pool ?? null,
      listedAt: l.migration ? isoTime(l.migration.time * 1000) : null,
      ipoPriceUsd: share?.ipoPrice != null ? usd(share.ipoPrice) : null,
      sharePriceUsd: share?.sharePrice != null ? usd(share.sharePrice) : null,
      nav,
      premiumPct: premium,
      returnPct,
      spyReturnPct: spyPct,
      alphaPct: alpha,
      holdings,
      charter,
      ens: this.ensObject(l, ens, charter, quoteInfo, erc8004?.check ?? null),
      erc8004: erc8004?.link ?? null,
      names,
      mcpEndpoint: ens?.texts["agent-endpoint[mcp]"] ?? null,
      lastTrade,
      delisting,
    };

    if (this.o.chain.navSamples) {
      if (m && spyThen && share?.ipoPrice != null) this.samples.set(l.name, this.historyFrom(l, share.ipoPrice, spyThen, m.quote));
    } else if (nav && share?.navPerShare != null && spyLive && spyThen && share.ipoPrice != null) {
      this.pushSample(l.name, { time: isoTime(this.headTime * 1000), navPerShareUsd: nav.navPerShareUsd, sharePriceUsd: agent.sharePriceUsd, spyIndex: usd((share.ipoPrice * spyLive.price) / spyThen) });
    }
    return {
      ledger: l,
      agent,
      ipo: share?.ipo ?? null,
      bids: share?.bids ?? [],
      navQuote: status === "listed" ? share?.navQuote ?? null : null,
      raised: share?.result ? share.raisedQuote : null,
      navKey: nav ? nav.navUsd + "|" + nav.navPerShareUsd + "|" + (agent.sharePriceUsd ?? "") : "",
      band: charterRaw ? (live.get("tSPY")?.marketOpen ? charterRaw.bandBpsOpen : charterRaw.bandBpsClosed) : null,
      shares: share?.tokenAddress ?? null,
      navPerShareQuote: share?.navPerShare ?? null,
      sharePriceQuote: share?.sharePrice ?? null,
    };
  }

  private holdings(l: AgentLedger, balances: Array<{ token: Address; amount: bigint }>, assets: Charter["assets"], live: Map<string, LivePrice>, navQuote: bigint | null): Holding[] {
    const out: Holding[] = [];
    for (const b of balances) {
      if (b.amount === 0n) continue;
      const asset = assets.find((a) => lower(a.token) === lower(b.token));
      const symbol = asset?.symbol ?? b.token;
      const price = live.get(symbol)?.price ?? 0n;
      const value = valueOf(b.amount, price, SHARE_DECIMALS);
      let qty = 0n;
      let cost = 0n;
      const fills = [...l.trades.values()].filter((x) => x.symbol === symbol && (x.status === "filled" || x.status === "approved")).sort((a, b2) => Date.parse(a.time) - Date.parse(b2.time));
      for (const f of fills) {
        const q = toUnits(f.quantity, SHARE_DECIMALS);
        const n = toUnits(f.notionalUsd, QUOTE_DECIMALS);
        if (f.side === "buy") {
          qty += q;
          cost += n;
        } else if (qty > 0n) {
          const sold = q > qty ? qty : q;
          cost -= (cost * sold) / qty;
          qty -= sold;
        }
      }
      out.push({
        symbol,
        name: live.get(symbol)?.info.name ?? symbol,
        token: b.token,
        quantity: quantity(b.amount, SHARE_DECIMALS),
        priceUsd: usd(price),
        valueUsd: usd(value),
        weightPct: navQuote && navQuote > 0n ? round2(Number((value * 10_000n) / navQuote) / 100) : 0,
        maxWeightPct: asset?.maxWeightPct ?? 0,
        costUsd: usd(cost),
        pnlUsd: usd(value - cost),
      });
    }
    return out;
  }

  private patchReasons(l: AgentLedger, lastTrade: string | undefined): void {
    const match = lastTrade ? /^(buy|sell) (\S+) (\d+) USDC: (.+)$/.exec(lastTrade) : null;
    if (!match) return;
    const latest = [...l.trades.values()].filter((x) => x.status === "filled" && x.path === "auto").sort((a, b) => Date.parse(b.time) - Date.parse(a.time))[0];
    if (latest && latest.side === match[1] && latest.symbol === match[2] && Math.round(Number(latest.notionalUsd)) === Number(match[3])) latest.reason = match[4]!;
  }

  private ensObject(l: AgentLedger, ens: Awaited<ReturnType<Indexer["readEns"]>>, charter: Charter, quote: TokenInfo | null, registered: Ens["checks"][number] | null): Ens {
    const onChainHash = charter.hash !== "0x" + "0".repeat(64) ? charter.hash : null;
    const named = ens?.datas["charter-hash"] ?? null;
    let fee: boolean | null = null;
    let feeDetail = "The name has no payment-preference record.";
    if (ens?.datas["payment-preference"]) {
      try {
        const assets = decodePaymentPreference(ens.datas["payment-preference"]);
        fee = assets.some((a) => a.chainId === BigInt(this.o.deployments.chainId));
        feeDetail = fee ? "A payment preference names an asset on Sepolia." : "No payment preference names an asset on Sepolia.";
      } catch (e) {
        feeDetail = (e as Error).message;
      }
    }
    void quote;
    const hashCheck: Ens["checks"][number] =
      onChainHash && named
        ? { id: "charter-hash", label: "Charter on the name matches the treasury's", ok: lower(named) === lower(onChainHash), detail: lower(named) === lower(onChainHash) ? `${short(named)} on both.` : `The name carries ${short(named)}, the treasury ${short(onChainHash)}.` }
        : { id: "charter-hash", label: "Charter on the name matches the treasury's", ok: null, detail: named ? "The treasury has not adopted a charter." : "The name has no charter-hash record." };
    return {
      name: l.name,
      resolver: ens?.resolver ?? l.resolver ?? zeroAddress,
      appUrl: `https://sepolia.app.ens.domains/${l.name}`,
      records: { addr: ens?.addr ?? zeroAddress, text: ens?.texts ?? {}, data: ens?.datas ?? {} },
      checks: [
        registered ?? { id: "erc8004", label: ERC8004_LABEL, ok: false, detail: "The agent has no ERC-8004 registration." },
        accountsCheck(ens?.consents ?? null, ens?.addr ?? null),
        hashCheck,
        endpointCheck(ens?.texts ?? {}, l.label, this.o.publicOrigin),
        { id: "fee-asset", label: "Fee asset (ENSIP-31)", ok: fee, detail: feeDetail },
      ],
    };
  }
  private priceObject(p: LivePrice, built: Built[]): Price {
    const posts = this.prices.get(lower(p.token)) ?? [];
    const last = posts[posts.length - 1];
    const bands = built.map((b) => b.band).filter((x): x is number => x !== null);
    const seen = servedReading(this.readings.get(lower(p.token)) ?? null);
    return {
      symbol: p.symbol,
      name: p.info.name,
      token: p.token,
      priceUsd: usd(p.price),
      sources: seen.sources,
      divergenceBps: seen.divergenceBps,
      stale: p.stale,
      marketOpen: p.marketOpen,
      bandBps: bands.length ? Math.max(...bands.map((b) => b)) : 0,
      onChain: p.updatedAt > 0 ? { priceUsd: usd(p.price), updatedAt: isoTime(p.updatedAt * 1000), tx: last ? ref(last.hash, last.block) : ref(zeroHash, 0n) } : null,
      pool: p.poolId && p.spot !== null ? { poolId: p.poolId, spotUsd: usd(p.spot) } : null,
    };
  }

  private storePriceHistory(p: Price): void {
    const posts = this.prices.get(lower(p.token)) ?? [];
    for (const [range, seconds] of RANGES) {
      const floor = seconds === null ? 0 : this.headTime - seconds;
      const points = posts
        .filter((x) => x.observedAt >= floor)
        .map((x) => {
          const { sources } = servedReading(x.reading);
          return { time: isoTime(x.observedAt * 1000), priceUsd: usd(x.price), robinhoodUsd: sources.robinhood?.priceUsd ?? null, hyperliquidUsd: sources.hyperliquid?.priceUsd ?? null, stale: x.stale };
        });
      this.o.store.setPriceHistory(p.symbol, range, { points } satisfies PriceHistory);
    }
  }

  private store(b: Built, head: bigint): void {
    const { store } = this.o;
    const l = b.ledger;
    store.upsertAgent(b.agent);
    store.setTrades(l.name, [...l.trades.values()]);
    store.setRefusals(l.name, [...l.refusals.values()]);
    if (b.ipo) store.upsertIpo(b.ipo);
    store.setBids(l.name, b.bids);
    for (const a of l.approvals.values()) store.upsertApproval(a);
    const samples = this.samples.get(l.name) ?? [];
    for (const [range, seconds] of RANGES) {
      const floor = seconds === null ? 0 : this.headTime - seconds;
      store.setHistory(l.name, { range, points: samples.filter((s) => Date.parse(s.time) / 1000 >= floor) } satisfies AgentHistory);
    }
    void head;
  }

  /**
   * The history since listing from the chain's NAV samples: each point holds what a live sample at that block
   * would (the NAV per share by the same rule as the agent's, the pool price until delisting, tSPY scaled to the
   * IPO price), and a point equal to the one before is dropped, as pushSample drops it.
   */
  private historyFrom(l: AgentLedger, ipoPrice: bigint, spyThen: bigint, quote: Address): HistoryPoint[] {
    const listing = l.listing;
    if (!listing || !l.migration) return [];
    const shareIsToken0 = lower(listing.share) < lower(quote);
    const out: HistoryPoint[] = [];
    for (const s of this.navRows.get(lower(listing.share)) ?? []) {
      if (s.blockNumber < l.migration.block || s.spyPrice === null) continue;
      const redemption = l.redemption && l.redemption.block <= s.blockNumber ? l.redemption : null;
      const delist = l.delist && l.delist.block <= s.blockNumber ? l.delist : null;
      const navPerShare = redemption ? redemption.payoutPerShare : s.navPerShare ?? delist?.navPerShare ?? null;
      if (navPerShare === null) continue;
      const sharePrice = !delist && s.sqrtPriceX96 !== null && s.sqrtPriceX96 > 0n ? spotPrice(s.sqrtPriceX96, shareIsToken0) : null;
      const point: HistoryPoint = { time: isoTime(s.blockTimestamp * 1000), navPerShareUsd: usd(navPerShare), sharePriceUsd: sharePrice !== null ? usd(sharePrice) : null, spyIndex: usd((ipoPrice * s.spyPrice) / spyThen) };
      const last = out[out.length - 1];
      if (last && last.navPerShareUsd === point.navPerShareUsd && last.sharePriceUsd === point.sharePriceUsd && last.spyIndex === point.spyIndex) continue;
      out.push(point);
    }
    return out;
  }

  private pushSample(name: string, point: HistoryPoint): void {
    const list = this.samples.get(name) ?? [];
    const last = list[list.length - 1];
    if (last && last.navPerShareUsd === point.navPerShareUsd && last.sharePriceUsd === point.sharePriceUsd && last.spyIndex === point.spyIndex) return;
    list.push(point);
    if (list.length > MAX_SAMPLES) list.shift();
    this.samples.set(name, list);
  }

  private bidObject(l: AgentLedger, b: BidRecord, status: BidStatus, filled: bigint, spent: bigint, refund: bigint | null): Bid {
    return {
      id: b.id,
      agent: l.name,
      bidder: b.owner,
      budgetUsd: usd(b.amount),
      maxPriceUsd: q96ToUsd(b.price),
      status,
      filledShares: quantity(filled, SHARE_DECIMALS),
      spentUsd: usd(spent),
      refundUsd: refund === null ? null : usd(refund),
      placed: ref(b.hash, b.block),
      time: isoTime(b.time * 1000),
    };
  }

  private async raiseToTreasury(l: AgentLedger): Promise<bigint> {
    const known = this.raises.get(l.name);
    if (known !== undefined) return known;
    const m = this.o.deployments.market!;
    const receipt = await this.o.chain.receipt(l.migration!.hash);
    const padded = "0x" + lower(l.treasury!).slice(2).padStart(64, "0");
    let total = 0n;
    for (const log of receipt.logs) {
      if (lower(log.address) === lower(m.quote) && lower(log.topics[0] ?? "") === TRANSFER_TOPIC && lower(log.topics[2] ?? "") === padded) total += BigInt(log.data);
    }
    this.raises.set(l.name, total);
    return total;
  }

  private async readShare(l: AgentLedger, head: bigint, cash: bigint): Promise<ShareView> {
    const m = this.o.deployments.market!;
    const listing = l.listing!;
    const treasury = l.treasury!;
    const at = listing.auction;
    const auction = <T>(functionName: string) => this.tryRead<T>({ address: at, abi: auctionReads, functionName });
    const erc = <T>(token: Address, functionName: string, args: readonly unknown[] = []) => this.tryRead<T>({ address: token, abi: erc20Abi, functionName, args });
    const [start, end, floor, tick, forSale, cleared, raised, clearing, graduated, required, init, info, supply, treasuryShares, nps, outstandingRead, pos, listed, slot] = await Promise.all([
      auction<bigint>("startBlock"),
      auction<bigint>("endBlock"),
      auction<bigint>("floorPrice"),
      auction<bigint>("tickSpacing"),
      auction<bigint>("totalSupply"),
      auction<bigint>("totalCleared"),
      auction<bigint>("currencyRaised"),
      auction<bigint>("clearingPrice"),
      auction<boolean>("isGraduated"),
      auction<bigint>("requiredCurrencyRaised"),
      m.lbpStrategy ? this.tryRead<{ reservedTokenAmountForLP: bigint }>({ address: m.lbpStrategy, abi: lbpStrategyAbi, functionName: "initializers", args: [at] }) : Promise.resolve(null),
      this.token(listing.share),
      erc<bigint>(listing.share, "totalSupply"),
      erc<bigint>(listing.share, "balanceOf", [treasury]),
      this.tryRead<bigint>({ address: m.market, abi: vouchMarketAbi, functionName: "navPerShare", args: [listing.share] }),
      this.tryRead<bigint>({ address: m.market, abi: vouchMarketAbi, functionName: "outstandingShares", args: [listing.share] }),
      this.tryRead<readonly [bigint, bigint]>({ address: m.market, abi: vouchMarketAbi, functionName: "poolPositionAmounts", args: [listing.share] }),
      this.tryRead<{ sharePool: { fee: number; hooks: Address } }>({ address: m.market, abi: vouchMarketAbi, functionName: "listingOf", args: [listing.share] }),
      this.tryRead<readonly [bigint, number, number, number]>({ address: STATE_VIEW, abi: stateViewAbi, functionName: "getSlot0", args: [listing.poolId] }),
    ]);
    if (start === null || end === null || floor === null || tick === null || forSale === null || cleared === null || raised === null || clearing === null) throw new Error(`${l.name}: the auction cannot be read`);
    l.auctionBlocks = { start, end };

    const startsAt = await this.blockTimeFor(start, head);
    const endsAt = await this.blockTimeFor(end, head);
    const over = head >= end;
    const ok = graduated ?? raised >= (required ?? 0n);
    const ipoStatus: IpoStatus = l.migration ? "listed" : head < start ? "scheduled" : !over ? "auction" : ok ? "ended" : "failed";
    const owners = new Set([...l.bids.values()].map((b) => b.owner));

    let result: Ipo["result"] = null;
    if (l.migration) {
      const toTreasury = await this.raiseToTreasury(l);
      result = { finalPriceUsd: q96ToUsd(clearing), raisedUsd: usd(raised), toTreasuryUsd: usd(toTreasury), toPoolUsd: usd(raised > toTreasury ? raised - toTreasury : 0n), poolId: listing.poolId, migration: ref(l.migration.hash, l.migration.block) };
    }
    const ipo: Ipo = {
      agent: l.name,
      status: ipoStatus,
      auction: at,
      launcher: m.launcher ?? zeroAddress,
      strategy: m.lbpStrategy ?? zeroAddress,
      token: listing.share,
      currency: m.quote,
      startsAt: isoTime(startsAt * 1000),
      endsAt: isoTime(endsAt * 1000),
      sharesForSale: quantity(forSale, SHARE_DECIMALS),
      poolShares: quantity(init?.reservedTokenAmountForLP ?? 0n, SHARE_DECIMALS),
      floorPriceUsd: q96ToUsd(floor),
      tickSizeUsd: q96ToUsd(tick),
      clearingPriceUsd: q96ToUsd(clearing),
      soldShares: quantity(cleared, SHARE_DECIMALS),
      soldPct: forSale > 0n ? Math.round(Number((cleared * 10_000n) / forSale) / 100) : 0,
      raisedUsd: usd(raised),
      minRaiseUsd: usd(required ?? 0n),
      bidders: owners.size,
      raiseTo: treasury,
      result,
    };

    const bids = [...l.bids.values()].map((b) => {
      const status: BidStatus = b.claimed ? "claimed" : over ? "claimable" : b.price >= clearing ? "active" : "outbid";
      if (b.filled !== null) return this.bidObject(l, b, status, b.filled, b.amount - (b.refund ?? 0n), b.refund);
      const estimate = clearing > 0n && b.price >= clearing ? (b.amount * 2n ** 96n) / clearing : 0n;
      return this.bidObject(l, b, status, estimate, estimate > 0n ? b.amount : 0n, null);
    });

    const delisted = l.delist !== null;
    const outside = (supply ?? listing.supply) - (treasuryShares ?? 0n);
    const outstanding = l.redemption ? l.redemption.outstanding : l.migration ? outstandingRead ?? outside : outside;
    const navPerShare = !l.migration ? null : l.redemption ? l.redemption.payoutPerShare : nps ?? l.delist?.navPerShare ?? null;
    const navQuote = navPerShare === null ? null : (navPerShare * outstanding) / SHARE;
    const nav = navPerShare !== null && navQuote !== null ? { navUsd: usd(navQuote), navPerShareUsd: usd(navPerShare), cashUsd: usd(cash), holdingsUsd: usd(navQuote > cash ? navQuote - cash : 0n), sharesOutstanding: quantity(outstanding, SHARE_DECIMALS), time: isoTime(this.headTime * 1000) } : null;
    const sharePrice = l.migration && !delisted && slot && slot[0] > 0n ? spotPrice(slot[0], lower(listing.share) < lower(m.quote)) : null;
    const liquidity = l.migration && !delisted && pos ? pos[0] + (sharePrice !== null ? (pos[1] * sharePrice) / SHARE : 0n) : 0n;
    const pool = l.migration ? { poolId: listing.poolId, hook: listed ? getAddress(listed.sharePool.hooks) : zeroAddress, currency: m.quote, feeBps: listed ? Math.round(listed.sharePool.fee / 100) : 0, halted: delisted, liquidityUsd: usd(liquidity) } : null;

    const status = agentStatus({ ipoStatus, delisted, redemption: l.redemption, redeemed: l.redeems.reduce((s, r) => s + r.shares, 0n) });

    return {
      status,
      ipo,
      bids,
      token: { token: listing.share, symbol: info.symbol, decimals: SHARE_DECIMALS, totalSupply: quantity(supply ?? listing.supply, SHARE_DECIMALS), outstanding: quantity(outstanding, SHARE_DECIMALS) },
      tokenAddress: listing.share,
      pool,
      nav,
      navPerShare,
      navQuote,
      ipoPrice: l.migration && cleared > 0n ? (raised * SHARE) / cleared : null,
      sharePrice,
      result,
      raisedQuote: raised,
    };
  }
  /** The portfolio of any address: its USDC, its share balances read from the chain, its bids and the approvals waiting on it. Read once per index pass. */
  async portfolioOf(who: Address): Promise<Portfolio | null> {
    const m = this.o.deployments.market;
    if (!m) return null;
    const cached = this.portfolios.get(who);
    if (cached) return cached;
    const built = this.lastBuilt;
    const usdc = (await this.tryRead<bigint>({ address: m.quote, abi: erc20Abi, functionName: "balanceOf", args: [who] })) ?? 0n;
    const balances = new Map<string, bigint>();
    await Promise.all(built.map(async (b) => b.shares && balances.set(lower(b.shares), (await this.tryRead<bigint>({ address: b.shares!, abi: erc20Abi, functionName: "balanceOf", args: [who] })) ?? 0n)));
    const portfolio = buildPortfolio(who, built, usdc, balances);
    if (built === this.lastBuilt) this.portfolios.set(who, portfolio);
    return portfolio;
  }
}

/** A holder's portfolio from the indexed agents and the balances read for it. */
export function buildPortfolio(who: Address, built: Built[], usdc: bigint, balances: ReadonlyMap<string, bigint>): Portfolio {
  const positions: Position[] = [];
  const bids: Bid[] = [];
  const approvals: Approval[] = [];
  let value = 0n;
  let pnl = 0n;
  for (const b of built) {
    if (!b.shares) continue;
    bids.push(...b.bids.filter((x) => x.bidder === who));
    for (const a of b.ledger.approvals.values()) if (a.status === "pending" && a.approvers.includes(who)) approvals.push(a);
    const bal = balances.get(lower(b.shares)) ?? 0n;
    if (bal === 0n) continue;
    const unit = b.navPerShareQuote ?? toUnits(b.ipo?.result?.finalPriceUsd ?? b.ipo?.clearingPriceUsd ?? "0", QUOTE_DECIMALS);
    const navValue = (bal * unit) / SHARE;
    const halted = b.sharePriceQuote === null;
    const worth = halted ? navValue : (bal * b.sharePriceQuote!) / SHARE;
    const cost = [...b.ledger.bids.values()].filter((x) => x.owner === who).reduce((s, x) => s + (x.filled !== null ? x.amount - (x.refund ?? 0n) : x.amount), 0n);
    const gain = worth - cost;
    const redemption = b.ledger.redemption;
    positions.push({
      agent: b.agent.name,
      status: b.agent.status,
      shares: quantity(bal, SHARE_DECIMALS),
      sharePriceUsd: halted ? null : usd(b.sharePriceQuote!),
      valueUsd: usd(worth),
      navValueUsd: usd(navValue),
      costUsd: usd(cost),
      pnlUsd: usd(gain),
      pnlPct: cost > 0n ? round2(Number((gain * 10_000n) / cost) / 100) : 0,
      redeemable: redemption ? { payoutUsd: usd((bal * redemption.payoutPerShare) / SHARE), open: true } : null,
    });
    value += worth;
    pnl += gain;
  }
  return { address: who, usdcBalance: usd(usdc), valueUsd: usd(value), pnlUsd: usd(pnl), positions, bids, approvals };
}

const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const RANGES: ReadonlyArray<readonly [HistoryRange, number | null]> = [
  ["1h", 3600],
  ["1d", 86_400],
  ["7d", 604_800],
  ["all", null],
];

interface LivePrice {
  symbol: string;
  token: Address;
  info: TokenInfo;
  price: bigint;
  updatedAt: number;
  marketOpen: boolean;
  stale: boolean;
  spot: bigint | null;
  poolId: Hex | null;
}

interface ShareView {
  status: AgentStatus;
  ipo: Ipo;
  bids: Bid[];
  token: Agent["share"];
  tokenAddress: Address;
  pool: Agent["pool"];
  nav: Agent["nav"];
  navPerShare: bigint | null;
  navQuote: bigint | null;
  ipoPrice: bigint | null;
  sharePrice: bigint | null;
  result: Ipo["result"];
  raisedQuote: bigint;
}

export interface Built {
  ledger: AgentLedger;
  agent: Agent;
  ipo: Ipo | null;
  bids: Bid[];
  navQuote: bigint | null;
  raised: bigint | null;
  navKey: string;
  band: number | null;
  shares: Address | null;
  navPerShareQuote: bigint | null;
  sharePriceQuote: bigint | null;
}

const short = (hex: string) => hex.slice(0, 6) + "…" + hex.slice(-4);

/** Parses a decimal string into integer units of `decimals` places. */
function toUnits(value: string, decimals: number): bigint {
  const [whole = "0", frac = ""] = value.split(".");
  return BigInt(whole + frac.padEnd(decimals, "0").slice(0, decimals));
}

/** Quote units per whole asset from a pool's sqrt price. */
export function spotPrice(sqrtPriceX96: bigint, assetIsToken0: boolean): bigint {
  const squared = sqrtPriceX96 * sqrtPriceX96;
  const q192 = 2n ** 192n;
  return assetIsToken0 ? (squared * SHARE) / q192 : (q192 * SHARE) / squared;
}

/** Seconds within which every stock's feed post counts as fresh, and past which a feed with no newer post counts as down. The reporter posts every 60 s. */
export const FEED_FRESH_SECONDS = 180;
export const FEED_DOWN_SECONDS = 900;

/** VouchPriceFeed's state at chain time \`now\` (seconds): ok while every stock has an unstale post at most FEED_FRESH_SECONDS old, down when none has posted within FEED_DOWN_SECONDS, degraded between. */
export function priceFeedState(prices: ReadonlyArray<{ updatedAt: number; stale: boolean }>, now: number): SourceState {
  const ages = prices.filter((p) => p.updatedAt > 0).map((p) => now - p.updatedAt);
  if (ages.length === 0 || Math.min(...ages) > FEED_DOWN_SECONDS) return "down";
  return prices.every((p) => p.updatedAt > 0 && !p.stale && now - p.updatedAt <= FEED_FRESH_SECONDS) ? "ok" : "degraded";
}

/** An agent's status: what redemption and delisting have made of it, else its IPO's status, so the agent and IPO routes never disagree. */
/** A redemption is closed once what is left would pay nothing: an auction's rounding can leave a few wei of shares in the auction contract. */
const ERC8004_LABEL = "Registered agent (ERC-8004, linked by ENSIP-25)";

export interface Erc8004Entry {
  agentId: string;
  /** tokenURI, or null when it could not be read. */
  uri: string | null;
  owner: Address | null;
  wallet: Address | null;
}

const NETWORKS: Record<number, string> = { 1: "ethereum", 11155111: "sepolia", 8453: "base", 84532: "base-sepolia" };

/**
 * ENSIP-25 holds when both directions agree: the registry's file lists the ENS name as a service, and the
 * name carries agent-registration[<registry>][<id>]. An inactive entry fails, with the file's own reason.
 */
export function erc8004Verdict(o: { name: string; chainId: number; entry: Erc8004Entry; linkRecord: string | undefined }): { link: Erc8004Link; check: Ens["checks"][number] } {
  const { agentId } = o.entry;
  const file = o.entry.uri === null ? null : readRegistrationFile(o.entry.uri);
  const namesIt = file?.services.some((s) => s.name === "ENS" && s.endpoint.toLowerCase() === o.name.toLowerCase()) ?? false;
  const linksBack = (o.linkRecord ?? "") !== "";
  const network = NETWORKS[o.chainId] ?? String(o.chainId);
  const link: Erc8004Link = {
    registry: erc8004IdentityRegistryAddress,
    agentId,
    active: file?.active ?? false,
    linked: namesIt && linksBack,
    owner: o.entry.owner ?? zeroAddress,
    agentWallet: o.entry.wallet,
    url: `https://8004scan.io/agents/${network}/${agentId}`,
  };
  const where = `Agent ${agentId} in the ${network === "sepolia" ? "Sepolia " : ""}IdentityRegistry`;
  const check = (ok: boolean | null, detail: string) => ({ link, check: { id: "erc8004", label: ERC8004_LABEL, ok, detail } });
  if (!file) return check(null, `${where} has a registration file the server cannot read.`);
  if (!file.active) return check(false, `${where} is inactive: ${file.description.split(/(?<=\.) /)[0]}`);
  if (!namesIt) return check(false, `${where} does not list ${o.name} as its ENS name.`);
  if (!linksBack) return check(false, `${where} names this ENS name, but the name has no ENSIP-25 agent-registration record for it.`);
  return check(true, `${where} names this ENS name, and the name's ENSIP-25 record links back.`);
}

const NO_TREASURY = "The treasury is not listed: its Bloxchain account cannot validate a signature under ERC-1271, so it cannot consent.";

/** ENSIP-28: every account the name lists has consented to it. The id stays treasury-consent for clients that key on it. */
export function accountsCheck(consents: ConsentCheck[] | null, operator: Address | null): Ens["checks"][number] {
  const label = "Accounts listed with consent (ENSIP-28)";
  const id = "treasury-consent";
  if (consents === null) return { id, label, ok: null, detail: `The name lists no accounts. ${NO_TREASURY}` };
  if (consents.length === 0) return { id, label, ok: false, detail: "The name's accounts listing cannot be read." };
  const failed = consents.find((c) => !c.ok);
  if (failed && !failed.ok) return { id, label, ok: false, detail: `${failed.account} is listed, but ${failed.reason}.` };
  const who = (a: Address) => (operator && a === operator ? `The agent's own key ${a}` : a);
  const until = (c: ConsentCheck) => (c.ok && c.expiresAt > 0n ? `, valid until ${isoTime(Number(c.expiresAt) * 1000).slice(0, 10)}` : "");
  const listed = consents.map((c) => `${who(c.account)} is listed with its signed consent${until(c)}`).join("; ");
  return { id, label, ok: true, detail: `${listed}. ${NO_TREASURY}` };
}

/** ENSIP-26: the name publishes at least one agent-endpoint. An MCP endpoint is listed, not called. */
export function endpointCheck(texts: Record<string, string>, agentLabel: string, publicOrigin?: string): Ens["checks"][number] {
  const label = "Agent endpoint (ENSIP-26)";
  const mcp = texts["agent-endpoint[mcp]"];
  const web = texts["agent-endpoint[web]"];
  const ours = mcp && publicOrigin ? (() => { try { const u = new URL(mcp); return u.origin === new URL(publicOrigin).origin && u.pathname.replace(/\/$/, "") === `/mcp/${agentLabel}`; } catch { return false; } })() : false;
  if (mcp && ours) return { id: "endpoint", label, ok: true, detail: `agent-endpoint[mcp] is ${mcp}, this API's MCP server for the agent (Streamable HTTP, read-only tools).` };
  if (mcp) return { id: "endpoint", label, ok: null, detail: `agent-endpoint[mcp] is ${mcp}; the server does not call it.` };
  if (web) return { id: "endpoint", label, ok: true, detail: `agent-endpoint[web] is ${web}. The name lists no MCP endpoint.` };
  return { id: "endpoint", label, ok: false, detail: "The name has no agent-endpoint record." };
}

/** The strategy as packages/agents runs it; an agent it does not know is described by its name's description, then the first line of its agent-context. */
export function strategyOf(label: string, family: string, texts: Record<string, string>): Agent["strategy"] {
  const known = LAUNCH_STRATEGIES[label];
  if (known) return { id: family, summary: known.summary, rules: [...known.rules] };
  const context = (texts["agent-context"] ?? "").split("\n").find((line) => line.trim() !== "" && !line.startsWith("#")) ?? "";
  return { id: family, summary: texts["description"] ?? context, rules: [] };
}

/** A status change's place in its block, or the head's snapshot when the ledger does not hold the block. */
function atBlock(block: bigint | null, snapshot: At): At {
  return block === null ? snapshot : { block, index: 0 };
}

/**
 * The block an agent's or its IPO's status took effect in: the same event statusSince names, by block. Null when the
 * ledger does not hold it.
 */
export function statusBlock(l: AgentLedger, ipo: Ipo | null, status: AgentStatus): bigint | null {
  switch (status) {
    case "closed":
      return l.redeems[l.redeems.length - 1]?.block ?? l.redemption?.block ?? null;
    case "redeemable":
      return l.redemption?.block ?? null;
    case "delisting":
      return l.delist?.block ?? null;
    case "listed":
      return l.migration?.block ?? null;
    case "ended":
    case "failed":
      return l.auctionBlocks?.end ?? null;
    case "auction":
      return l.auctionBlocks?.start ?? null;
    case "scheduled":
      return l.listing?.block ?? null;
  }
}

/**
 * The block time an agent's or its IPO's status took effect: the redemption that closed it, the redemption's
 * opening, the delisting, the pool's initialization (listed), the auction's end (ended, failed) or start, or the
 * listing (scheduled). Null when the ledger does not hold it.
 */
export function statusSince(l: AgentLedger, ipo: Ipo | null, status: AgentStatus): number | null {
  switch (status) {
    case "closed":
      return l.redeems[l.redeems.length - 1]?.time ?? l.redemption?.time ?? null;
    case "redeemable":
      return l.redemption?.time ?? null;
    case "delisting":
      return l.delist?.time ?? null;
    case "listed":
      return l.migration?.time ?? null;
    case "ended":
    case "failed":
      return seconds(ipo?.endsAt);
    case "auction":
      return seconds(ipo?.startsAt);
    case "scheduled":
      return l.listing?.time ?? null;
  }
}

function seconds(iso: string | undefined): number | null {
  const ms = iso === undefined ? NaN : Date.parse(iso);
  return Number.isFinite(ms) ? ms / 1000 : null;
}

/** One sale's TradeSettled and Liquidated share the transaction, the treasury, the asset sold and the amount received. */
function liquidationKey(log: ChainLog, asset: Address): string {
  return `${log.transactionHash}:${lower(address(log.args["treasury"]))}:${lower(asset)}:${bigint(log.args["amountOut"])}`;
}

export function agentStatus(s: { ipoStatus: IpoStatus; delisted: boolean; redemption: { outstanding: bigint; payoutPerShare: bigint } | null; redeemed: bigint }): AgentStatus {
  if (s.redemption) {
    const left = s.redemption.outstanding > s.redeemed ? s.redemption.outstanding - s.redeemed : 0n;
    return (left * s.redemption.payoutPerShare) / SHARE > 0n ? "redeemable" : "closed";
  }
  if (s.delisted) return "delisting";
  return s.ipoStatus;
}


/** What the reporter read for `token` in the call behind a feed log; null when the call's input carries no readings. */
function readingOf(inputs: Map<string, Hex>, log: ChainLog, token: string): FeedReading | null {
  const input = inputs.get(lower(log.transactionHash));
  return (input && feedReadingsOf(input)?.get(token)) ?? null;
}

/** A reading as the API serves it: prices with six places, ISO times and a checksummed pool; a source whose price, time or pool does not parse is null. */
function servedReading(r: FeedReading | null): Pick<Price, "sources" | "divergenceBps"> {
  const rh = r?.robinhood ? { priceUsd: decimal6(r.robinhood.priceUsd), kind: r.robinhood.kind, pool: poolRef(r.robinhood.pool), time: iso(r.robinhood.time) } : null;
  const hl = r?.hyperliquid ? { priceUsd: decimal6(r.hyperliquid.priceUsd), time: iso(r.hyperliquid.time) } : null;
  return {
    sources: {
      robinhood: rh?.priceUsd && rh.pool && rh.time ? { priceUsd: rh.priceUsd, kind: rh.kind, pool: rh.pool, time: rh.time } : null,
      hyperliquid: hl?.priceUsd && hl.time ? { priceUsd: hl.priceUsd, time: hl.time } : null,
    },
    divergenceBps: r && r.divergenceBps !== null ? Math.round(r.divergenceBps) : null,
  };
}

const decimal6 = (text: string): string | null => (/^\d+(\.\d+)?$/.test(text) ? usd(parseUnits(text, 6)) : null);
const iso = (text: string): string | null => (Number.isNaN(Date.parse(text)) ? null : isoTime(Date.parse(text)));
const poolRef = (text: string): Address | Hex | null => (isAddress(text, { strict: false }) ? getAddress(text) : /^0x[0-9a-fA-F]{64}$/.test(text) ? (text.toLowerCase() as Hex) : null);

async function mapLimit<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) await fn(items[next++]!);
    }),
  );
}
