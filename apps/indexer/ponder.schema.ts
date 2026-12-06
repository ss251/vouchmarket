import { index, onchainTable } from "ponder";

/**
 * Every log the API's indexer reads, kept raw (topics and data) so the API decodes it with the same
 * viem ABI decoding eth_getLogs gave it. One row per log; `id` is "<transaction hash>:<log index>".
 */
export const chainLog = onchainTable(
  "chain_log",
  (t) => ({
    id: t.text().primaryKey(),
    blockNumber: t.bigint().notNull(),
    blockTimestamp: t.bigint().notNull(),
    logIndex: t.integer().notNull(),
    transactionHash: t.hex().notNull(),
    transactionFrom: t.hex().notNull(),
    address: t.hex().notNull(),
    topic0: t.hex().notNull(),
    topics: t.json().$type<`0x${string}`[]>().notNull(),
    data: t.hex().notNull(),
    contract: t.text().notNull(),
    eventName: t.text().notNull(),
  }),
  (table) => ({
    byBlock: index().on(table.blockNumber),
    byAddress: index().on(table.address, table.topic0, table.blockNumber),
  }),
);

/**
 * Every transaction sent to an agent treasury, reverted ones included, with what the API needs to explain
 * a refused call: its logs and, for a reverted one, the revert data of the call replayed on the block before.
 */
export const treasuryCall = onchainTable(
  "treasury_call",
  (t) => ({
    hash: t.hex().primaryKey(),
    blockNumber: t.bigint().notNull(),
    blockTimestamp: t.bigint().notNull(),
    transactionIndex: t.integer().notNull(),
    from: t.hex().notNull(),
    to: t.hex().notNull(),
    input: t.hex().notNull(),
    status: t.text().$type<"success" | "reverted">().notNull(),
    /** Revert data of the replay: null when the replay did not revert, "0x" when it reverted without data. */
    replay: t.hex(),
  }),
  (table) => ({
    byBlock: index().on(table.blockNumber),
    byTo: index().on(table.to, table.blockNumber),
  }),
);

/**
 * Every transaction that logged a VouchPriceFeed event (a post or a stale mark), with its input. The reporter
 * appends what it read for each token after the call's arguments (packages/abis/src/feedReadings.ts), and the API
 * serves those readings as each price's sources.
 */
export const feedCall = onchainTable(
  "feed_call",
  (t) => ({
    hash: t.hex().primaryKey(),
    blockNumber: t.bigint().notNull(),
    blockTimestamp: t.bigint().notNull(),
    from: t.hex().notNull(),
    input: t.hex().notNull(),
  }),
  (table) => ({
    byBlock: index().on(table.blockNumber),
  }),
);

/** Receipts the API reads: each treasury call's and each share pool migration's (its USDC transfers to the treasury). */
export const receipt = onchainTable("receipt", (t) => ({
  hash: t.hex().primaryKey(),
  blockNumber: t.bigint().notNull(),
  status: t.text().$type<"success" | "reverted">().notNull(),
  logs: t.json().$type<Array<{ address: `0x${string}`; topics: `0x${string}`[]; data: `0x${string}`; logIndex: number }>>().notNull(),
}));

/** Each listing's share pool, from AgentListed; `migrationBlock` is the block its pool was initialized, when it went live. */
export const shareListing = onchainTable("share_listing", (t) => ({
  poolId: t.hex().primaryKey(),
  share: t.hex().notNull(),
  listedBlock: t.bigint().notNull(),
  migrationBlock: t.bigint(),
}));

/**
 * A live listing's NAV per share, its share pool's sqrt price and tSPY's feed price, read at every block where
 * one of them can change (a feed post, a trade, a redemption, a delisting, a swap in a share pool, a call to a
 * treasury), from the block its pool was initialized. The API's history since listing, kept across restarts.
 * `id` is "<share>:<block>"; a read that reverts is null.
 */
export const navSample = onchainTable(
  "nav_sample",
  (t) => ({
    id: t.text().primaryKey(),
    share: t.hex().notNull(),
    blockNumber: t.bigint().notNull(),
    blockTimestamp: t.bigint().notNull(),
    navPerShare: t.bigint(),
    sqrtPriceX96: t.bigint(),
    spyPrice: t.bigint(),
  }),
  (table) => ({
    byBlock: index().on(table.blockNumber),
  }),
);

/** What this indexer was configured with, so the API can refuse tables built for another deployment or start block. */
export const indexerMeta = onchainTable("indexer_meta", (t) => ({
  chainId: t.integer().primaryKey(),
  startBlock: t.bigint().notNull(),
  market: t.hex().notNull(),
}));
