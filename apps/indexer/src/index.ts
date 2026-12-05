import { ponder } from "ponder:registry";
import { chainLog, indexerMeta, receipt, treasuryCall } from "ponder:schema";
import { auctionEvents, feedEvents, marketEvents, poolManagerEvents, registryEvents, settlementEvents } from "@agentic-markets/api/abi";
import type { Hex } from "viem";
import { loadDeployments, registriesOf } from "./deployments.ts";
import { indexerStartBlock } from "./env.ts";
import { replayRevert, REPLAY_ATTEMPTS } from "./replay.ts";

const deployments = loadDeployments(process.env);
const quote = deployments.market.quote.toLowerCase();
const startBlock = indexerStartBlock(process.env, deployments.firstBlock);

type LogEvent = {
  args: Record<string, unknown>;
  log: { address: Hex; logIndex: number; topics: readonly Hex[]; data: Hex };
  block: { number: bigint; timestamp: bigint };
  transaction: { hash: Hex; from: Hex };
};
type Ctx = { db: any; client: any };

const record = (contract: string, eventName: string) => async ({ event, context }: { event: LogEvent; context: Ctx }) => {
  await context.db
    .insert(chainLog)
    .values({
      id: `${event.transaction.hash}:${event.log.logIndex}`,
      blockNumber: event.block.number,
      blockTimestamp: event.block.timestamp,
      logIndex: event.log.logIndex,
      transactionHash: event.transaction.hash,
      transactionFrom: event.transaction.from,
      address: event.log.address,
      topic0: event.log.topics[0]!,
      topics: [...event.log.topics],
      data: event.log.data,
      contract,
      eventName,
    })
    .onConflictDoNothing();
};

const on = ponder.on.bind(ponder) as unknown as (name: string, fn: (input: { event: any; context: any }) => Promise<void>) => void;
type Source = [string, ReadonlyArray<{ type: string; name?: string }>];
const sources: Source[] = [
  ["VouchMarket", marketEvents],
  ["CharterSettlement", settlementEvents],
  ["VouchPriceFeed", feedEvents],
  ["Auction", auctionEvents],
  ...(registriesOf(deployments).length > 0 ? [["Registry", registryEvents] as Source] : []),
];
for (const [contract, abi] of sources) for (const e of abi) if (e.type === "event" && e.name) on(`${contract}:${e.name}`, record(contract, e.name));

/** A share pool pairs the share with the quote token: only those initializations can be a listing's migration. */
const storeInitialize = record("PoolManager", "Initialize");
if (deployments.market.poolManager) for (const e of poolManagerEvents) {
  on(`PoolManager:${e.name}`, async (input) => {
    const { currency0, currency1 } = input.event.args as { currency0: string; currency1: string };
    if (currency0.toLowerCase() !== quote && currency1.toLowerCase() !== quote) return;
    await storeInitialize(input);
    await storeReceipt(input.context, input.event.transaction.hash);
  });
}

async function storeReceipt(context: Ctx, hash: Hex): Promise<void> {
  const r = await context.client.getTransactionReceipt({ hash });
  await context.db
    .insert(receipt)
    .values({
      hash,
      blockNumber: r.blockNumber,
      status: r.status,
      logs: r.logs.map((l: { address: Hex; topics: Hex[]; data: Hex; logIndex: number }) => ({ address: l.address.toLowerCase() as Hex, topics: [...l.topics], data: l.data, logIndex: l.logIndex })),
    })
    .onConflictDoNothing();
}

/**
 * A call to a treasury, reverted ones included (patches/ponder@0.18.9.patch): the API reads a call's logs for
 * inner failures and replays a reverted one for its revert reason, as its own block scan did.
 */
const storeCall = async ({ event, context }: { event: any; context: Ctx }) => {
  const tx = event.transaction as { hash: Hex; from: Hex; to: Hex; input: Hex; transactionIndex: number };
  const status = event.transactionReceipt.status as "success" | "reverted";
  let replay: Hex | null = null;
  if (status === "reverted") {
    for (let attempt = 0; attempt < REPLAY_ATTEMPTS && replay === null; attempt++) replay = await replayRevert(context.client, { from: tx.from, to: tx.to, data: tx.input, blockNumber: event.block.number });
  }
  await context.db
    .insert(treasuryCall)
    .values({ hash: tx.hash, blockNumber: event.block.number, blockTimestamp: event.block.timestamp, transactionIndex: tx.transactionIndex, from: tx.from.toLowerCase() as Hex, to: tx.to.toLowerCase() as Hex, input: tx.input, status, replay })
    .onConflictDoNothing();
  await storeReceipt(context, tx.hash);
};
if (deployments.treasuries.length > 0) on("Treasury:transaction:to", storeCall);
on("ListedTreasury:transaction:to", storeCall);

on("VouchMarket:setup", async ({ context }) => {
  await context.db
    .insert(indexerMeta)
    .values({ chainId: deployments.chainId, startBlock: BigInt(startBlock), market: deployments.market.market.toLowerCase() as Hex })
    .onConflictDoUpdate({ startBlock: BigInt(startBlock), market: deployments.market.market.toLowerCase() as Hex });
});
