import { describe, expect, test } from "bun:test";
import { basicAccountAbi } from "@bloxchain/sdk/abi";
import { encodeAbiParameters, encodeFunctionData, getAddress, toFunctionSelector, type Abi, type Address, type Hex } from "viem";
import type { Chain } from "../src/chain.ts";
import { parseDeployments } from "../src/deployments.ts";
import { RingEventBus } from "../src/events.ts";
import { pretty, priceText, sharesText, usdText } from "../src/format.ts";
import { Indexer } from "../src/indexer.ts";
import { newLedger } from "../src/ledger.ts";
import { MemoryMarketStore } from "../src/store.ts";
import { ManualClock } from "./harness.ts";

describe("number formatting follows the dashboard", () => {
  test("usdText is fmtUsd without the dollar sign", () => {
    expect(usdText("1000.000000")).toBe("1,000.00");
    expect(usdText("12440")).toBe("12,440.00");
    expect(usdText("0.005")).toBe("0.01");
    expect(usdText("0.004999")).toBe("0.00");
    expect(usdText("1234567.895")).toBe("1,234,567.90");
    expect(usdText("-3.456")).toBe("-3.46");
    expect(usdText("-0.001")).toBe("0.00");
  });
  test("sharesText keeps four places and trims the zeros", () => {
    expect(sharesText("6.958326207817568977")).toBe("6.9583");
    expect(sharesText("1724.000000000000000000")).toBe("1,724");
    expect(sharesText("1724.5")).toBe("1,724.5");
    expect(sharesText("0.99996")).toBe("1");
    expect(sharesText("0.00004")).toBe("0");
  });
  test("priceText is fmtSharePrice: four places under 10, two from there", () => {
    expect(priceText("143.712722")).toBe("143.71");
    expect(priceText("1.271")).toBe("1.2710");
    expect(priceText("0.842")).toBe("0.8420");
    expect(priceText("9.99996")).toBe("10.0000");
    expect(priceText("10")).toBe("10.00");
  });
  test("pretty rounds carries through the whole part", () => {
    expect(pretty("999.999", 2)).toBe("1,000.00");
    expect(pretty("5", 0)).toBe("5");
    expect(pretty("0.5", 0)).toBe("1");
  });
});

const STRANGER = getAddress("0x00000000000000000000000000000000000000a1");
const TREASURY = getAddress("0x00000000000000000000000000000000000000b2");
const OWNER = getAddress("0x00000000000000000000000000000000000000c3");
const STOCK = getAddress("0x00000000000000000000000000000000000000d4");
const MARKET = getAddress("0x00000000000000000000000000000000000000e5");
const USDC = getAddress("0x00000000000000000000000000000000000000f6");

function metaCall(selector: Hex, params: Hex): Hex {
  const zero = "0x0000000000000000000000000000000000000000" as Address;
  const bytes32 = ("0x" + "00".repeat(32)) as Hex;
  return encodeFunctionData({
    abi: basicAccountAbi as Abi,
    functionName: "requestAndApproveExecution",
    args: [{
      txRecord: { txId: 0n, releaseTime: 0n, status: 0, params: { requester: STRANGER, target: MARKET, value: 0n, gasLimit: 0n, operationType: bytes32, executionSelector: selector, executionParams: params }, message: bytes32, resultHash: bytes32, payment: { recipient: zero, nativeTokenAmount: 0n, erc20TokenAddress: zero, erc20TokenAmount: 0n } },
      params: { chainId: 11155111n, nonce: 0n, handlerContract: zero, handlerSelector: "0x00000000", action: 0, deadline: 0n, maxGasPrice: 0n, signer: STRANGER },
      message: bytes32,
      signature: "0x",
      data: "0x",
    }],
  });
}

function indexerWith(input: Hex, hash: Hex, logs: unknown[], blockFailures = 0) {
  let failures = blockFailures;
  const deployments = parseDeployments({
    market: { VouchMarket: MARKET, CharterSettlement: MARKET, VouchPriceFeed: MARKET, tUSDC: USDC, tNVDA: STOCK },
    governed: { treasuries: { "ai-bull": { account: TREASURY, owner: OWNER } } },
    ens: { contracts: {}, names: {}, transactions: [{ block: "101" }] },
  });
  const chain = {
    blockNumber: async () => 105n,
    time: async (n: bigint) => 1_796_000_000 + Number(n),
    block: async (n: bigint) => (failures-- > 0 ? Promise.reject(new Error("rpc down")) : { number: n, timestamp: 1_796_000_000 + Number(n), transactions: n === 103n ? [{ hash, from: STRANGER, to: TREASURY, input, blockNumber: n }] : [] }),
    logs: async (q: { events: Array<{ name: string }> }) => (logs as Array<{ eventName: string }>).filter((l) => q.events.some((e) => e.name === l.eventName)),
    read: async (call: { functionName: string }) => {
      if (call.functionName === "decimals") return 18;
      if (call.functionName === "symbol") return "tNVDA";
      if (call.functionName === "name") return "Test NVIDIA";
      if (call.functionName === "priceOf") return { price: 143_712_722n, updatedAt: 1_796_000_000n, marketOpen: true, stale: false };
      throw new Error("not readable in this test");
    },
    receipt: async () => ({ status: "reverted", blockNumber: 103n, logs: [] }),
    transaction: async () => ({ from: STRANGER, to: TREASURY, input, blockNumber: 103n }),
    replay: async () => null,
    records: async () => {
      throw new Error("no ENS in this test");
    },
  } as unknown as Chain;
  const bus = new RingEventBus();
  const indexer = new Indexer({ chain, deployments, store: new MemoryMarketStore(), bus, clock: new ManualClock() });
  const reasons = async () => {
    for (let pass = 0; pass <= blockFailures; pass++) await indexer.tick().catch(() => undefined);
    return bus.since(0).filter((e) => e.type === "trade").map((e) => (e.data as { reason: string }).reason);
  };
  return reasons;
}

describe("a pass that fails after reading a chunk", () => {
  test("is rescanned without publishing the chunk's events twice", async () => {
    const settled = { address: MARKET, blockNumber: 104n, logIndex: 0, transactionHash: ("0x" + "ef".repeat(32)) as Hex, eventName: "TradeSettled", args: { treasury: TREASURY, tokenIn: USDC, tokenOut: STOCK, amountIn: 1_000_000_000n, amountOut: 6_958_326_207_817_568_977n, feedPrice: 143_700_000n, execPrice: 143_712_722n } };
    expect(await indexerWith("0x", ("0x" + "cd".repeat(32)) as Hex, [settled], 2)()).toEqual(["Bought 6.9583 tNVDA for 1,000.00 USDC at 143.71."]);
  });
});

describe("agent and ipo events", () => {
  test("each status change is published once, however many passes see it", () => {
    const ledger = newLedger("ai-bull.vouchmarket.eth", "ai-bull");
    const indexer = new Indexer({ chain: {} as Chain, deployments: parseDeployments({}), store: new MemoryMarketStore(), bus: new RingEventBus(), clock: new ManualClock() });
    const pass = (status: string) => (indexer as unknown as { derivedEvents(built: unknown[], prices: unknown[], head: bigint): Array<{ event: { type: string; data: { status: string } } }> }).derivedEvents([{ ledger, agent: { status, nav: null }, ipo: { status } }], [], 100n).map((e) => e.event.type + ":" + e.event.data.status);
    expect(pass("auction")).toEqual(["agent:auction", "ipo:auction"]);
    expect(pass("auction")).toEqual([]);
    expect(pass("auction")).toEqual([]);
    expect(pass("ended")).toEqual(["agent:ended", "ipo:ended"]);
    expect(pass("ended")).toEqual([]);
  });
});

describe("the reason of a trade", () => {
  test("a refused trade rounds its amount the way the dashboard does", async () => {
    const input = metaCall(toFunctionSelector("trade(address,bool,uint256,uint256)"), encodeAbiParameters([{ type: "address" }, { type: "bool" }, { type: "uint256" }, { type: "uint256" }], [STOCK, true, 1_000_000_000n, 0n]));
    expect(await indexerWith(input, ("0x" + "cd".repeat(32)) as Hex, [])()).toEqual(["Tried to buy 1,000.00 USDC of tNVDA."]);
  });
  test("a filled trade shows four places of shares, two of USDC and the fill price as fmtSharePrice", async () => {
    const settled = { address: MARKET, blockNumber: 104n, logIndex: 0, transactionHash: ("0x" + "ef".repeat(32)) as Hex, eventName: "TradeSettled", args: { treasury: TREASURY, tokenIn: USDC, tokenOut: STOCK, amountIn: 1_000_000_000n, amountOut: 6_958_326_207_817_568_977n, feedPrice: 143_700_000n, execPrice: 143_712_722n } };
    const input = "0x" as Hex;
    expect(await indexerWith(input, ("0x" + "cd".repeat(32)) as Hex, [settled])()).toEqual(["Bought 6.9583 tNVDA for 1,000.00 USDC at 143.71."]);
    const sold = { ...settled, args: { ...settled.args, tokenIn: STOCK, tokenOut: USDC, amountIn: 6_958_326_207_817_568_977n, amountOut: 1_000_000_000n } };
    expect(await indexerWith(input, ("0x" + "cd".repeat(32)) as Hex, [sold])()).toEqual(["Sold 6.9583 tNVDA for 1,000.00 USDC at 143.71."]);
  });
});
