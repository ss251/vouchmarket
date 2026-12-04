import { describe, expect, test } from "bun:test";
import { getAddress, keccak256, namehash, toBytes, type Hex } from "viem";
import type { Chain } from "../src/chain.ts";
import { parseDeployments } from "../src/deployments.ts";
import { RingEventBus } from "../src/events.ts";
import { Indexer } from "../src/indexer.ts";
import type { AgentLedger } from "../src/ledger.ts";
import { MemoryMarketStore } from "../src/store.ts";
import { ManualClock } from "./harness.ts";

const MARKET = getAddress("0x00000000000000000000000000000000000000e5");
const USDC = getAddress("0x00000000000000000000000000000000000000f6");
const REGISTRY = getAddress("0xc78bc07F45eAf26b6Ac87aD53aF2E7E06b1BBB3A");
const OTHER_REGISTRY = getAddress("0x00000000000000000000000000000000000000a9");
const SENTINEL = getAddress("0xB431A71E6a7BE8eCF537C9c45d185fedeae48Bcf");
const HOLDER_1 = getAddress("0x3dEB21A107f755241da825aCbc2aA2A65a9d5FbD");
const HOLDER_2 = getAddress("0x425dA535cbfC41b90409bB4a725E698E912842f7");
const NAME = "momentum.vouchmarket.eth";
const NODE = namehash(NAME);
const T0 = 1_796_000_000;
const hash = (n: number) => `0x${n.toString(16).padStart(64, "0")}` as Hex;
/** The token id the sentinel's unregister logged on Sepolia: momentum's label hash with version 1 in its low 32 bits. */
const TOKEN_ID = (BigInt(keccak256(toBytes("momentum"))) >> 32n << 32n) | 1n;

function setup(logs: Array<Record<string, unknown>>) {
  const deployments = parseDeployments({
    market: { VouchMarket: MARKET, CharterSettlement: MARKET, VouchPriceFeed: MARKET, tUSDC: USDC },
    ens: {
      contracts: { "AgentResolver:momentum": "0x00000000000000000000000000000000000000b7" },
      names: { [NAME]: { node: NODE, registry: REGISTRY, tokenId: "1" } },
      transactions: [{ block: "100" }],
    },
  });
  const chain = {
    blockNumber: async () => 110n,
    time: async (n: bigint) => T0 + Number(n),
    block: async (n: bigint) => ({ number: n, timestamp: T0 + Number(n), transactions: [] }),
    logs: async (q: { addresses: string[]; events: Array<{ name: string }> }) =>
      logs.filter((l) => q.events.some((e) => e.name === l.eventName) && q.addresses.some((a) => a.toLowerCase() === String(l.address).toLowerCase())),
    read: async () => {
      throw new Error("not readable in this test");
    },
    receipt: async () => ({ status: "success", blockNumber: 101n, logs: [] }),
    transaction: async () => ({ from: SENTINEL, to: MARKET, input: "0x", blockNumber: 101n }),
    replay: async () => null,
    records: async () => {
      throw new Error("no ENS in this test");
    },
  } as unknown as Chain;
  const bus = new RingEventBus();
  const indexer = new Indexer({ chain, deployments, store: new MemoryMarketStore(), bus, clock: new ManualClock() });
  const ledger = (indexer as unknown as { ledger(name: string): AgentLedger }).ledger(NAME);
  ledger.node = NODE;
  ledger.delist = { block: 101n, hash: hash(1), time: T0 + 101, reason: 1, navPerShare: 1_084_228n, by: SENTINEL };
  ledger.redemption = { block: 102n, hash: hash(2), time: T0 + 102, pot: 8_671_841_443n, outstanding: 8000n * 10n ** 18n, payoutPerShare: 1_083_980n };
  const delistings = async () => {
    await indexer.tick().catch(() => undefined);
    return bus.since(0).filter((e) => e.type === "delisting").map((e) => e.data as { redemption: { holdersPaid: number; paidUsd: string; remainingShares: string } | null; nameRemovedAt: string | null });
  };
  return { delistings, ledger };
}

const redeemed = (block: bigint, holder: string, shares: bigint, payout: bigint) => ({
  address: MARKET, blockNumber: block, logIndex: 0, transactionHash: hash(Number(block)), eventName: "Redeemed", args: { node: NODE, holder, shares, payout },
});
const unregistered = (registry: string, tokenId: bigint) => ({
  address: registry, blockNumber: 105n, logIndex: 0, transactionHash: hash(105), eventName: "LabelUnregistered", args: { tokenId, sender: SENTINEL },
});

describe("a delisted agent's redemptions and name removal", () => {
  test("each redemption publishes the delisting again, with the holders paid so far", async () => {
    const { delistings } = setup([
      redeemed(103n, HOLDER_1, 3_839_740_000_000_000_000_000n, 4_162_205_949n),
      redeemed(104n, HOLDER_2, 2_859_287_054_409_006_985_241n, 3_099_410_496n),
    ]);
    const events = await delistings();
    expect(events.map((e) => e.redemption?.holdersPaid)).toEqual([1, 2]);
    expect(events[1]!.redemption!.paidUsd).toBe("7261.616445");
    expect(events.every((e) => e.nameRemovedAt === null)).toBe(true);
  });

  test("the sentinel's unregister publishes the delisting with nameRemovedAt, read back from the chain's log", async () => {
    const { delistings, ledger } = setup([unregistered(REGISTRY, TOKEN_ID)]);
    const events = await delistings();
    expect(events).toHaveLength(1);
    expect(events[0]!.nameRemovedAt).toBe(new Date((T0 + 105) * 1000).toISOString().replace(".000Z", "Z"));
    expect(ledger.nameRemoved?.hash).toBe(hash(105));
  });

  test("an unregister in another registry, or of another label, leaves the agent's name in place", async () => {
    const other = (BigInt(keccak256(toBytes("momentum-v2"))) >> 32n << 32n) | 1n;
    const { delistings, ledger } = setup([unregistered(OTHER_REGISTRY, TOKEN_ID), unregistered(REGISTRY, other)]);
    expect(await delistings()).toEqual([]);
    expect(ledger.nameRemoved).toBeNull();
  });
});
