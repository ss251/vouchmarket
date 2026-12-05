import { describe, expect, test } from "bun:test";
import { basicAccountAbi } from "@bloxchain/sdk/abi";
import { encodeAbiParameters, encodeFunctionData, getAddress, toFunctionSelector, type Abi, type Address, type Hex } from "viem";
import type { Chain } from "../src/chain.ts";
import { parseDeployments } from "../src/deployments.ts";
import { RingEventBus } from "../src/events.ts";
import { Indexer } from "../src/indexer.ts";
import { MemoryMarketStore } from "../src/store.ts";
import { ManualClock } from "./harness.ts";

const STRANGER = getAddress("0x00000000000000000000000000000000000000a1");
const TREASURY = getAddress("0x00000000000000000000000000000000000000b2");
const OWNER = getAddress("0x00000000000000000000000000000000000000c3");
const STOCK = getAddress("0x00000000000000000000000000000000000000d4");
const MARKET = getAddress("0x00000000000000000000000000000000000000e5");
const USDC = getAddress("0x00000000000000000000000000000000000000f6");
const T0 = 1_796_000_000;
const REFUSED_TX = "0xaa" as Hex;
const hash = (n: number) => `0x${n.toString(16).padStart(64, "0")}` as Hex;

/** A treasury call the governor refused: a trade the agent asked for and the chain said no to. */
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

const settled = (block: bigint, logIndex: number) => ({
  address: MARKET, blockNumber: block, logIndex, transactionHash: hash(Number(block)), eventName: "TradeSettled",
  args: { treasury: TREASURY, tokenIn: USDC, tokenOut: STOCK, amountIn: 1_000_000_000n, amountOut: 6_958_326_207_817_568_977n, feedPrice: 143_700_000n, execPrice: 143_712_722n },
});

/** A pass over a feed of two fills with a refused call between them, which a pass only learns of after its logs. */
async function feed(logs: unknown[]) {
  const deployments = parseDeployments({
    market: { VouchMarket: MARKET, CharterSettlement: MARKET, VouchPriceFeed: MARKET, tUSDC: USDC, tNVDA: STOCK },
    governed: { treasuries: { "ai-bull": { account: TREASURY, owner: OWNER } } },
    ens: { contracts: {}, names: {}, transactions: [{ block: "199" }] },
  });
  const chain = {
    blockNumber: async () => 210n,
    time: async (n: bigint) => T0 + Number(n),
    block: async (n: bigint) => ({ number: n, timestamp: T0 + Number(n), transactions: [] }),
    logs: async (q: { events: Array<{ name: string }> }) => (logs as Array<{ eventName: string }>).filter((l) => q.events.some((e) => e.name === l.eventName)),
    transactionsTo: async (_a: Address[], from: bigint, to: bigint) => (from <= 201n && to >= 201n ? [REFUSED_TX] : []),
    read: async (call: { functionName: string }) => {
      if (call.functionName === "decimals") return 18;
      if (call.functionName === "symbol") return "tNVDA";
      if (call.functionName === "name") return "Test NVIDIA";
      if (call.functionName === "priceOf") return { price: 143_712_722n, updatedAt: BigInt(T0), marketOpen: true, stale: false };
      throw new Error("not readable in this test");
    },
    receipt: async (h: Hex) => (h === REFUSED_TX ? { status: "reverted" as const, blockNumber: 201n, logs: [] } : { status: "success" as const, blockNumber: 200n, logs: [] }),
    transaction: async (h: Hex) => (h === REFUSED_TX ? { from: STRANGER, to: TREASURY, input: refusedTrade(), blockNumber: 201n } : { from: STRANGER, to: MARKET, input: "0x" as Hex, blockNumber: 200n }),
    replay: async () => null,
    records: async () => {
      throw new Error("no ENS in this test");
    },
  } as unknown as Chain;
  const bus = new RingEventBus();
  const indexer = new Indexer({ chain, deployments, store: new MemoryMarketStore(), bus, clock: new ManualClock() });
  await indexer.tick().catch(() => undefined);
  return bus.since(0).filter((e) => e.type === "trade" || e.type === "treasury_refused");
}

describe("the feed's events in chain order", () => {
  test("a fill, the call refused between two fills, and the next fill are numbered by block and log index, so nothing steps back in time", async () => {
    const events = await feed([settled(200n, 0), settled(202n, 3)]);
    expect(events.map((e) => [e.type, e.data.id ?? null, e.time])).toEqual([
      ["trade", `${hash(200)}:0`, "2026-11-30T00:56:40Z"],
      ["treasury_refused", `${REFUSED_TX}:0`, "2026-11-30T00:56:41Z"],
      ["trade", `${REFUSED_TX}:0`, "2026-11-30T00:56:41Z"],
      ["trade", `${hash(202)}:3`, "2026-11-30T00:56:42Z"],
    ]);
    const times = events.map((e) => Date.parse(e.time!));
    expect(times).toEqual([...times].sort((a, b) => a - b));
  });

  test("the refused call's own trade sits beside its refusal, not before the fills", async () => {
    const events = await feed([settled(202n, 3)]);
    expect(events.map((e) => [e.type, e.data.id])).toEqual([
      ["treasury_refused", `${REFUSED_TX}:0`],
      ["trade", `${REFUSED_TX}:0`],
      ["trade", `${hash(202)}:3`],
    ]);
  });
});
