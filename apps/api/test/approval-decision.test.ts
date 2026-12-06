import { describe, expect, test } from "bun:test";
import { getAddress, namehash, type Hex } from "viem";
import type { Approval } from "@agentic-markets/api-types";
import type { Chain } from "../src/chain.ts";
import { parseDeployments } from "../src/deployments.ts";
import { RingEventBus } from "../src/events.ts";
import { Indexer } from "../src/indexer.ts";
import type { AgentLedger } from "../src/ledger.ts";
import { MemoryMarketStore } from "../src/store.ts";
import { ManualClock, startTestServer } from "./harness.ts";

const MARKET = getAddress("0x00000000000000000000000000000000000000e5");
const USDC = getAddress("0x00000000000000000000000000000000000000f6");
const TREASURY = getAddress("0xc274966E02f3faD328f6c3Dfa5559c9adEd18010");
const ASSET = getAddress("0x37E0C08A771e86c31185b327bc56AC1293F079ab");
const GUARDIAN = getAddress("0xB431A71E6a7BE8eCF537C9c45d185fedeae48Bcf");
const NAME = "momentum.vouchmarket.eth";
const NODE = namehash(NAME);

/** momentum's delisting on Sepolia: the delist, the guardian's tCOIN sale, then anyone's openRedemption. */
const DELIST = { tx: "0x22d73839d93e7bca8b9d67827e334877d5209938418f911290759d33c6f59c7a" as Hex, block: 12270821n, time: Date.parse("2026-12-04T17:22:24Z") / 1000 };
const SALE = { tx: "0xf7e05313c13e86332ea17ee119efeaf914f812b7617a3cc9f5fa1dae00bcc663" as Hex, block: 12270845n, time: Date.parse("2026-12-04T17:27:24Z") / 1000 };
const OPEN = { tx: "0xd805e48a22dc0772892cb880138d8958a412ca415df78b59bb3ea8ac817eea83" as Hex, block: 12270908n, time: Date.parse("2026-12-04T17:41:36Z") / 1000 };
const TIMES: Record<string, number> = { [DELIST.block.toString()]: DELIST.time, [SALE.block.toString()]: SALE.time, [OPEN.block.toString()]: OPEN.time };
const SOLD = 21_348_257_702_297_573_035n;
const RECEIVED = 1_980_581_282n;

const log = (at: { tx: Hex; block: bigint }, logIndex: number, eventName: string, args: Record<string, unknown>) => ({ address: MARKET, blockNumber: at.block, logIndex, transactionHash: at.tx, eventName, args });
const delisted = log(DELIST, 0, "Delisted", { node: NODE, reason: 1, navPerShare: 1_084_228n });
const settled = log(SALE, 299, "TradeSettled", { treasury: TREASURY, tokenIn: ASSET, tokenOut: USDC, amountIn: SOLD, amountOut: RECEIVED, feedPrice: 93_081_548n, execPrice: 92_774_844n });
const liquidated = log(SALE, 300, "Liquidated", { treasury: TREASURY, asset: ASSET, amountIn: SOLD, amountOut: RECEIVED });
const opened = log(OPEN, 0, "RedemptionOpened", { node: NODE, pot: 8_671_841_443n, outstandingShares: 8000n * 10n ** 18n, payoutPerShare: 1_083_980n });

async function replay(logs: Array<Record<string, unknown>>) {
  const deployments = parseDeployments({
    market: { VouchMarket: MARKET, CharterSettlement: MARKET, VouchPriceFeed: MARKET, tUSDC: USDC },
    ens: { contracts: {}, names: { [NAME]: { node: NODE, registry: MARKET, tokenId: "1" } }, transactions: [{ block: "12270800" }] },
  });
  const chain = {
    blockNumber: async () => 12270910n,
    time: async (n: bigint) => TIMES[n.toString()] ?? 1_796_000_000 + Number(n),
    block: async (n: bigint) => ({ number: n, timestamp: TIMES[n.toString()] ?? 0, transactions: [] }),
    logs: async (q: { events: Array<{ name: string }> }) => logs.filter((l) => q.events.some((e) => e.name === l.eventName)),
    read: async () => {
      throw new Error("not readable in this test");
    },
    receipt: async () => ({ status: "success", blockNumber: DELIST.block, logs: [] }),
    transaction: async () => ({ from: GUARDIAN, to: MARKET, input: "0x", blockNumber: DELIST.block }),
    replay: async () => null,
    records: async () => {
      throw new Error("no ENS in this test");
    },
  } as unknown as Chain;
  const bus = new RingEventBus();
  const indexer = new Indexer({ chain, deployments, store: new MemoryMarketStore(), bus, clock: new ManualClock() });
  const internal = indexer as unknown as { ledger(name: string): AgentLedger; byTreasury: Map<string, AgentLedger> };
  const ledger = internal.ledger(NAME);
  ledger.node = NODE;
  ledger.treasury = TREASURY;
  internal.byTreasury.set(TREASURY.toLowerCase(), ledger);
  await indexer.tick().catch(() => undefined);
  const server = startTestServer({ seed: false, bus });
  try {
    const res = await server.get("/v1/events?after=0&limit=200&types=approval");
    const feed = ((await res.json()).data.events as Array<{ data: Approval }>).map((e) => e.data);
    return { status: res.status, feed, approval: ledger.approvals.get("apr_1")! };
  } finally {
    server.stop();
  }
}

describe("a liquidation approval's decision", () => {
  test("names the guardian's own sale, not the openRedemption anyone may send after it", async () => {
    const { status, feed, approval } = await replay([delisted, settled, liquidated, opened]);
    expect(status).toBe(200);
    expect(feed.at(-1)?.id).toBe("apr_1");
    expect(feed.at(-1)?.decision?.hash).toBe(SALE.tx);
    expect(approval.kind).toBe("liquidation");
    expect(approval.status).toBe("approved");
    expect(approval.request.hash).toBe(DELIST.tx);
    expect(approval.decision?.hash).toBe(SALE.tx);
    expect(approval.decision?.block).toBe(Number(SALE.block));
    expect(approval.decidedAt).toBe("2026-12-04T17:27:24Z");
  });

  test("with no sale to name, the approval carries no decision transaction", async () => {
    const { feed, approval } = await replay([delisted, opened]);
    expect(approval.status).toBe("approved");
    expect(approval.decision).toBeNull();
    expect(feed.at(-1)?.decision).toBeNull();
  });
});
