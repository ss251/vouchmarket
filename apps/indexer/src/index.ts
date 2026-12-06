import { isNotNull } from "ponder";
import { ponder } from "ponder:registry";
import { chainLog, feedCall, indexerMeta, navSample, receipt, shareListing, treasuryCall } from "ponder:schema";
import { auctionEvents, feedEvents, marketEvents, poolManagerEvents, registryEvents, settlementEvents } from "@agentic-markets/api/abi";
import type { Hex } from "viem";
import { loadDeployments, registriesOf } from "./deployments.ts";
import { indexerStartBlock } from "./env.ts";
import { readNav } from "./nav.ts";
import { replayRevert, REPLAY_ATTEMPTS } from "./replay.ts";

const deployments = loadDeployments(process.env);
const quote = deployments.market.quote.toLowerCase();
const startBlock = indexerStartBlock(process.env, deployments.firstBlock);

type LogEvent = {
  args: Record<string, unknown>;
  log: { address: Hex; logIndex: number; topics: readonly Hex[]; data: Hex };
  block: { number: bigint; timestamp: bigint };
  transaction: { hash: Hex; from: Hex; input: Hex };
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
/** The market's, the settlement's and the feed's events can each move a live listing's NAV: sample after storing them. */
const moves = new Set(["VouchMarket", "CharterSettlement", "VouchPriceFeed"]);
for (const [contract, abi] of sources) {
  for (const e of abi) {
    if (e.type !== "event" || !e.name) continue;
    const store = record(contract, e.name);
    on(`${contract}:${e.name}`, async (input) => {
      await store(input);
      if (contract === "VouchPriceFeed") await storeFeedCall(input.context, input.event as LogEvent);
      if (contract === "VouchMarket" && e.name === "AgentListed") {
        const { share, poolId } = input.event.args as { share: Hex; poolId: Hex };
        await input.context.db.insert(shareListing).values({ poolId: poolId.toLowerCase() as Hex, share: share.toLowerCase() as Hex, listedBlock: input.event.block.number, migrationBlock: null }).onConflictDoNothing();
      }
      if (moves.has(contract)) await sample(input.context, input.event.block);
    });
  }
}

const navContracts = { market: deployments.market.market, feed: deployments.market.feed, spy: deployments.market.stocks["tSPY"] ?? null };
/**
 * Pool id to share of every listing whose pool is initialized: read from the table once per process, so a restart
 * resumes with them, and kept current by Initialize. A reorg can revert an Initialize without this process
 * restarting, so sample() confirms each pool against the table before reading it.
 */
let livePools: Map<string, Hex> | null = null;
async function live(context: Ctx): Promise<Map<string, Hex>> {
  livePools ??= new Map(((await context.db.sql.select().from(shareListing).where(isNotNull(shareListing.migrationBlock))) as Array<{ poolId: Hex; share: Hex }>).map((r) => [r.poolId.toLowerCase(), r.share]));
  return livePools;
}

/** One NAV sample per live listing at this block (src/nav.ts), in one multicall, unless an earlier event in the block took it. */
async function sample(context: Ctx, block: { number: bigint; timestamp: bigint }): Promise<void> {
  const due: Array<{ id: string; share: Hex; poolId: Hex }> = [];
  for (const [poolId, share] of await live(context)) {
    const listing = (await context.db.find(shareListing, { poolId: poolId as Hex })) as { migrationBlock: bigint | null } | null;
    if (listing?.migrationBlock == null || listing.migrationBlock > block.number) continue;
    const id = `${share}:${block.number}`;
    if (!(await context.db.find(navSample, { id }))) due.push({ id, share, poolId: poolId as Hex });
  }
  if (due.length === 0) return;
  const readings = await readNav(context.client, navContracts, due, block.number);
  for (const [i, d] of due.entries()) await context.db.insert(navSample).values({ id: d.id, share: d.share, blockNumber: block.number, blockTimestamp: block.timestamp, ...readings[i]! }).onConflictDoNothing();
}

/**
 * A share pool pairs the share with the quote token: only those initializations can be a listing's migration,
 * and a listing's NAV history starts at its own. A swap in a live share pool moves its share price.
 */
const storeInitialize = record("PoolManager", "Initialize");
if (deployments.market.poolManager) {
  for (const e of poolManagerEvents) {
    on(`PoolManager:${e.name}`, async (input) => {
      const { id, currency0, currency1 } = input.event.args as { id: Hex; currency0: string; currency1: string };
      if (currency0.toLowerCase() !== quote && currency1.toLowerCase() !== quote) return;
      await storeInitialize(input);
      await storeReceipt(input.context, input.event.transaction.hash);
      const poolId = id.toLowerCase() as Hex;
      const listing = (await input.context.db.find(shareListing, { poolId })) as { share: Hex; migrationBlock: bigint | null } | null;
      if (!listing || listing.migrationBlock !== null) return;
      const pools = await live(input.context);
      await input.context.db.update(shareListing, { poolId }).set({ migrationBlock: input.event.block.number });
      pools.set(poolId, listing.share);
      await sample(input.context, input.event.block);
    });
  }
  on("PoolManager:Swap", async ({ event, context }) => {
    if ((await live(context)).has(String(event.args.id).toLowerCase())) await sample(context, event.block);
  });
}

/** A feed post or stale mark, kept with its input once per transaction: the reporter's readings ride after the call's arguments. */
async function storeFeedCall(context: Ctx, event: LogEvent): Promise<void> {
  const tx = event.transaction;
  await context.db
    .insert(feedCall)
    .values({ hash: tx.hash, blockNumber: event.block.number, blockTimestamp: event.block.timestamp, from: tx.from, input: tx.input })
    .onConflictDoNothing();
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
  if (status === "success") await sample(context, event.block);
};
if (deployments.treasuries.length > 0) on("Treasury:transaction:to", storeCall);
on("ListedTreasury:transaction:to", storeCall);

on("VouchMarket:setup", async ({ context }) => {
  await context.db
    .insert(indexerMeta)
    .values({ chainId: deployments.chainId, startBlock: BigInt(startBlock), market: deployments.market.market.toLowerCase() as Hex })
    .onConflictDoUpdate({ startBlock: BigInt(startBlock), market: deployments.market.market.toLowerCase() as Hex });
});
