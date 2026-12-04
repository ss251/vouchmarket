// Shapes from docs/api.md (VouchMarket API v1). Money and quantities are decimal strings.
export type Address = `0x${string}`;
export type Dec = string;

export interface TxRef { hash: string; block: number; url: string }
export interface AsOf { block: number; time: string; stale: boolean }
export interface Envelope<T> { data: T; asOf: AsOf; nextCursor?: string | null }
export interface ApiErrorBody { error: { code: string; message: string; details?: Record<string, unknown> } }

export type AgentStatus = "scheduled" | "auction" | "listed" | "delisting" | "redeemable" | "closed" | "failed";

export interface LastTrade { side: "buy" | "sell"; symbol: string; notionalUsd: Dec; reason: string; time: string }

export interface AgentSummary {
  name: string;
  label: string;
  version: number;
  status: AgentStatus;
  strategy: { id: string; summary: string; rules?: string[] };
  listedAt: string | null;
  ipoPriceUsd: Dec | null;
  sharePriceUsd: Dec | null;
  navPerShareUsd: Dec | null;
  premiumPct: number | null;
  navUsd: Dec | null;
  returnPct: number | null;
  spyReturnPct: number | null;
  alphaPct: number | null;
  lastTrade: LastTrade | null;
  delisting: Delisting | null;
}

export interface CharterAsset { symbol: string; token: Address; maxWeightPct: number }
export interface Charter {
  hash: string;
  plain: string[];
  assets: CharterAsset[];
  autoLimitUsd: Dec;
  dailyLimitUsd: Dec;
  spentTodayUsd: Dec;
  bandOpenBps: number;
  bandClosedBps: number;
  navFloorPerShareUsd: Dec;
  expiresAt: string;
  settlement: Address | null;
}

export interface Holding {
  symbol: string;
  name: string;
  token: Address;
  quantity: Dec;
  priceUsd: Dec;
  valueUsd: Dec;
  weightPct: number;
  maxWeightPct: number;
  costUsd: Dec;
  pnlUsd: Dec;
}

export interface EnsCheck { id: string; label: string; ok: boolean | null; detail: string }
export interface Ens {
  name: string;
  resolver: Address | null;
  appUrl: string;
  records: { addr: Address | null; text: Record<string, string>; data: Record<string, string> };
  checks: EnsCheck[];
}

export interface Agent extends AgentSummary {
  lineage: { previous: string | null; next: string | null };
  operator: Address;
  treasury: { address: Address; kind: string; url: string; sponsor: Address; guardian: Address };
  share: { token: Address; symbol: string; decimals: number; totalSupply: Dec; outstanding: Dec } | null;
  pool: { poolId: string; hook: Address; currency: Address; feeBps: number; halted: boolean; liquidityUsd: Dec } | null;
  nav: { navUsd: Dec; navPerShareUsd: Dec; cashUsd: Dec; holdingsUsd: Dec; sharesOutstanding: Dec; time: string } | null;
  holdings: Holding[];
  charter: Charter;
  ens: Ens;
  erc8004: { registry: Address; agentId: string } | null;
  mcpEndpoint: string | null;
}

export type TradeStatus = "filled" | "held" | "approved" | "denied" | "expired" | "refused";
export type RefusalCode = "over_limit" | "daily_limit" | "asset_not_allowed" | "weight_cap" | "price_out_of_band" | "price_stale" | "charter_expired" | "agent_halted" | "not_allowed_target";

export interface Trade {
  id: string;
  agent: string;
  side: "buy" | "sell";
  symbol: string;
  token: Address;
  quantity: Dec;
  notionalUsd: Dec;
  fillPriceUsd: Dec | null;
  reporterPriceUsd: Dec | null;
  path: "auto" | "held" | "liquidation";
  status: TradeStatus;
  reason: string;
  rule: { id: string; inputs: Record<string, number | string> } | null;
  realMarket: { venue: string; pool: Address; priceUsd: Dec; sameOrderUsd: Dec; diffBps: number } | null;
  refusal: { code: RefusalCode | string; message: string; revert: string } | null;
  approval: { id: string; status: ApprovalStatus } | null;
  tx: TxRef | null;
  time: string;
}

export interface Price {
  symbol: string;
  name: string;
  token: Address;
  priceUsd: Dec;
  sources: {
    robinhood: { priceUsd: Dec; kind: string; pool: Address; time: string } | null;
    hyperliquid: { priceUsd: Dec; time: string } | null;
  };
  divergenceBps: number;
  stale: boolean;
  marketOpen: boolean;
  bandBps: number;
  onChain: { priceUsd: Dec; updatedAt: string; tx: TxRef | null } | null;
  pool: { poolId: string; spotUsd: Dec } | null;
}

export interface Delisting {
  reason: "nav_floor" | "charter_expired" | "guardian_halt";
  message: string;
  triggeredAt: string;
  triggeredBy: Address;
  trigger: TxRef | null;
  liquidation: { status: "pending_approval" | "settled"; approvalId: string; proceedsUsd: Dec | null; settledAt: string | null };
  redemption: {
    contract: Address;
    payoutPerShareUsd: Dec;
    redeemedShares: Dec;
    remainingShares: Dec;
    paidUsd: Dec;
    holdersPaid: number;
    closesAt: string;
  } | null;
  nameRemovedAt: string | null;
  replacement: string | null;
}

export type ApprovalStatus = "pending" | "approved" | "denied" | "expired";
export interface Approval {
  id: string;
  kind: "trade" | "liquidation";
  agent: string;
  treasury: Address;
  approvers: Address[];
  role: "sponsor" | "guardian";
  status: ApprovalStatus;
  trade: Trade;
  summary: string;
  requestedAt: string;
  expiresAt: string;
  decidedAt: string | null;
  decidedBy: Address | null;
  request: TxRef | null;
  decision: TxRef | null;
}

export type IpoStatus = "scheduled" | "auction" | "ended" | "listed" | "failed";
export interface Ipo {
  agent: string;
  status: IpoStatus;
  auction: Address | null;
  launcher: Address;
  strategy: Address;
  token: Address | null;
  currency: Address;
  startsAt: string;
  endsAt: string;
  sharesForSale: Dec;
  poolShares: Dec;
  floorPriceUsd: Dec;
  tickSizeUsd: Dec;
  clearingPriceUsd: Dec;
  soldShares: Dec;
  soldPct: number;
  raisedUsd: Dec;
  minRaiseUsd: Dec;
  bidders: number;
  raiseTo: Address;
  result: { finalPriceUsd: Dec; raisedUsd: Dec; toTreasuryUsd: Dec; toPoolUsd: Dec; poolId: string; migration: TxRef } | null;
}

export type BidStatus = "active" | "outbid" | "filled" | "claimable" | "claimed";
export interface Bid {
  id: string;
  agent: string;
  bidder: Address;
  budgetUsd: Dec;
  maxPriceUsd: Dec;
  status: BidStatus;
  filledShares: Dec;
  spentUsd: Dec;
  refundUsd: Dec | null;
  placed: TxRef | null;
  time: string;
}

export interface Position {
  agent: string;
  status: AgentStatus;
  shares: Dec;
  sharePriceUsd: Dec | null;
  valueUsd: Dec;
  navValueUsd: Dec;
  costUsd: Dec;
  pnlUsd: Dec;
  pnlPct: number;
  redeemable: { payoutUsd: Dec; open: boolean } | null;
}

export interface PreparedTx { step: string; description: string; to: Address; data: `0x${string}`; value: Dec }
export interface PreparedTransactions { chainId: number; transactions: PreparedTx[]; quote?: Record<string, unknown> }

export interface Market {
  name: string;
  chainId: number;
  marketOpen: boolean;
  counts: Record<"scheduled" | "auction" | "listed" | "delisting" | "redeemable" | "closed", number>;
  totals: { navUsd: Dec; raisedUsd: Dec; paidOutUsd: Dec };
  contracts: Record<string, Address | null>;
  explorer: string;
}

export interface HistoryPoint { time: string; navPerShareUsd: Dec; sharePriceUsd: Dec | null; spyIndex: Dec }
export interface History { range: "1h" | "1d" | "7d" | "all"; points: HistoryPoint[] }

export interface Portfolio {
  address: Address;
  usdcBalance: Dec;
  valueUsd: Dec;
  pnlUsd: Dec;
  positions: Position[];
  bids: Bid[];
  approvals: Approval[];
}

export interface Signal {
  id: string;
  source: string;
  title: string;
  url: string;
  probability: number;
  change24h: number;
  usedBy: string[];
  time: string;
}

export type EventType = "price" | "nav" | "trade" | "approval" | "ipo" | "bid" | "agent" | "delisting" | "fleet" | "ens" | "reset";
export interface MarketEvent<T = unknown> { seq: number; type: EventType; time: string; agent: string | null; data: T }
