import { describe, expect, test } from "bun:test";
import { getAddress, type Hex } from "viem";
import type { Trade } from "@agentic-markets/api-types";
import type { Chain } from "../src/chain.ts";
import { parseDeployments } from "../src/deployments.ts";
import { RingEventBus } from "../src/events.ts";
import { Indexer } from "../src/indexer.ts";
import type { AgentLedger } from "../src/ledger.ts";
import { MemoryMarketStore } from "../src/store.ts";
import { ManualClock } from "./harness.ts";

const MARKET = getAddress("0x00000000000000000000000000000000000000e5");
const USDC = getAddress("0x00000000000000000000000000000000000000f6");
const TREASURY = getAddress("0xc274966E02f3faD328f6c3Dfa5559c9adEd18010");
const ASSET = getAddress("0x37E0C08A771e86c31185b327bc56AC1293F079ab");
const NAME = "momentum.vouchmarket.eth";
const T0 = 1_796_000_000;
/** momentum's tCOIN liquidation on Sepolia (block 12270845): TradeSettled at log 299, Liquidated at log 300. */
const TX = "0xf7e05313c13e86332ea17ee119efeaf914f812b7617a3cc9f5fa1dae00bcc663" as Hex;
const SOLD = 21_348_257_702_297_573_035n;
const RECEIVED = 1_980_581_282n;

const settled = (tx: Hex, logIndex: number, amountIn: bigint, amountOut: bigint) => ({
  address: MARKET, blockNumber: 101n, logIndex, transactionHash: tx, eventName: "TradeSettled",
  args: { treasury: TREASURY, tokenIn: ASSET, tokenOut: USDC, amountIn, amountOut, feedPrice: 93_081_548n, execPrice: 92_774_844n },
});
const liquidated = (tx: Hex, logIndex: number, amountIn: bigint, amountOut: bigint) => ({
  address: MARKET, blockNumber: 101n, logIndex, transactionHash: tx, eventName: "Liquidated", args: { treasury: TREASURY, asset: ASSET, amountIn, amountOut },
});

async function trades(logs: Array<Record<string, unknown>>) {
  const deployments = parseDeployments({ market: { VouchMarket: MARKET, CharterSettlement: MARKET, VouchPriceFeed: MARKET, tUSDC: USDC } });
  const chain = {
    blockNumber: async () => 110n,
    time: async (n: bigint) => T0 + Number(n),
    block: async (n: bigint) => ({ number: n, timestamp: T0 + Number(n), transactions: [] }),
    logs: async (q: { addresses: string[]; events: Array<{ name: string }> }) =>
      logs.filter((l) => q.events.some((e) => e.name === l.eventName) && q.addresses.some((a) => a.toLowerCase() === String(l.address).toLowerCase())),
    read: async () => {
      throw new Error("not readable in this test");
    },
    replay: async () => null,
  } as unknown as Chain;
  const bus = new RingEventBus();
  const indexer = new Indexer({ chain, deployments, store: new MemoryMarketStore(), bus, clock: new ManualClock() });
  const internal = indexer as unknown as { ledger(name: string): AgentLedger; byTreasury: Map<string, AgentLedger> };
  const ledger = internal.ledger(NAME);
  ledger.treasury = TREASURY;
  internal.byTreasury.set(TREASURY.toLowerCase(), ledger);
  await indexer.tick().catch(() => undefined);
  return { published: bus.since(0).filter((e) => e.type === "trade").map((e) => e.data as Trade), ledger };
}

describe("a liquidation's trades", () => {
  test("a liquidation is one trade: the TradeSettled its swap logs first adds none", async () => {
    const { published, ledger } = await trades([settled(TX, 299, SOLD, RECEIVED), liquidated(TX, 300, SOLD, RECEIVED)]);
    expect(published.map((t) => [t.id, t.path, t.side, t.quantity, t.notionalUsd])).toEqual([[`${TX}:300`, "liquidation", "sell", "21.348257702297573035", "1980.581282"]]);
    expect([...ledger.trades.keys()]).toEqual([`${TX}:300`]);
    expect(ledger.liquidations).toHaveLength(1);
  });

  test("two partial liquidations in one transaction are two trades", async () => {
    const half = SOLD / 2n;
    const { published } = await trades([settled(TX, 10, half, 990_000_000n), liquidated(TX, 11, half, 990_000_000n), settled(TX, 20, half, 990_581_282n), liquidated(TX, 21, half, 990_581_282n)]);
    expect(published.map((t) => [t.id, t.path])).toEqual([
      [`${TX}:11`, "liquidation"],
      [`${TX}:21`, "liquidation"],
    ]);
  });

  test("a trade settled in another transaction, or for another amount, stays a trade", async () => {
    const other = "0x00000000000000000000000000000000000000000000000000000000000000aa" as Hex;
    const { published } = await trades([settled(other, 5, SOLD, RECEIVED), settled(TX, 299, SOLD, RECEIVED - 1n), liquidated(TX, 300, SOLD, RECEIVED)]);
    expect(published.map((t) => [t.id, t.path])).toEqual([
      [`${other}:5`, "auto"],
      [`${TX}:299`, "auto"],
      [`${TX}:300`, "liquidation"],
    ]);
  });
});
