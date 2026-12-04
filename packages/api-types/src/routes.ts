/** Requests and responses of the routes (docs/api.md, section 3). Every response body is an Envelope except health. */
import type { Address, AgentName, Decimal, Hex, IsoTime } from "./common.ts";
import type {
  Agent,
  AgentStatus,
  AgentSummary,
  Approval,
  Bid,
  Charter,
  Delisting,
  Ens,
  Holding,
  Ipo,
  Position,
  Price,
  Signal,
  SourceState,
  Trade,
  TradeSide,
  TreasuryRefusal,
} from "./objects.ts";
import type { StreamEvent } from "./events.ts";

/** `range` of the history routes. */
export const HISTORY_RANGES = ["1h", "1d", "7d", "all"] as const;
export type HistoryRange = (typeof HISTORY_RANGES)[number];

/** `sort` of GET /v1/agents; the list is sorted descending. `alpha` sorts by `alphaPct`. */
export const AGENT_SORTS = ["return", "alpha", "nav", "premium", "listed"] as const;
export type AgentSort = (typeof AGENT_SORTS)[number];

/** Query parameters shared by every paged list. */
export interface PageQuery {
  /** Opaque; pass the previous page's `nextCursor`. */
  cursor?: string;
  /** 1 to 100, default 25. */
  limit?: number;
}

/** GET /v1/ready (not enveloped): 200 once the indexer has finished its first pass, 503 `unavailable` before it. */
export interface Ready {
  ready: true;
  block: number;
}

/** GET /v1/health (not enveloped). */
export interface Health {
  ok: boolean;
  block: number;
  /** Only what this server observes itself (docs/api.md, section 3.9). */
  sources: {
    /** The indexer's last pass over Sepolia: ok when it read every contract, degraded when some reads failed, down when the chain could not be read. */
    sepolia: SourceState;
    /** VouchPriceFeed as the chain shows it: ok while every stock has an unstale post at most 3 minutes old, degraded while some lacks one, down when no stock has a post from the last 15 minutes. */
    priceFeed: SourceState;
    /** This server's own reads of Polymarket's Fed odds: ok after a read in the last 3 minutes, degraded while the last good read is under 15 minutes old, down otherwise. */
    polymarket: SourceState;
  };
}

/** GET /v1/market. A contract not yet deployed is `null`. */
export interface Market {
  /** The parent name of the fleet. */
  name: string;
  chainId: number;
  marketOpen: boolean;
  /** Agents per status; every status is present. */
  counts: Record<AgentStatus, number>;
  totals: { navUsd: Decimal; raisedUsd: Decimal; paidOutUsd: Decimal };
  contracts: {
    liquidityLauncher: Address | null;
    lbpStrategy: Address | null;
    poolManager: Address | null;
    permit2: Address | null;
    usdc: Address | null;
    charterSettlement: Address | null;
    priceReporter: Address | null;
    identityRegistry: Address | null;
    universalResolver: Address | null;
  };
  /** Block explorer base URL. */
  explorer: string;
}

/** GET /v1/agents */
export interface AgentsQuery extends PageQuery {
  /** Comma list of agent statuses; default every status but `closed`. The leaderboard is `listed`. */
  status?: string;
  sort?: AgentSort;
}

/** GET /v1/agents/:name/holdings */
export interface HoldingsResponse {
  cashUsd: Decimal;
  holdings: Holding[];
}

/** GET /v1/agents/:name/trades */
export interface TradesQuery extends PageQuery {
  /** Comma list of trade statuses. */
  status?: string;
}

/** GET /v1/agents/:name/refusals */
export interface RefusalsQuery extends PageQuery {
  /** Comma list of RefusedCall values. */
  call?: string;
}

/** One point of an agent's chart. */
export interface HistoryPoint {
  time: IsoTime;
  navPerShareUsd: Decimal;
  /** Nullable while the pool is halted. */
  sharePriceUsd: Decimal | null;
  /** tSPY's price over the same window, scaled to the agent's IPO price, so the three lines share an axis. */
  spyIndex: Decimal;
}

/** GET /v1/agents/:name/history: points oldest first, at most 300, spaced evenly over the range. */
export interface AgentHistory {
  range: HistoryRange;
  points: HistoryPoint[];
}

/** GET /v1/ipos */
export interface IposQuery {
  /** Comma list of IPO statuses; default `scheduled,auction,ended`. */
  status?: string;
}

/** GET /v1/ipos/:name/bids */
export interface BidsQuery extends PageQuery {
  bidder?: Address;
}

/** One transaction the wallet sends. */
export interface PreparedTransaction {
  /** What the transaction is for: `approve`, `bid`, `claim`, `swap`, `redeem`. */
  step: string;
  /** A plain sentence for the wallet prompt. */
  description: string;
  to: Address;
  data: Hex;
  /** Wei as a decimal string. */
  value: string;
}

/** What every prepare route returns (section 2.14): the transactions the wallet sends, in order. */
export interface PreparedTransactions<Q = unknown> {
  chainId: number;
  /** A step the wallet does not need (for example an approval already in place) is left out. */
  transactions: PreparedTransaction[];
  /** Depends on the route. */
  quote: Q;
}

/** POST /v1/ipos/:name/bids/prepare */
export interface PrepareBidRequest {
  bidder: Address;
  budgetUsd: Decimal;
  maxPriceUsd: Decimal;
}

/** The quote of a bid: the fill if the auction ended now. */
export interface BidQuote {
  clearingPriceUsd: Decimal;
  estimatedShares: Decimal;
  estimatedSpendUsd: Decimal;
  fillsAtCurrentPrice: boolean;
}

/** POST /v1/ipos/:name/claim/prepare */
export interface PrepareClaimRequest {
  bidder: Address;
}

/** The quote of a claim: what claiming every claimable bid of the bidder pays out. */
export interface ClaimQuote {
  bids: number;
  shares: Decimal;
  refundUsd: Decimal;
}

/** POST /v1/agents/:name/quote */
export interface QuoteRequest {
  trader: Address;
  side: TradeSide;
  amount: Decimal;
  /** `usd`: spend or receive that much USDC. `shares`: that many shares. */
  amountIn: "usd" | "shares";
  /** Default 50. */
  slippageBps?: number;
}

/** EIP-712 typed data for `eth_signTypedData_v4`. */
export interface TypedData {
  domain: Record<string, unknown>;
  types: Record<string, Array<{ name: string; type: string }>>;
  primaryType: string;
  message: Record<string, unknown>;
}

/** The response of POST /v1/agents/:name/quote. */
export interface SwapQuote {
  /** Pass to POST /v1/swaps/prepare. */
  quoteId: string;
  agent: AgentName;
  side: TradeSide;
  /** USD spent (buy) or received (sell). */
  inUsd: Decimal;
  outShares: Decimal;
  priceUsd: Decimal;
  navPerShareUsd: Decimal;
  premiumPct: number;
  priceImpactPct: number;
  /** Least the wallet accepts after slippage. */
  minOut: Decimal;
  route: string;
  /** Prepare with this quote before it expires, or `quote_expired`. */
  expiresAt: IsoTime;
  /** When not null, sign it with `eth_signTypedData_v4` and send the signature to /v1/swaps/prepare. */
  permit: TypedData | null;
  /** When not null, send it first. */
  approval: { to: Address; data: Hex; value: string; description: string } | null;
}

/** POST /v1/swaps/prepare */
export interface PrepareSwapRequest {
  quoteId: string;
  /** Required when the quote carried a `permit`. */
  permitSignature?: Hex;
}

/** POST /v1/agents/:name/redeem/prepare */
export interface PrepareRedeemRequest {
  holder: Address;
  /** Omit for all. */
  shares?: Decimal;
}

/** The quote of a redemption. */
export interface RedeemQuote {
  shares: Decimal;
  payoutPerShareUsd: Decimal;
  payoutUsd: Decimal;
}

/** GET /v1/portfolio/:address. An address with nothing returns empty lists, not 404. */
export interface Portfolio {
  address: Address;
  usdcBalance: Decimal;
  valueUsd: Decimal;
  pnlUsd: Decimal;
  positions: Position[];
  /** Every bid this address placed, claimed ones included. */
  bids: Bid[];
  /** Approvals pending where this address is an approver. */
  approvals: Approval[];
}

/** GET /v1/approvals. Oldest pending first. */
export interface ApprovalsQuery {
  approver?: Address;
  agent?: string;
  /** Comma list of approval statuses; default `pending`. */
  status?: string;
}

export const APPROVAL_DECISIONS = ["approve", "deny"] as const;
export type ApprovalDecision = (typeof APPROVAL_DECISIONS)[number];

/** POST /v1/approvals/:id/prepare */
export interface PrepareApprovalRequest {
  decision: ApprovalDecision;
  signer: Address;
}

/** The response of POST /v1/approvals/:id/prepare: typed data the approver signs. */
export interface ApprovalPrepared {
  approvalId: string;
  decision: ApprovalDecision;
  signer: Address;
  /** Sign with `eth_signTypedData_v4`; a Bloxchain meta-transaction the treasury's broadcaster sends. */
  typedData: TypedData;
  summary: string;
  /** Post the signature to submit before this time. */
  expiresAt: IsoTime;
}

/** POST /v1/approvals/:id/submit; responds with the Approval, `decision` set once the relayer's transaction is mined. */
export interface SubmitApprovalRequest {
  decision: ApprovalDecision;
  signer: Address;
  signature: Hex;
}

/** GET /v1/prices/:symbol/history */
export interface PricePoint {
  time: IsoTime;
  priceUsd: Decimal;
  /** Nullable when that source had no reading. */
  robinhoodUsd: Decimal | null;
  /** Nullable when that source had no reading. */
  hyperliquidUsd: Decimal | null;
  stale: boolean;
}

export interface PriceHistory {
  points: PricePoint[];
}

/** GET /v1/fleet: the name tree, every agent ever listed, closed ones included. */
export interface FleetEntry {
  name: AgentName;
  status: AgentStatus;
  version: number;
  /** The delisted agent this one replaced; nullable. */
  previous: AgentName | null;
}

export interface Fleet {
  /** The parent name, such as `vouchmarket.eth`. */
  parent: string;
  agents: FleetEntry[];
}

/** GET /v1/events */
export interface EventsQuery {
  /** A sequence number; default the newest 50. */
  after?: number;
  /** Comma list of event types. */
  types?: string;
  agent?: string;
  /** Default 50, at most 200. */
  limit?: number;
}

/** GET /v1/events: oldest first. */
export interface EventsResponse {
  events: StreamEvent[];
  /** The newest sequence number the server holds. */
  last: number;
}

/**
 * The response body of every route, keyed by "METHOD path". The envelope is applied by the server;
 * `ListEnvelope` routes are marked in `LIST_ROUTES`.
 */
export interface RouteData {
  "GET /v1/market": Market;
  "GET /v1/agents": AgentSummary[];
  "GET /v1/agents/:name": Agent;
  "GET /v1/agents/:name/holdings": HoldingsResponse;
  "GET /v1/agents/:name/charter": Charter;
  "GET /v1/agents/:name/trades": Trade[];
  "GET /v1/agents/:name/refusals": TreasuryRefusal[];
  "GET /v1/agents/:name/history": AgentHistory;
  "GET /v1/agents/:name/ens": Ens;
  "GET /v1/agents/:name/delisting": Delisting;
  "GET /v1/ipos": Ipo[];
  "GET /v1/ipos/:name": Ipo;
  "GET /v1/ipos/:name/bids": Bid[];
  "POST /v1/ipos/:name/bids/prepare": PreparedTransactions<BidQuote>;
  "POST /v1/ipos/:name/claim/prepare": PreparedTransactions<ClaimQuote>;
  "POST /v1/agents/:name/quote": SwapQuote;
  "POST /v1/swaps/prepare": PreparedTransactions<SwapQuote>;
  "POST /v1/agents/:name/redeem/prepare": PreparedTransactions<RedeemQuote>;
  "GET /v1/portfolio/:address": Portfolio;
  "GET /v1/approvals": Approval[];
  "GET /v1/approvals/:id": Approval;
  "POST /v1/approvals/:id/prepare": ApprovalPrepared;
  "POST /v1/approvals/:id/submit": Approval;
  "GET /v1/prices": Price[];
  "GET /v1/prices/:symbol": Price;
  "GET /v1/prices/:symbol/history": PriceHistory;
  "GET /v1/signals": Signal[];
  "GET /v1/fleet": Fleet;
  "GET /v1/delistings": AgentSummary[];
  "GET /v1/events": EventsResponse;
}

/** The routes whose `data` is an array and whose envelope therefore carries `nextCursor`. */
export const LIST_ROUTES = [
  "GET /v1/agents",
  "GET /v1/agents/:name/trades",
  "GET /v1/agents/:name/refusals",
  "GET /v1/ipos",
  "GET /v1/ipos/:name/bids",
  "GET /v1/approvals",
  "GET /v1/prices",
  "GET /v1/signals",
  "GET /v1/delistings",
] as const;
