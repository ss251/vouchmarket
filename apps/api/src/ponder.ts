import { SQL } from "bun";
import { decodeEventLog, toEventSelector, type AbiEvent, type Address, type Hex } from "viem";
import type { Chain, ChainLog, ChainReceipt, ChainTransaction, NavSample } from "./chain.ts";

/** A row of Ponder's chain_log table (apps/indexer/ponder.schema.ts): one log, kept raw. */
export interface LogRow {
  blockNumber: bigint;
  blockTimestamp: number;
  logIndex: number;
  transactionHash: Hex;
  transactionFrom: Address;
  address: Address;
  topics: Hex[];
  data: Hex;
}

/** A row of Ponder's treasury_call table: a transaction sent to a treasury. */
export interface CallRow {
  hash: Hex;
  blockNumber: bigint;
  blockTimestamp: number;
  from: Address;
  to: Address;
  input: Hex;
  status: "success" | "reverted";
  /** Revert data of the replay on the block before; null when the replay did not revert. */
  replay: Hex | null;
}

/** What the API reads from the indexer's database; tests supply their own. */
export interface PonderRows {
  /** The newest block Ponder has fully indexed, or null before it has indexed any. */
  checkpoint(chainId: number): Promise<{ block: bigint; time: number } | null>;
  /** Logs from any of the addresses whose first topic is one of `topic0s`, oldest first. */
  logs(query: { addresses: Address[]; topic0s: Hex[]; fromBlock: bigint; toBlock: bigint }): Promise<LogRow[]>;
  /** Transactions sent to any of the addresses, oldest first. */
  calls(query: { to: Address[]; fromBlock: bigint; toBlock: bigint }): Promise<CallRow[]>;
  receipt(hash: Hex): Promise<ChainReceipt | null>;
  /** The start block and market address the indexer was configured with, or null before it has started. */
  meta(chainId: number): Promise<{ startBlock: bigint; market: Address } | null>;
  /** Every live listing's NAV samples in the block range, oldest first. */
  navSamples(query: { fromBlock: bigint; toBlock: bigint }): Promise<NavSample[]>;
  /** Every price feed transaction in the block range, with its input. */
  feedCalls(query: { fromBlock: bigint; toBlock: bigint }): Promise<Array<{ hash: Hex; input: Hex }>>;
}

/** A Ponder checkpoint is fixed-width digits: block timestamp (10), chain id (16), block number (16), then the event's position. */
export function decodeCheckpoint(checkpoint: string): { time: number; chainId: number; block: bigint } {
  if (!/^\d{42,}$/.test(checkpoint)) throw new Error(`Not a Ponder checkpoint: "${checkpoint.slice(0, 80)}"`);
  return { time: Number(checkpoint.slice(0, 10)), chainId: Number(checkpoint.slice(10, 26)), block: BigInt(checkpoint.slice(26, 42)) };
}

const SCHEMA = /^[A-Za-z_][A-Za-z0-9_]{0,62}$/;
const lower = (a: string) => a.toLowerCase();
const json = <T>(v: unknown): T => (typeof v === "string" ? (JSON.parse(v) as T) : (v as T));
const list = (values: readonly string[], from: number) => values.map((_, i) => `$${i + from}`).join(", ");

/** Reads Ponder's tables from Postgres through Bun's client; `schema` is the views schema the indexer publishes. */
export function postgresRows(url: string, schema: string): PonderRows & { close(): Promise<void> } {
  if (!SCHEMA.test(schema)) throw new Error(`PONDER_SCHEMA must be a plain Postgres name, got "${schema}".`);
  const sql = new SQL(url, { max: 4, idleTimeout: 30 });
  const table = (name: string) => `"${schema}"."${name}"`;
  return {
    async checkpoint(chainId) {
      const rows = (await sql.unsafe(`select latest_checkpoint from ${table("_ponder_checkpoint")} where chain_id = $1`, [chainId])) as Array<{ latest_checkpoint: string }>;
      if (rows.length === 0) return null;
      const c = decodeCheckpoint(rows[0]!.latest_checkpoint);
      return c.block === 0n ? null : { block: c.block, time: c.time };
    },
    async logs({ addresses, topic0s, fromBlock, toBlock }) {
      if (addresses.length === 0 || topic0s.length === 0) return [];
      const a = addresses.map(lower);
      const t = topic0s.map(lower);
      const rows = (await sql.unsafe(
        `select block_number, block_timestamp, log_index, transaction_hash, transaction_from, address, topics, data from ${table("chain_log")}
         where block_number between $1 and $2 and address in (${list(a, 3)}) and topic0 in (${list(t, 3 + a.length)})
         order by block_number, log_index`,
        [fromBlock.toString(), toBlock.toString(), ...a, ...t],
      )) as Array<Record<string, unknown>>;
      return rows.map((r) => ({
        blockNumber: BigInt(r["block_number"] as string),
        blockTimestamp: Number(r["block_timestamp"]),
        logIndex: Number(r["log_index"]),
        transactionHash: r["transaction_hash"] as Hex,
        transactionFrom: r["transaction_from"] as Address,
        address: r["address"] as Address,
        topics: json<Hex[]>(r["topics"]),
        data: r["data"] as Hex,
      }));
    },
    async calls({ to, fromBlock, toBlock }) {
      if (to.length === 0) return [];
      const a = to.map(lower);
      const rows = (await sql.unsafe(
        `select hash, block_number, block_timestamp, "from", "to", input, status, replay from ${table("treasury_call")}
         where block_number between $1 and $2 and "to" in (${list(a, 3)}) order by block_number, transaction_index`,
        [fromBlock.toString(), toBlock.toString(), ...a],
      )) as Array<Record<string, unknown>>;
      return rows.map((r) => ({
        hash: r["hash"] as Hex,
        blockNumber: BigInt(r["block_number"] as string),
        blockTimestamp: Number(r["block_timestamp"]),
        from: r["from"] as Address,
        to: r["to"] as Address,
        input: r["input"] as Hex,
        status: r["status"] as "success" | "reverted",
        replay: (r["replay"] as Hex | null) ?? null,
      }));
    },
    async receipt(hash) {
      const rows = (await sql.unsafe(`select block_number, status, logs from ${table("receipt")} where hash = $1`, [lower(hash)])) as Array<Record<string, unknown>>;
      const r = rows[0];
      if (!r) return null;
      return { status: r["status"] as "success" | "reverted", blockNumber: BigInt(r["block_number"] as string), logs: json<ChainReceipt["logs"]>(r["logs"]) };
    },
    async meta(chainId) {
      const rows = (await sql.unsafe(`select start_block, market from ${table("indexer_meta")} where chain_id = $1`, [chainId])) as Array<Record<string, unknown>>;
      const r = rows[0];
      return r ? { startBlock: BigInt(r["start_block"] as string), market: r["market"] as Address } : null;
    },
    async navSamples({ fromBlock, toBlock }) {
      const rows = (await sql.unsafe(
        `select share, block_number, block_timestamp, nav_per_share, sqrt_price_x_96, spy_price from ${table("nav_sample")}
         where block_number between $1 and $2 order by block_number, share`,
        [fromBlock.toString(), toBlock.toString()],
      )) as Array<Record<string, unknown>>;
      const big = (v: unknown) => (v === null || v === undefined ? null : BigInt(v as string));
      return rows.map((r) => ({
        share: r["share"] as Address,
        blockNumber: BigInt(r["block_number"] as string),
        blockTimestamp: Number(r["block_timestamp"]),
        navPerShare: big(r["nav_per_share"]),
        sqrtPriceX96: big(r["sqrt_price_x_96"]),
        spyPrice: big(r["spy_price"]),
      }));
    },
    async feedCalls({ fromBlock, toBlock }) {
      const rows = (await sql.unsafe(`select hash, input from ${table("feed_call")} where block_number between $1 and $2`, [fromBlock.toString(), toBlock.toString()])) as Array<Record<string, unknown>>;
      return rows.map((r) => ({ hash: r["hash"] as Hex, input: r["input"] as Hex }));
    },
    close: () => sql.close(),
  };
}

export interface PonderChainOptions {
  /** The RPC chain: contract reads, ENS records and anything the indexer's tables do not hold. */
  rpc: Chain;
  rows: PonderRows;
  chainId: number;
  /** Blocks Ponder may trail the RPC's head before a pass fails and the served data is marked stale. */
  maxLagBlocks: bigint;
  /** The API indexer's market and first block: tables built for another market, or from a later block, are refused. */
  expect: { market: Address; firstBlock: bigint };
}

/**
 * The indexer's chain with its history read from Ponder's tables instead of eth_getLogs and per-block
 * scans: logs, the transactions sent to treasuries, their receipts and replays, block times, and each
 * listing's NAV samples since listing. Its head is the newest block Ponder has indexed, so a pass never
 * reads past what the tables hold. Contract reads and ENS records still go to the RPC.
 */
export function ponderChain(o: PonderChainOptions): Chain {
  const { rpc, rows } = o;
  const times = new Map<bigint, number>();
  const calls = new Map<string, CallRow>();
  const replays = new Map<string, Hex | null>();
  const replayKey = (c: { from: string; to: string; data: string; blockNumber: bigint }) => `${lower(c.from)}|${lower(c.to)}|${c.blockNumber}|${lower(c.data)}`;
  return {
    ...rpc,
    async blockNumber() {
      const [meta, checkpoint, head] = await Promise.all([rows.meta(o.chainId), rows.checkpoint(o.chainId), rpc.blockNumber()]);
      if (!checkpoint || !meta) throw new Error("The Ponder indexer has not indexed any block yet.");
      if (lower(meta.market) !== lower(o.expect.market)) throw new Error(`The Ponder indexer's tables are for market ${meta.market}, not ${o.expect.market}.`);
      if (meta.startBlock > o.expect.firstBlock) throw new Error(`The Ponder indexer starts at block ${meta.startBlock}, after the API's first block ${o.expect.firstBlock}: its tables would miss history.`);
      if (head > checkpoint.block + o.maxLagBlocks) throw new Error(`The Ponder indexer is ${head - checkpoint.block} blocks behind the chain (block ${checkpoint.block}, head ${head}).`);
      times.set(checkpoint.block, checkpoint.time);
      return checkpoint.block;
    },
    async time(number) {
      return times.get(number) ?? rpc.time(number);
    },
    async logs({ addresses, events, fromBlock, toBlock }) {
      const found = await rows.logs({ addresses, topic0s: events.map((e) => toEventSelector(e as AbiEvent)), fromBlock, toBlock });
      const out: ChainLog[] = [];
      for (const r of found) {
        times.set(r.blockNumber, r.blockTimestamp);
        let decoded: { eventName: string; args: unknown };
        try {
          decoded = decodeEventLog({ abi: events as readonly AbiEvent[], topics: r.topics as [Hex, ...Hex[]], data: r.data, strict: true }) as never;
        } catch {
          continue;
        }
        out.push({ address: r.address, blockNumber: r.blockNumber, logIndex: r.logIndex, transactionHash: r.transactionHash, eventName: decoded.eventName, args: decoded.args as Record<string, unknown>, transactionFrom: r.transactionFrom });
      }
      return out;
    },
    async transactionsTo(addresses, fromBlock, toBlock) {
      const found = await rows.calls({ to: addresses, fromBlock, toBlock });
      for (const c of found) {
        times.set(c.blockNumber, c.blockTimestamp);
        calls.set(lower(c.hash), c);
        if (c.status === "reverted") replays.set(replayKey({ from: c.from, to: c.to, data: c.input, blockNumber: c.blockNumber }), c.replay);
      }
      return found.map((c) => c.hash);
    },
    async transaction(hash): Promise<ChainTransaction> {
      const c = calls.get(lower(hash));
      return c ? { from: c.from, to: c.to, input: c.input, blockNumber: c.blockNumber } : rpc.transaction(hash);
    },
    async receipt(hash) {
      return (await rows.receipt(hash)) ?? rpc.receipt(hash);
    },
    async replay(call) {
      const key = replayKey(call);
      return replays.has(key) ? replays.get(key)! : rpc.replay(call);
    },
    async navSamples(fromBlock, toBlock) {
      return rows.navSamples({ fromBlock, toBlock });
    },
    async feedInputs(fromBlock, toBlock) {
      return new Map((await rows.feedCalls({ fromBlock, toBlock })).map((c) => [lower(c.hash), c.input]));
    },
  };
}
