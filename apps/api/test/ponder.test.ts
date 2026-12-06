import { afterAll, describe, expect, test } from "bun:test";
import { basicAccountAbi } from "@bloxchain/sdk/abi";
import { SQL } from "bun";
import { concatHex, decodeEventLog, encodeAbiParameters, encodeErrorResult, encodeEventTopics, encodeFunctionData, getAddress, namehash, parseAbi, stringToHex, toEventSelector, toFunctionSelector, type Abi, type AbiEvent, type Address, type Hex } from "viem";
import { vouchPriceFeedAbi } from "@agentic-markets/abis";
import { auctionEvents, feedEvents, marketEvents, poolManagerEvents, settlementEvents } from "../src/abi.ts";
import type { Chain, ChainLog, ChainReceipt, NavSample } from "../src/chain.ts";
import { loadConfig } from "../src/config.ts";
import { parseDeployments } from "../src/deployments.ts";
import { RingEventBus } from "../src/events.ts";
import { Indexer, spotPrice } from "../src/indexer.ts";
import { usd } from "../src/format.ts";
import { decodeCheckpoint, ponderChain, postgresRows, type CallRow, type LogRow, type PonderRows } from "../src/ponder.ts";
import { MemoryMarketStore } from "../src/store.ts";
import { ManualClock } from "./harness.ts";

const MARKET = getAddress("0x00000000000000000000000000000000000000e5");
const SETTLEMENT = getAddress("0x00000000000000000000000000000000000000e6");
const FEED = getAddress("0x00000000000000000000000000000000000000e7");
const POOLS = getAddress("0x00000000000000000000000000000000000000e8");
const USDC = getAddress("0x00000000000000000000000000000000000000f6");
const NVDA = getAddress("0x00000000000000000000000000000000000000f7");
const SHARE = getAddress("0x00000000000000000000000000000000000000a5");
const AUCTION = getAddress("0x00000000000000000000000000000000000000a6");
const TREASURY = getAddress("0x00000000000000000000000000000000000000b2");
const SPONSOR = getAddress("0x00000000000000000000000000000000000000c3");
const BIDDER = getAddress("0x00000000000000000000000000000000000000c4");
const GUARDIAN = getAddress("0x00000000000000000000000000000000000000c5");
const STRANGER = getAddress("0x00000000000000000000000000000000000000a1");
const NAME = "momentum.vouchmarket.eth";
const NODE = namehash(NAME);
const POOL_ID = ("0x" + "77".repeat(32)) as Hex;
const T0 = 1_796_000_000;
const HEAD = 110n;
const EXPECT = { market: MARKET, firstBlock: 100n };
const hash = (n: number) => `0x${n.toString(16).padStart(64, "0")}` as Hex;
const lower = (a: string) => a.toLowerCase() as Address;

const deployments = parseDeployments({
  market: { VouchMarket: MARKET, CharterSettlement: SETTLEMENT, VouchPriceFeed: FEED, PoolManager: POOLS, tUSDC: USDC, tNVDA: NVDA },
  ens: {
    contracts: { "AgentResolver:momentum": "0x00000000000000000000000000000000000000b7" },
    names: { [NAME]: { node: NODE, registry: "0x00000000000000000000000000000000000000b8", tokenId: "1" } },
    transactions: [{ block: "100" }],
  },
});

/** A log as eth_getLogs returns it before decoding, with what Ponder stores beside it. */
function raw(abi: readonly AbiEvent[], eventName: string, address: Address, block: bigint, logIndex: number, args: Record<string, unknown>, from: Address = SPONSOR): LogRow {
  const event = abi.find((e) => e.name === eventName)!;
  const topics = encodeEventTopics({ abi: [event], eventName, args } as never) as Hex[];
  const plain = event.inputs.filter((i) => !i.indexed);
  const data = encodeAbiParameters(plain, plain.map((i) => args[i.name!]));
  return { blockNumber: block, blockTimestamp: T0 + Number(block), logIndex, transactionHash: hash(Number(block) * 10 + logIndex), transactionFrom: lower(from), address: lower(address), topics, data };
}

function metaCall(): Hex {
  const zero = "0x0000000000000000000000000000000000000000" as Address;
  const bytes32 = ("0x" + "00".repeat(32)) as Hex;
  const params = encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [STRANGER, 5n * 10n ** 18n]);
  return encodeFunctionData({
    abi: basicAccountAbi as Abi,
    functionName: "requestAndApproveExecution",
    args: [
      {
        txRecord: { txId: 0n, releaseTime: 0n, status: 0, params: { requester: STRANGER, target: USDC, value: 0n, gasLimit: 0n, operationType: bytes32, executionSelector: toFunctionSelector("transfer(address,uint256)"), executionParams: params }, message: bytes32, resultHash: bytes32, payment: { recipient: zero, nativeTokenAmount: 0n, erc20TokenAddress: zero, erc20TokenAmount: 0n } },
        params: { chainId: 11155111n, nonce: 0n, handlerContract: zero, handlerSelector: "0x00000000", action: 0, deadline: 0n, maxGasPrice: 0n, signer: STRANGER },
        message: bytes32,
        signature: "0x",
        data: "0x",
      },
    ],
  });
}

const errors = parseAbi(["error SignerNotAuthorized(address signer)"]);
const REVERT = encodeErrorResult({ abi: errors, errorName: "SignerNotAuthorized", args: [STRANGER] });

/** One listing's life: listed, bid on, priced, traded, a trade held, a call refused, delisted, then its pool opened. */
const LOGS: LogRow[] = [
  raw(marketEvents, "AgentListed", MARKET, 101n, 0, { node: NODE, share: SHARE, treasury: TREASURY, name: NAME, auction: AUCTION, poolId: POOL_ID, sponsor: SPONSOR, totalSupply: 10_000n * 10n ** 18n }),
  raw(auctionEvents, "BidSubmitted", AUCTION, 102n, 1, { id: 1n, owner: BIDDER, price: 2n ** 96n, amount: 500_000_000n }, BIDDER),
  raw(auctionEvents, "BidExited", AUCTION, 103n, 0, { bidId: 1n, owner: BIDDER, tokensFilled: 400n * 10n ** 18n, currencyRefunded: 100_000_000n }, BIDDER),
  raw(feedEvents, "PricePosted", FEED, 103n, 2, { token: NVDA, price: 180_000_000n, observedAt: BigInt(T0 + 103), marketOpen: true }),
  raw(settlementEvents, "TradeSettled", SETTLEMENT, 104n, 0, { treasury: TREASURY, tokenIn: USDC, tokenOut: NVDA, amountIn: 90_000_000n, amountOut: 5n * 10n ** 17n, feedPrice: 180_000_000n, execPrice: 180_000_000n }),
  raw(settlementEvents, "TradeHeld", SETTLEMENT, 105n, 0, { id: 7n, treasury: TREASURY, asset: NVDA, buy: true, amountIn: 900_000_000n }),
  raw(settlementEvents, "HeldTradeApproved", SETTLEMENT, 105n, 1, { id: 7n, guardian: GUARDIAN }, GUARDIAN),
  raw(marketEvents, "Delisted", MARKET, 106n, 0, { node: NODE, reason: 1, navPerShare: 900_000n }, GUARDIAN),
  raw(poolManagerEvents, "Initialize", POOLS, 107n, 0, { id: POOL_ID, currency0: SHARE, currency1: USDC, fee: 10_000, tickSpacing: 200, hooks: MARKET, sqrtPriceX96: 2n ** 96n, tick: 0 }),
];
const INPUT = metaCall();
const CALLS: CallRow[] = [
  { hash: hash(9104), blockNumber: 104n, blockTimestamp: T0 + 104, from: lower(STRANGER), to: lower(TREASURY), input: INPUT, status: "reverted", replay: REVERT },
  { hash: hash(9105), blockNumber: 105n, blockTimestamp: T0 + 105, from: lower(STRANGER), to: lower(TREASURY), input: INPUT, status: "success", replay: null },
];
const nav = (block: bigint, navPerShare: bigint | null, spyPrice: bigint | null, sqrtPriceX96: bigint | null = 2n ** 96n): NavSample => ({ share: lower(SHARE), blockNumber: block, blockTimestamp: T0 + Number(block), navPerShare, sqrtPriceX96, spyPrice });
/** The indexer's NAV samples for the listing, from before its pool opened to after its redemption. */
const NAV: NavSample[] = [
  nav(109n, 1_000_000n, 500_000_000n),
  nav(110n, 1_000_000n, 500_000_000n),
  nav(111n, 1_000_000n, 500_000_000n),
  nav(112n, 1_010_000n, 505_000_000n, (2n ** 96n * 11n) / 10n),
  nav(113n, 1_010_000n, null),
  nav(114n, null, 505_000_000n),
  nav(115n, null, 510_000_000n),
  nav(116n, null, 515_000_000n),
];
/** The reporter's post behind the PricePosted log at block 103, with what it read appended after the call's arguments. */
const READING = { robinhood: { priceUsd: "179.950000", kind: "twap-5m", pool: "0xd4eb21209c4d6093f80b5b84f5c45cc093ea14a3", time: "2026-12-04T11:40:00.000Z" }, hyperliquid: { priceUsd: "180.040000", time: "2026-12-04T11:40:05.000Z" }, divergenceBps: 5 };
const FEED_CALLS = [
  {
    hash: hash(1032),
    blockNumber: 103n,
    input: concatHex([encodeFunctionData({ abi: vouchPriceFeedAbi, functionName: "post", args: [[NVDA], [180_000_000n], BigInt(T0 + 103), true] }), "0x564d5231", stringToHex(JSON.stringify([READING]))]),
  },
];
const RECEIPTS: Record<string, ChainReceipt> = Object.fromEntries(CALLS.map((c) => [c.hash, { status: c.status, blockNumber: c.blockNumber, logs: [] }]));

const decode = (r: LogRow, events: readonly AbiEvent[]): ChainLog | null => {
  try {
    const d = decodeEventLog({ abi: events, topics: r.topics as [Hex, ...Hex[]], data: r.data, strict: true }) as { eventName: string; args: Record<string, unknown> };
    return { address: r.address, blockNumber: r.blockNumber, logIndex: r.logIndex, transactionHash: r.transactionHash, eventName: d.eventName, args: d.args };
  } catch {
    return null;
  }
};
const inRange = (n: bigint, from: bigint, to: bigint) => n >= from && n <= to;
const reads = async (call: { functionName: string }) => {
  if (call.functionName === "decimals") return 6;
  if (call.functionName === "symbol") return "tUSDC";
  if (call.functionName === "name") return "Test USDC";
  if (call.functionName === "priceOf") return { price: 180_000_000n, updatedAt: BigInt(T0 + 103), marketOpen: true, stale: false };
  throw new Error("not readable in this test");
};

/** The chain as eth_getLogs and block reads see it: what the indexer used before Ponder. */
function rpcChain(): Chain & { replayed: number } {
  const replays: Array<Hex | null> = [null, REVERT];
  const chain = {
    replayed: 0,
    blockNumber: async () => HEAD,
    time: async (n: bigint) => T0 + Number(n),
    block: async (n: bigint) => ({ number: n, timestamp: T0 + Number(n), transactions: CALLS.filter((c) => c.blockNumber === n).map((c) => ({ hash: c.hash, from: c.from, to: c.to, input: c.input, blockNumber: n })) }),
    logs: async (q: { addresses: Address[]; events: readonly AbiEvent[]; fromBlock: bigint; toBlock: bigint }) => {
      const topics = new Set(q.events.map((e) => toEventSelector(e)));
      const addresses = new Set(q.addresses.map(lower));
      return LOGS.filter((l) => addresses.has(l.address) && topics.has(l.topics[0]!) && inRange(l.blockNumber, q.fromBlock, q.toBlock)).flatMap((l) => decode(l, q.events) ?? []);
    },
    read: reads,
    receipt: async (h: Hex) => RECEIPTS[h]!,
    transaction: async (h: Hex) => {
      const call = CALLS.find((c) => c.hash === h);
      if (call) return { from: call.from, to: call.to, input: call.input, blockNumber: call.blockNumber };
      const feed = FEED_CALLS.find((c) => c.hash === h);
      if (feed) return { from: lower(SPONSOR), to: FEED, input: feed.input, blockNumber: feed.blockNumber };
      const log = LOGS.find((l) => l.transactionHash === h)!;
      return { from: log.transactionFrom, to: MARKET, input: "0x", blockNumber: log.blockNumber };
    },
    replay: async () => replays[Math.min(chain.replayed++, replays.length - 1)] ?? null,
    records: async () => {
      throw new Error("no ENS in this test");
    },
  };
  return chain as never;
}

/** Ponder's tables holding the same chain. */
function memoryRows(checkpoint: bigint | null = HEAD): PonderRows & { queries: number } {
  const rows = {
    queries: 0,
    checkpoint: async () => (checkpoint === null ? null : { block: checkpoint, time: T0 + Number(checkpoint) }),
    logs: async (q: { addresses: Address[]; topic0s: Hex[]; fromBlock: bigint; toBlock: bigint }) => {
      rows.queries++;
      const a = new Set(q.addresses.map(lower));
      const t = new Set(q.topic0s.map((x) => x.toLowerCase()));
      return LOGS.filter((l) => a.has(l.address) && t.has(l.topics[0]!) && inRange(l.blockNumber, q.fromBlock, q.toBlock));
    },
    calls: async (q: { to: Address[]; fromBlock: bigint; toBlock: bigint }) => {
      const a = new Set(q.to.map(lower));
      return CALLS.filter((c) => a.has(c.to) && inRange(c.blockNumber, q.fromBlock, q.toBlock));
    },
    receipt: async (h: Hex) => RECEIPTS[h] ?? null,
    meta: async () => ({ startBlock: 100n, market: lower(MARKET) }),
    navSamples: async (q: { fromBlock: bigint; toBlock: bigint }) => NAV.filter((n) => inRange(n.blockNumber, q.fromBlock, q.toBlock)),
    feedCalls: async (q: { fromBlock: bigint; toBlock: bigint }) => FEED_CALLS.filter((c) => inRange(c.blockNumber, q.fromBlock, q.toBlock)),
  };
  return rows;
}

/** An RPC that may only be asked for head, reads and records: history must come from Ponder's tables. */
function readsOnly(): Chain {
  const forbidden = (what: string) => async () => {
    throw new Error(`${what} must come from Ponder's tables`);
  };
  return { ...rpcChain(), logs: forbidden("logs"), block: forbidden("blocks"), transaction: forbidden("transactions"), replay: forbidden("replays") } as Chain;
}

const json = (v: unknown) => JSON.stringify(v, (_, x) => (typeof x === "bigint" ? x.toString() + "n" : x instanceof Map ? [...x.entries()] : x instanceof Set ? [...x] : x));

async function run(chain: Chain) {
  const bus = new RingEventBus();
  const store = new MemoryMarketStore();
  const indexer = new Indexer({ chain, deployments, store, bus, clock: new ManualClock() });
  await indexer.tick().catch(() => undefined);
  return { indexer, events: bus.since(0), ledgers: json((indexer as unknown as { agents: Map<string, unknown> }).agents) };
}

describe("the indexer reading Ponder's tables", () => {
  test("builds the same ledgers and publishes the same events as eth_getLogs and block reads", async () => {
    const before = await run(rpcChain());
    const after = await run(ponderChain({ rpc: readsOnly(), rows: memoryRows(), chainId: 11155111, maxLagBlocks: 5n, expect: EXPECT }));
    expect(after.indexer.scanned).toBe(HEAD);
    expect(before.events.map((e) => e.type)).toEqual(["fleet", "bid", "trade", "treasury_refused", "trade", "approval", "approval", "agent", "approval", "delisting", "fleet", "agent", "price"]);
    expect(json(after.events)).toBe(json(before.events));
    expect(after.ledgers).toBe(before.ledgers);
    const price = after.events.find((e) => e.type === "price")!.data as { sources: { robinhood: { priceUsd: string } | null; hyperliquid: { priceUsd: string } | null }; divergenceBps: number | null };
    expect([price.sources.robinhood?.priceUsd, price.sources.hyperliquid?.priceUsd, price.divergenceBps]).toEqual(["179.950000", "180.040000", 5]);
    const refused = after.events.find((e) => e.type === "treasury_refused")!.data as { refusal: { code: string }; outcome: string };
    expect(refused.outcome).toBe("reverted");
    expect(refused.refusal.code).toBe("signer_not_authorized");
  });

  test("decodes a stored log exactly as viem decodes it from eth_getLogs, with checksummed arguments and the sender", async () => {
    const chain = ponderChain({ rpc: readsOnly(), rows: memoryRows(), chainId: 11155111, maxLagBlocks: 5n, expect: EXPECT });
    const [listed] = await chain.logs({ addresses: [MARKET], events: marketEvents, fromBlock: 101n, toBlock: 101n });
    expect(listed!.eventName).toBe("AgentListed");
    expect(listed!.args).toEqual({ node: NODE, share: SHARE, treasury: TREASURY, name: NAME, auction: AUCTION, poolId: POOL_ID, sponsor: SPONSOR, totalSupply: 10_000n * 10n ** 18n });
    expect(listed!.transactionFrom).toBe(lower(SPONSOR));
    expect(await chain.time(101n)).toBe(T0 + 101);
  });

  test("skips a stored log that does not decode under the asked ABI, as strict eth_getLogs does", async () => {
    const broken = { ...LOGS[1]!, data: "0x" as Hex };
    const rows = { ...memoryRows(), logs: async () => [broken] };
    const chain = ponderChain({ rpc: readsOnly(), rows, chainId: 11155111, maxLagBlocks: 5n, expect: EXPECT });
    expect(await chain.logs({ addresses: [AUCTION], events: auctionEvents, fromBlock: 0n, toBlock: HEAD })).toEqual([]);
  });

  test("its head is the newest block Ponder has indexed, never the chain's own head", async () => {
    const chain = ponderChain({ rpc: readsOnly(), rows: memoryRows(108n), chainId: 11155111, maxLagBlocks: 5n, expect: EXPECT });
    expect(await chain.blockNumber()).toBe(108n);
    expect(await chain.time(108n)).toBe(T0 + 108);
  });

  test("a pass fails, so the served data is marked stale, while Ponder has indexed nothing or trails the chain", async () => {
    await expect(ponderChain({ rpc: readsOnly(), rows: memoryRows(null), chainId: 11155111, maxLagBlocks: 5n, expect: EXPECT }).blockNumber()).rejects.toThrow("has not indexed any block");
    await expect(ponderChain({ rpc: readsOnly(), rows: memoryRows(100n), chainId: 11155111, maxLagBlocks: 5n, expect: EXPECT }).blockNumber()).rejects.toThrow("10 blocks behind");
  });

  test("refuses tables built for another market, or that start after the API's first block", async () => {
    const other = { ...memoryRows(), meta: async () => ({ startBlock: 100n, market: lower(SHARE) }) };
    await expect(ponderChain({ rpc: readsOnly(), rows: other, chainId: 11155111, maxLagBlocks: 5n, expect: EXPECT }).blockNumber()).rejects.toThrow(`are for market ${lower(SHARE)}`);
    const late = { ...memoryRows(), meta: async () => ({ startBlock: 101n, market: lower(MARKET) }) };
    await expect(ponderChain({ rpc: readsOnly(), rows: late, chainId: 11155111, maxLagBlocks: 5n, expect: EXPECT }).blockNumber()).rejects.toThrow("would miss history");
    const unstarted = { ...memoryRows(), meta: async () => null };
    await expect(ponderChain({ rpc: readsOnly(), rows: unstarted, chainId: 11155111, maxLagBlocks: 5n, expect: EXPECT }).blockNumber()).rejects.toThrow("has not indexed any block");
  });

  test("a receipt or block time the tables lack comes from the RPC", async () => {
    const rpc = { ...readsOnly(), receipt: async () => ({ status: "success", blockNumber: 1n, logs: [] }) as ChainReceipt };
    const chain = ponderChain({ rpc, rows: memoryRows(), chainId: 11155111, maxLagBlocks: 5n, expect: EXPECT });
    expect((await chain.receipt(hash(1)))!.blockNumber).toBe(1n);
    expect((await chain.receipt(CALLS[0]!.hash)).status).toBe("reverted");
    expect(await chain.time(50n)).toBe(T0 + 50);
  });
});

describe("NAV history from the indexer's samples", () => {
  type Ledger = { listing: { share: Address } | null; migration: { block: bigint } | null; delist: { block: bigint; navPerShare: bigint } | null; redemption: { block: bigint; payoutPerShare: bigint } | null };
  type Internals = { scan(from: bigint, to: bigint): Promise<void>; historyFrom(l: Ledger, ipoPrice: bigint, spyThen: bigint, quote: Address): Array<{ time: string; navPerShareUsd: string; sharePriceUsd: string | null; spyIndex: string }> };
  const ledger: Ledger = { listing: { share: SHARE }, migration: { block: 110n }, delist: { block: 114n, navPerShare: 900_000n }, redemption: { block: 116n, payoutPerShare: 880_000n } };
  const at = (block: number) => new Date((T0 + block) * 1000).toISOString().replace(".000Z", "Z");

  test("holds, from the block the pool opened, what a live sample at each block would, dropping a point equal to the one before", async () => {
    const indexer = new Indexer({ chain: ponderChain({ rpc: readsOnly(), rows: memoryRows(), chainId: 11155111, maxLagBlocks: 5n, expect: EXPECT }), deployments, store: new MemoryMarketStore(), bus: new RingEventBus(), clock: new ManualClock() }) as unknown as Internals;
    await indexer.scan(100n, 112n);
    await indexer.scan(100n, 120n);
    const ipo = 1_000_000n;
    const spyThen = 500_000_000n;
    const shareIsToken0 = lower(SHARE) < lower(USDC);
    expect(indexer.historyFrom(ledger, ipo, spyThen, USDC)).toEqual([
      { time: at(110), navPerShareUsd: usd(1_000_000n), sharePriceUsd: usd(spotPrice(2n ** 96n, shareIsToken0)), spyIndex: usd(1_000_000n) },
      { time: at(112), navPerShareUsd: usd(1_010_000n), sharePriceUsd: usd(spotPrice((2n ** 96n * 11n) / 10n, shareIsToken0)), spyIndex: usd(1_010_000n) },
      { time: at(114), navPerShareUsd: usd(900_000n), sharePriceUsd: null, spyIndex: usd(1_010_000n) },
      { time: at(115), navPerShareUsd: usd(900_000n), sharePriceUsd: null, spyIndex: usd(1_020_000n) },
      { time: at(116), navPerShareUsd: usd(880_000n), sharePriceUsd: null, spyIndex: usd(1_030_000n) },
    ]);
  });

  test("a pass serves the history built from the chain's samples, point for point from the pool's block, not one head sample", async () => {
    const store = new MemoryMarketStore();
    /** The reads a build makes of the auction and the treasury's cash, on top of readsOnly's: enough for an IPO price and a tSPY baseline. */
    const auctionReads: Record<string, unknown> = { startBlock: 100n, endBlock: 105n, floorPrice: 1n, tickSpacing: 200n, totalSupply: 10_000n * 10n ** 18n, totalCleared: 400n * 10n ** 18n, currencyRaised: 500_000_000n, clearingPrice: 2n ** 96n, isGraduated: true, requiredCurrencyRaised: 0n, balanceOf: 0n };
    const rpc = { ...readsOnly(), receipt: async (h: Hex) => RECEIPTS[h] ?? { status: "success" as const, blockNumber: 107n, logs: [] }, read: async (call: { functionName: string }) => (call.functionName in auctionReads ? auctionReads[call.functionName] : reads(call as never)) };
    const rows = memoryRows();
    const samples = [nav(109n, 1_000_000n, 500_000_000n), nav(110n, 1_020_000n, 505_000_000n)];
    rows.navSamples = async (q: { fromBlock: bigint; toBlock: bigint }) => samples.filter((n) => inRange(n.blockNumber, q.fromBlock, q.toBlock));
    const chain = ponderChain({ rpc: rpc as never, rows, chainId: 11155111, maxLagBlocks: 5n, expect: EXPECT });
    const withSpy = parseDeployments({ market: { VouchMarket: MARKET, CharterSettlement: SETTLEMENT, VouchPriceFeed: FEED, PoolManager: POOLS, tUSDC: USDC, tNVDA: NVDA, tSPY: NVDA }, ens: { contracts: { "AgentResolver:momentum": "0x00000000000000000000000000000000000000b7" }, names: { [NAME]: { node: NODE, registry: "0x00000000000000000000000000000000000000b8", tokenId: "1" } }, transactions: [{ block: "100" }] } });
    const indexer = new Indexer({ chain, deployments: withSpy, store, bus: new RingEventBus(), clock: new ManualClock() });
    await indexer.tick().catch(() => undefined);
    const history = await store.history(NAME as never, "all");
    expect(history.points).toEqual([
      { time: at(109), navPerShareUsd: usd(1_000_000n), sharePriceUsd: null, spyIndex: usd((1_250_000n * 500_000_000n) / 180_000_000n) },
      { time: at(110), navPerShareUsd: usd(1_020_000n), sharePriceUsd: null, spyIndex: usd((1_250_000n * 505_000_000n) / 180_000_000n) },
    ]);
  });

  test("is empty until the listing's pool opens, and the same from a fresh indexer over the same samples, as after a restart", async () => {
    const fresh = () => new Indexer({ chain: ponderChain({ rpc: readsOnly(), rows: memoryRows(), chainId: 11155111, maxLagBlocks: 5n, expect: EXPECT }), deployments, store: new MemoryMarketStore(), bus: new RingEventBus(), clock: new ManualClock() }) as unknown as Internals;
    const a = fresh();
    const b = fresh();
    await a.scan(100n, 120n);
    await b.scan(100n, 120n);
    expect(a.historyFrom({ ...ledger, migration: null }, 1_000_000n, 500_000_000n, USDC)).toEqual([]);
    expect(b.historyFrom(ledger, 1_000_000n, 500_000_000n, USDC)).toEqual(a.historyFrom(ledger, 1_000_000n, 500_000_000n, USDC));
    expect(a.historyFrom(ledger, 1_000_000n, 500_000_000n, USDC)).toHaveLength(5);
  });
});

describe("the same answer from either source, whatever order the RPC reads finish in", () => {
  const ANT = getAddress("0x00000000000000000000000000000000000000f8");
  const slow = (ms: number) => new Promise((r) => setTimeout(r, ms));
  type Read = { functionName: string; args?: readonly unknown[] };

  test("prices are served in the deployments' order, not the order their reads return", async () => {
    const two = parseDeployments({
      market: { VouchMarket: MARKET, CharterSettlement: SETTLEMENT, VouchPriceFeed: FEED, PoolManager: POOLS, tUSDC: USDC, tNVDA: NVDA, tANT: ANT },
      ens: { contracts: {}, names: {}, transactions: [{ block: "100" }] },
    });
    const store = new MemoryMarketStore();
    const read = async (call: Read) => {
      if (call.functionName === "priceOf" && call.args?.[0] === NVDA) await slow(30);
      return reads(call);
    };
    await new Indexer({ chain: { ...rpcChain(), read } as Chain, deployments: two, store, bus: new RingEventBus(), clock: new ManualClock() }).tick().catch(() => undefined);
    expect((await store.prices()).map((p) => p.symbol)).toEqual(["tNVDA", "tANT"]);
  });

  test("an agent's primary names are listed operator, sponsor, guardian, not in the order they resolve", async () => {
    const names: Record<string, string> = { [SPONSOR]: "sponsor.vouchmarket.eth", [GUARDIAN]: "guardian.vouchmarket.eth" };
    const read = async (call: Read) => {
      if (call.functionName !== "reverse") return reads(call);
      const who = getAddress(call.args![0] as Address);
      if (who === SPONSOR) await slow(30);
      return [names[who] ?? "", who, who] as const;
    };
    const indexer = new Indexer({ chain: { ...rpcChain(), read } as Chain, deployments, store: new MemoryMarketStore(), bus: new RingEventBus(), clock: new ManualClock() });
    const primaryNames = (indexer as unknown as { primaryNames(a: Address[]): Promise<Record<Address, string>> }).primaryNames.bind(indexer);
    expect(Object.keys(await primaryNames([SPONSOR, GUARDIAN, STRANGER]))).toEqual([SPONSOR, GUARDIAN]);
  });
});

describe("Ponder checkpoints", () => {
  test("read the block number and time from Ponder's fixed-width checkpoint", () => {
    expect(decodeCheckpoint("1796472000" + "0000000011155111" + "0000000012275776" + "0000000000000003" + "5" + "0000000000000002")).toEqual({ time: 1796472000, chainId: 11155111, block: 12275776n });
    expect(() => decodeCheckpoint("garbage")).toThrow("Not a Ponder checkpoint");
  });
});

describe("INDEXER_SOURCE", () => {
  test("defaults to rpc, so the API keeps reading with eth_getLogs until the variable flips", () => {
    const c = loadConfig({});
    expect(c.indexerSource).toBe("rpc");
    expect(c.ponder).toBeNull();
  });

  test("ponder needs the indexer's database and reads the views schema \"vouch\" by default", () => {
    expect(() => loadConfig({ INDEXER_SOURCE: "ponder" })).toThrow("PONDER_DATABASE_URL");
    expect(loadConfig({ INDEXER_SOURCE: "ponder", PONDER_DATABASE_URL: "postgres://u:p@db:5432/x" }).ponder).toEqual({ databaseUrl: "postgres://u:p@db:5432/x", schema: "vouch", maxLagBlocks: 25 });
    expect(loadConfig({ INDEXER_SOURCE: "ponder", PONDER_DATABASE_URL: "postgres://db/x", PONDER_SCHEMA: "vouch_v2", PONDER_MAX_LAG_BLOCKS: "50" }).ponder).toMatchObject({ schema: "vouch_v2", maxLagBlocks: 50 });
    expect(() => loadConfig({ INDEXER_SOURCE: "graph" })).toThrow('INDEXER_SOURCE must be "rpc" or "ponder"');
  });

  test("refuses a schema name that is not a plain Postgres name", () => {
    expect(() => postgresRows("postgres://db/x", 'vouch"; drop table x; --')).toThrow("plain Postgres name");
  });
});

const TEST_DB = process.env["PONDER_TEST_DATABASE_URL"];
describe.skipIf(!TEST_DB)("postgresRows against Postgres (PONDER_TEST_DATABASE_URL)", () => {
  const schema = `ponder_rows_test_${process.pid}`;
  const sql = TEST_DB ? new SQL(TEST_DB) : null;
  afterAll(async () => {
    await sql?.unsafe(`drop schema if exists "${schema}" cascade`);
    await sql?.close();
  });

  test("reads logs, treasury calls, receipts and the checkpoint from tables shaped like Ponder's", async () => {
    await sql!.unsafe(`create schema "${schema}"`);
    await sql!.unsafe(`create table "${schema}".chain_log (id text primary key, block_number numeric(78,0) not null, block_timestamp numeric(78,0) not null, log_index integer not null, transaction_hash text not null, transaction_from text not null, address text not null, topic0 text not null, topics json not null, data text not null, contract text not null, event_name text not null)`);
    await sql!.unsafe(`create table "${schema}".treasury_call (hash text primary key, block_number numeric(78,0) not null, block_timestamp numeric(78,0) not null, transaction_index integer not null, "from" text not null, "to" text not null, input text not null, status text not null, replay text)`);
    await sql!.unsafe(`create table "${schema}".receipt (hash text primary key, block_number numeric(78,0) not null, status text not null, logs json not null)`);
    await sql!.unsafe(`create table "${schema}".indexer_meta (chain_id integer primary key, start_block numeric(78,0) not null, market text not null)`);
    await sql!.unsafe(`create table "${schema}".nav_sample (id text primary key, share text not null, block_number numeric(78,0) not null, block_timestamp numeric(78,0) not null, nav_per_share numeric(78,0), sqrt_price_x_96 numeric(78,0), spy_price numeric(78,0))`);
    for (const n of [...NAV].reverse()) await sql!.unsafe(`insert into "${schema}".nav_sample values ($1, $2, $3, $4, $5, $6, $7)`, [`${n.share}:${n.blockNumber}`, n.share, n.blockNumber.toString(), String(n.blockTimestamp), n.navPerShare?.toString() ?? null, n.sqrtPriceX96?.toString() ?? null, n.spyPrice?.toString() ?? null]);
    await sql!.unsafe(`insert into "${schema}".indexer_meta values (11155111, 100, $1)`, [lower(MARKET)]);
    await sql!.unsafe(`create table "${schema}"._ponder_checkpoint (chain_name text primary key, chain_id bigint not null, safe_checkpoint varchar(75) not null, latest_checkpoint varchar(75) not null, finalized_checkpoint varchar(75) not null)`);
    for (const l of LOGS) {
      await sql!.unsafe(`insert into "${schema}".chain_log values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'X', 'Y')`, [`${l.transactionHash}:${l.logIndex}`, l.blockNumber.toString(), String(l.blockTimestamp), l.logIndex, l.transactionHash, l.transactionFrom, l.address, l.topics[0], JSON.stringify(l.topics), l.data]);
    }
    for (const [i, c] of CALLS.entries()) await sql!.unsafe(`insert into "${schema}".treasury_call values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`, [c.hash, c.blockNumber.toString(), String(c.blockTimestamp), i, c.from, c.to, c.input, c.status, c.replay]);
    await sql!.unsafe(`insert into "${schema}".receipt values ($1, $2, $3, $4)`, [CALLS[0]!.hash, "104", "reverted", JSON.stringify([{ address: lower(TREASURY), topics: [hash(1)], data: "0x", logIndex: 3 }])]);
    const cp = "1796000110" + "0000000011155111" + "0000000000000110" + "9999999999999999" + "9" + "9999999999999999";
    await sql!.unsafe(`insert into "${schema}"._ponder_checkpoint values ('sepolia', 11155111, $1, $1, $1)`, [cp]);

    const rows = postgresRows(TEST_DB!, schema);
    try {
      expect(await rows.checkpoint(11155111)).toEqual({ block: 110n, time: 1796000110 });
      expect(await rows.checkpoint(1)).toBeNull();
      expect(await rows.meta(11155111)).toEqual({ startBlock: 100n, market: lower(MARKET) });
      expect(await rows.meta(1)).toBeNull();
      const settled = await rows.logs({ addresses: [SETTLEMENT], topic0s: settlementEvents.map((e) => toEventSelector(e)), fromBlock: 104n, toBlock: 105n });
      expect(settled.map((l) => [l.blockNumber, l.logIndex])).toEqual([[104n, 0], [105n, 0], [105n, 1]]);
      expect(settled[0]).toEqual(LOGS[4]!);
      expect(await rows.logs({ addresses: [SETTLEMENT], topic0s: settlementEvents.map((e) => toEventSelector(e)), fromBlock: 106n, toBlock: 110n })).toEqual([]);
      expect(await rows.calls({ to: [TREASURY], fromBlock: 0n, toBlock: 110n })).toEqual(CALLS);
      expect(await rows.receipt(CALLS[0]!.hash)).toEqual({ status: "reverted", blockNumber: 104n, logs: [{ address: lower(TREASURY), topics: [hash(1)], data: "0x", logIndex: 3 }] });
      expect(await rows.receipt(hash(1))).toBeNull();
      expect(await rows.navSamples({ fromBlock: 0n, toBlock: 200n })).toEqual(NAV);
      expect(await rows.navSamples({ fromBlock: 113n, toBlock: 114n })).toEqual(NAV.slice(4, 6));

      const before = await run(rpcChain());
      const after = await run(ponderChain({ rpc: readsOnly(), rows, chainId: 11155111, maxLagBlocks: 5n, expect: EXPECT }));
      expect(json(after.events)).toBe(json(before.events));
      expect(after.ledgers).toBe(before.ledgers);
    } finally {
      await rows.close();
    }
  });
});
