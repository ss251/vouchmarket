import { createPublicClient, fallback, http, type Abi, type AbiEvent, type Address, type Hex, type PublicClient } from "viem";
import { sepolia } from "viem/chains";
import { readRecords } from "@agentic-markets/ens/read";
import type { NameRecords, RecordQuery } from "@agentic-markets/ens/read";

/** A decoded event log. */
export interface ChainLog {
  address: Address;
  blockNumber: bigint;
  logIndex: number;
  transactionHash: Hex;
  eventName: string;
  args: Record<string, unknown>;
  /** The sender of the log's transaction, when the source already holds it. */
  transactionFrom?: Address;
}

export interface ChainReceipt {
  status: "success" | "reverted";
  blockNumber: bigint;
  logs: ReadonlyArray<{ address: Address; topics: readonly Hex[]; data: Hex; logIndex: number }>;
}

export interface ChainTransaction {
  from: Address;
  to: Address | null;
  input: Hex;
  blockNumber: bigint;
}

export interface ChainBlock {
  number: bigint;
  timestamp: number;
  transactions: ChainTransaction[] & Array<{ hash: Hex }>;
}

export interface ContractCall {
  address: Address;
  abi: Abi;
  functionName: string;
  args?: readonly unknown[];
  /** Read at this block instead of the newest. */
  blockNumber?: bigint;
}

/** The slice of the chain the indexer and the preparer need; tests supply their own. */
export interface Chain {
  blockNumber(): Promise<bigint>;
  /** Unix seconds of a mined block. */
  time(number: bigint): Promise<number>;
  /** The block with its transactions in full. */
  block(number: bigint): Promise<ChainBlock>;
  /** Decoded logs of the given events from any of the addresses; `toBlock - fromBlock` must stay under 1,000. */
  logs(query: { addresses: Address[]; events: readonly AbiEvent[]; fromBlock: bigint; toBlock: bigint }): Promise<ChainLog[]>;
  read(call: ContractCall): Promise<unknown>;
  receipt(hash: Hex): Promise<ChainReceipt>;
  transaction(hash: Hex): Promise<ChainTransaction>;
  /** Replays a call as of the block before `blockNumber` and returns the revert data, or null when it does not revert. */
  replay(call: { from: Address; to: Address; data: Hex; blockNumber: bigint }): Promise<Hex | null>;
  records(name: string, query: RecordQuery): Promise<NameRecords>;
  /** Hashes of the transactions sent to any of the addresses in the block range, oldest first. Without it the indexer reads every block in full. */
  transactionsTo?(addresses: Address[], fromBlock: bigint, toBlock: bigint): Promise<Hex[]>;
  /** Every live listing's NAV samples in the block range, oldest first: the history since listing, from a source that keeps it. Without it the indexer samples its own head each pass, in memory. */
  navSamples?(fromBlock: bigint, toBlock: bigint): Promise<NavSample[]>;
  /** The input of every transaction that logged a price feed event in the block range, by lower-cased hash, from a source that keeps them. Without it the indexer reads each such transaction. */
  feedInputs?(fromBlock: bigint, toBlock: bigint): Promise<Map<string, Hex>>;
}

/** A listing's NAV per share, its share pool's sqrt price and tSPY's feed price, read at one block; null where the read reverted. */
export interface NavSample {
  share: Address;
  blockNumber: bigint;
  blockTimestamp: number;
  navPerShare: bigint | null;
  sqrtPriceX96: bigint | null;
  spyPrice: bigint | null;
}

/** Widest block range one `logs` request may span. */
export const MAX_LOG_RANGE = 1000n;

export function viemChain(client: PublicClient): Chain {
  return {
    blockNumber: () => client.getBlockNumber(),
    async time(number) {
      return Number((await client.getBlock({ blockNumber: number })).timestamp);
    },
    async block(number) {
      const b = await client.getBlock({ blockNumber: number, includeTransactions: true });
      return {
        number: b.number,
        timestamp: Number(b.timestamp),
        transactions: b.transactions.map((t) => ({ hash: t.hash, from: t.from, to: t.to, input: t.input, blockNumber: b.number })) as ChainBlock["transactions"],
      };
    },
    async logs({ addresses, events, fromBlock, toBlock }) {
      const logs = await client.getLogs({ address: addresses, events, fromBlock, toBlock, strict: true } as never);
      return (logs as unknown as Array<{ address: Address; blockNumber: bigint; logIndex: number; transactionHash: Hex; eventName: string; args: Record<string, unknown> }>).map((l) => ({
        address: l.address,
        blockNumber: l.blockNumber,
        logIndex: l.logIndex,
        transactionHash: l.transactionHash,
        eventName: l.eventName,
        args: l.args,
      }));
    },
    read: (call) => client.readContract(call as never),
    async receipt(hash) {
      const r = await client.getTransactionReceipt({ hash });
      return { status: r.status, blockNumber: r.blockNumber, logs: r.logs.map((l) => ({ address: l.address, topics: l.topics, data: l.data, logIndex: l.logIndex })) };
    },
    async transaction(hash) {
      const t = await client.getTransaction({ hash });
      return { from: t.from, to: t.to, input: t.input, blockNumber: t.blockNumber ?? 0n };
    },
    async replay({ from, to, data, blockNumber }) {
      try {
        await client.call({ account: from, to, data, blockNumber: blockNumber - 1n });
        return null;
      } catch (e) {
        const hit = (e as { walk?: (fn: (x: unknown) => boolean) => unknown }).walk?.((x) => typeof (x as { data?: unknown }).data === "string");
        const raw = (hit as { data?: Hex } | undefined)?.data;
        return raw ?? "0x";
      }
    },
    records: (name, query) => readRecords(client, name, query),
  };
}

/** A public client for the RPC URLs, tried in order; viem retries a failed request three times before it throws. */
export function connect(rpcUrls: string[]): Chain {
  const transports = rpcUrls.map((url) => http(url, { retryCount: 3, retryDelay: 500, timeout: 30_000 }));
  return viemChain(createPublicClient({ chain: sepolia, transport: transports.length === 1 ? transports[0]! : fallback(transports) }) as PublicClient);
}
