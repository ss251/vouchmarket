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

/** Receipts the API reads: each treasury call's and each share pool migration's (its USDC transfers to the treasury). */
export const receipt = onchainTable("receipt", (t) => ({
  hash: t.hex().primaryKey(),
  blockNumber: t.bigint().notNull(),
  status: t.text().$type<"success" | "reverted">().notNull(),
  logs: t.json().$type<Array<{ address: `0x${string}`; topics: `0x${string}`[]; data: `0x${string}`; logIndex: number }>>().notNull(),
}));

/** What this indexer was configured with, so the API can refuse tables built for another deployment or start block. */
export const indexerMeta = onchainTable("indexer_meta", (t) => ({
  chainId: t.integer().primaryKey(),
  startBlock: t.bigint().notNull(),
  market: t.hex().notNull(),
}));
