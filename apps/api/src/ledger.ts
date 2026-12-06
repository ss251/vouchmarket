import type { FeedReading } from "@agentic-markets/abis";
import type { Address, Hex } from "viem";
import type { AgentStatus, Approval, IpoStatus, Trade, TreasuryRefusal } from "@agentic-markets/api-types";

export interface BidRecord {
  id: string;
  owner: Address;
  /** Q96 maximum price. */
  price: bigint;
  /** Currency units. */
  amount: bigint;
  block: bigint;
  hash: Hex;
  time: number;
  filled: bigint | null;
  refund: bigint | null;
  claimed: boolean;
}

export interface Listing {
  node: Hex;
  share: Address;
  sponsor: Address;
  auction: Address;
  poolId: Hex;
  supply: bigint;
  block: bigint;
  hash: Hex;
  /** AgentListed's block time. */
  time: number;
}

export interface LiquidationRecord {
  asset: Address;
  amountIn: bigint;
  amountOut: bigint;
  block: bigint;
  /** The guardian's sale transaction. */
  hash: Hex;
  time: number;
}

/** Everything the logs say about one agent. Built by replaying the chain in order, so a restart rebuilds it. */
export interface AgentLedger {
  name: string;
  label: string;
  node: Hex | null;
  /** The treasury: from the listing, or from the governed lane's record before one. */
  treasury: Address | null;
  /** The auction's blocks, once the auction has been read: where a status change from "ended" or "failed" happened. */
  auctionBlocks: { start: bigint; end: bigint } | null;
  /** The treasury's owner as the governed lane recorded it. */
  owner: Address | null;
  resolver: Address | null;
  listing: Listing | null;
  migration: { block: bigint; hash: Hex; time: number } | null;
  bids: Map<string, BidRecord>;
  trades: Map<string, Trade>;
  /** Held trade id on the settlement to the trade and approval it created. */
  held: Map<string, { tradeId: string; approvalId: string }>;
  approvals: Map<string, Approval>;
  liquidations: LiquidationRecord[];
  delist: { block: bigint; hash: Hex; time: number; reason: number; navPerShare: bigint; by: Address } | null;
  redemption: { block: bigint; hash: Hex; time: number; pot: bigint; outstanding: bigint; payoutPerShare: bigint } | null;
  redeems: Array<{ holder: Address; shares: bigint; payout: bigint; block: bigint; time: number }>;
  nameRemoved: { block: bigint; hash: Hex; time: number } | null;
  refusals: Map<string, TreasuryRefusal>;
  status: AgentStatus | null;
  ipoStatus: IpoStatus | null;
  navKey: string;
  navEventAt: number;
}

export const newLedger = (name: string, label: string): AgentLedger => ({
  name,
  label,
  node: null,
  treasury: null,
  owner: null,
  resolver: null,
  listing: null,
  migration: null,
  bids: new Map(),
  trades: new Map(),
  held: new Map(),
  approvals: new Map(),
  liquidations: [],
  delist: null,
  redemption: null,
  redeems: [],
  auctionBlocks: null,
  nameRemoved: null,
  refusals: new Map(),
  status: null,
  ipoStatus: null,
  navKey: "",
  navEventAt: 0,
});

export interface PricePost {
  block: bigint;
  hash: Hex;
  observedAt: number;
  price: bigint;
  marketOpen: boolean;
  stale: boolean;
  /** What the reporter read for the token in the round behind the post, from the transaction's input; null when it carries none. */
  reading: FeedReading | null;
}
