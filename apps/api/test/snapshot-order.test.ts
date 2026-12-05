import { describe, expect, test } from "bun:test";
import { basicAccountAbi } from "@bloxchain/sdk/abi";
import { encodeAbiParameters, encodeFunctionData, getAddress, namehash, toFunctionSelector, type Abi, type Address, type Hex } from "viem";
import type { Chain } from "../src/chain.ts";
import { parseDeployments } from "../src/deployments.ts";
import { RingEventBus } from "../src/events.ts";
import { Indexer } from "../src/indexer.ts";
import { MemoryMarketStore } from "../src/store.ts";
import { ManualClock, startTestServer } from "./harness.ts";

const STRANGER = getAddress("0x00000000000000000000000000000000000000a1");
const TREASURY = getAddress("0x00000000000000000000000000000000000000b2");
const OWNER = getAddress("0x00000000000000000000000000000000000000c3");
const STOCK = getAddress("0x00000000000000000000000000000000000000d4");
const MARKET = getAddress("0x00000000000000000000000000000000000000e5");
const AUCTION = getAddress("0x00000000000000000000000000000000000000a6");
const USDC = getAddress("0x00000000000000000000000000000000000000f6");
const NAME = "momentum.vouchmarket.eth";
const NODE = namehash(NAME);
const T0 = 1_796_000_000;
const hash = (n: number) => `0x${n.toString(16).padStart(64, "0")}` as Hex;

/** momentum's own Sepolia history: the pool open at block 12270100, the delisting at 12270821, a fill after it at 12271000. */
const SHARE = getAddress("0x00000000000000000000000000000000000000a5");
const POOL_ID = ("0x" + "77".repeat(32)) as Hex;
const LISTED = { block: 12269957n, time: Date.parse("2026-12-04T14:33:36Z") / 1000 };
const MIGRATED = { block: 12270100n, time: Date.parse("2026-12-04T14:40:36Z") / 1000 };
const DELISTED = { block: 12270821n, time: Date.parse("2026-12-04T17:22:24Z") / 1000 };
const FILLED = { block: 12271000n, time: Date.parse("2026-12-04T17:55:48Z") / 1000 };
const HEAD = 12271010n;
const TIMES: Record<string, number> = { [LISTED.block.toString()]: LISTED.time, [MIGRATED.block.toString()]: MIGRATED.time, [DELISTED.block.toString()]: DELISTED.time, [FILLED.block.toString()]: FILLED.time };

function deployments() {
  return parseDeployments({
    market: { VouchMarket: MARKET, CharterSettlement: MARKET, VouchPriceFeed: MARKET, PoolManager: MARKET, tUSDC: USDC, tNVDA: STOCK },
    governed: { treasuries: { momentum: { account: TREASURY, owner: OWNER } } },
    ens: { contracts: {}, names: { [NAME]: { node: NODE, registry: MARKET, tokenId: "1" } }, transactions: [{ block: "12264397" }] },
  });
}

const log = (block: bigint, time: number, logIndex: number, eventName: string, address: Address, args: Record<string, unknown>) => ({ address, blockNumber: block, blockTimestamp: time, logIndex, transactionHash: hash(Number(block) * 10 + logIndex), eventName, args });

const REFUSED = { block: 12270900n, time: Date.parse("2026-12-04T17:43:36Z") / 1000 };
const REFUSED_TX = "0xaa" as Hex;
TIMES[REFUSED.block.toString()] = REFUSED.time;

/** A treasury call the chain refused: a trade the agent asked for and did not get. */
function refusedTrade(): Hex {
  const zero = "0x0000000000000000000000000000000000000000" as Address;
  const bytes32 = ("0x" + "00".repeat(32)) as Hex;
  return encodeFunctionData({
    abi: basicAccountAbi as Abi,
    functionName: "requestAndApproveExecution",
    args: [{
      txRecord: { txId: 0n, releaseTime: 0n, status: 0, params: { requester: STRANGER, target: STOCK, value: 0n, gasLimit: 0n, operationType: bytes32, executionSelector: toFunctionSelector("trade(address,bool,uint256,uint256)"), executionParams: encodeAbiParameters([{ type: "address" }, { type: "bool" }, { type: "uint256" }, { type: "uint256" }], [STOCK, true, 5_000_000n, 0n]) }, message: bytes32, resultHash: bytes32, payment: { recipient: zero, nativeTokenAmount: 0n, erc20TokenAddress: zero, erc20TokenAmount: 0n } },
      params: { chainId: 11155111n, nonce: 0n, handlerContract: zero, handlerSelector: "0x00000000", action: 0, deadline: 0n, maxGasPrice: 0n, signer: STRANGER },
      message: bytes32,
      signature: "0x",
      data: "0x",
    }],
  });
}

const BID = { block: 12269960n, time: Date.parse("2026-12-04T14:34:00Z") / 1000 };
const PRICED = { block: 12269970n, time: Date.parse("2026-12-04T14:35:00Z") / 1000 };
TIMES[BID.block.toString()] = BID.time;
TIMES[PRICED.block.toString()] = PRICED.time;

/** One pass holding a status change's log and a fill after it, so the status change is derived at the end of the pass. */
async function pass(logs: unknown[], bus = new RingEventBus()) {
  const chain = {
    blockNumber: async () => HEAD,
    time: async (n: bigint) => TIMES[n.toString()] ?? T0 + Number(n),
    block: async (n: bigint) => ({ number: n, timestamp: T0 + Number(n), transactions: [] }),
    logs: async (q: { events: Array<{ name: string }> }) => (logs as Array<{ eventName: string }>).filter((l) => q.events.some((e) => e.name === l.eventName)),
    transactionsTo: async (_a: Address[], from: bigint, to: bigint) => (from <= REFUSED.block && to >= REFUSED.block ? [REFUSED_TX] : []),
    read: async (call: { functionName: string }) => {
      if (call.functionName === "decimals") return 18;
      if (call.functionName === "symbol") return "tNVDA";
      if (call.functionName === "name") return "Test NVIDIA";
      if (call.functionName === "priceOf") return { price: 143_712_722n, updatedAt: BigInt(T0), marketOpen: true, stale: false };
      throw new Error("not readable in this test");
    },
    receipt: async (h: Hex) => (h === REFUSED_TX ? { status: "reverted" as const, blockNumber: REFUSED.block, logs: [] } : { status: "success" as const, blockNumber: FILLED.block, logs: [] }),
    transaction: async (h: Hex) => (h === REFUSED_TX ? { from: STRANGER, to: TREASURY, input: refusedTrade(), blockNumber: REFUSED.block } : { from: STRANGER, to: MARKET, input: "0x" as Hex, blockNumber: FILLED.block }),
    replay: async () => null,
    records: async () => {
      throw new Error("no ENS in this test");
    },
  } as unknown as Chain;
  const indexer = new Indexer({ chain, deployments: deployments(), store: new MemoryMarketStore(), bus, clock: new ManualClock() });
  await indexer.tick().catch(() => undefined);
  return bus;
}

const bid = log(BID.block, BID.time, 0, "BidSubmitted", AUCTION, { id: 1n, owner: STRANGER, price: 2n ** 96n, amount: 500_000_000n });
const priced = log(PRICED.block, PRICED.time, 0, "PricePosted", MARKET, { token: STOCK, price: 143_712_722n, observedAt: BigInt(PRICED.time), marketOpen: true });

const listed = log(LISTED.block, LISTED.time, 0, "AgentListed", MARKET, { node: NODE, share: SHARE, treasury: TREASURY, name: NAME, auction: AUCTION, poolId: POOL_ID, sponsor: OWNER, totalSupply: 10_000n * 10n ** 18n });
const migrated = log(MIGRATED.block, MIGRATED.time, 0, "Initialize", MARKET, { id: POOL_ID, currency0: SHARE, currency1: USDC, fee: 10_000, tickSpacing: 200, hooks: MARKET, sqrtPriceX96: 2n ** 96n, tick: 0 });
const delisted = log(DELISTED.block, DELISTED.time, 0, "Delisted", MARKET, { node: NODE, reason: 1, navPerShare: 1_084_228n });
const filled = log(FILLED.block, FILLED.time, 0, "TradeSettled", MARKET, { treasury: TREASURY, tokenIn: USDC, tokenOut: STOCK, amountIn: 1_000_000_000n, amountOut: 6_958_326_207_817_568_977n, feedPrice: 143_700_000n, execPrice: 143_712_722n });

describe("a pass's snapshots sit where they belong in the feed", () => {
  test("a delisting derived at the end of a pass lands before a fill the pass also holds, not after it", async () => {
    const events = (await pass([listed, migrated, delisted, filled])).since(0).map((e) => ({ type: e.type, time: e.time, status: (e.data as { status?: string }).status }));
    const types = events.map((e) => `${e.type}:${e.status ?? ""}`);
    expect(types).toEqual(["fleet:", "fleet:", "agent:listed", "agent:delisting", "approval:pending", "delisting:", "treasury_refused:", "trade:refused", "trade:filled", "price:"]);
    const times = events.map((e) => Date.parse(e.time!));
    expect(times).toEqual([...times].sort((a, b) => a - b));
  });
});

describe("the whole feed, read the way the dashboard reads it", () => {
  const families = ["bid", "price", "fleet", "agent", "trade", "treasury_refused", "delisting", "approval"] as const;
  const feed = async () => {
    const bus = await pass([bid, priced, listed, migrated, delisted, filled]);
    const server = startTestServer({ seed: false, bus });
    const read = async (query: string) => (await (await server.get(`/v1/events?after=0&limit=200${query}`)).json()).data.events as Array<{ seq: number; type: string; time: string }>;
    return { server, read };
  };

  test("the unfiltered feed's times never decrease, across every family", async () => {
    const { server, read } = await feed();
    try {
      const events = await read("");
      expect(events.length).toBeGreaterThan(6);
      const times = events.map((e) => Date.parse(e.time));
      expect(times).toEqual([...times].sort((a, b) => a - b));
    } finally {
      server.stop();
    }
  });

  test("each event appears once, and the families together are exactly the unfiltered feed", async () => {
    const { server, read } = await feed();
    try {
      const all = await read("");
      const each: number[] = [];
      for (const family of families) {
        const events = await read(`&types=${family}`);
        expect(events.every((e) => e.type === family)).toBe(true);
        expect(events.length).toBeGreaterThan(0);
        each.push(...events.map((e) => e.seq));
      }
      const sorted = [...each].sort((a, b) => a - b);
      expect(new Set(each).size).toBe(each.length);
      expect(sorted).toEqual(all.map((e) => e.seq));
    } finally {
      server.stop();
    }
  });
});
