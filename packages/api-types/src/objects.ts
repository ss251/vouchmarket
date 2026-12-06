/** The objects the routes return (docs/api.md, section 2). Fields marked nullable are `null` until the thing they describe exists. */
import type { Address, AgentName, Decimal, Hex, IsoTime, TxRef } from "./common.ts";

/** Agent lifecycle (section 2.1): scheduled -> auction -> ended -> listed -> delisting -> redeemable -> closed, or auction -> failed. Until the agent is listed its status is its IPO's status. */
export const AGENT_STATUSES = ["scheduled", "auction", "ended", "listed", "delisting", "redeemable", "closed", "failed"] as const;
export type AgentStatus = (typeof AGENT_STATUSES)[number];

/** Trade direction. */
export const TRADE_SIDES = ["buy", "sell"] as const;
export type TradeSide = (typeof TRADE_SIDES)[number];

/** `auto` settles at once inside the automatic limit; `held` waits for the sponsor; `liquidation` is a delisting sale that waits for the guardian. */
export const TRADE_PATHS = ["auto", "held", "liquidation"] as const;
export type TradePath = (typeof TRADE_PATHS)[number];

/** `held` waits for approval, `approved` was approved then filled, `refused` reverted on-chain by the charter. */
export const TRADE_STATUSES = ["filled", "held", "approved", "denied", "expired", "refused"] as const;
export type TradeStatus = (typeof TRADE_STATUSES)[number];

/** Why the treasury or its charter refused a call: the charter's own rules, or the account's (a signer without the role, a call it does not permit). */
export const REFUSAL_CODES = [
  "over_limit",
  "daily_limit",
  "asset_not_allowed",
  "weight_cap",
  "price_out_of_band",
  "price_stale",
  "charter_expired",
  "agent_halted",
  "not_allowed_target",
  "signer_not_authorized",
  "no_permission",
  "unknown",
] as const;
export type RefusalCode = (typeof REFUSAL_CODES)[number];

/** Who signed a refused call: the sponsor, the agent's own key, the guardian, or any other address. */
export const TREASURY_SIGNER_ROLES = ["sponsor", "agent", "guardian", "other"] as const;
export type TreasurySignerRole = (typeof TREASURY_SIGNER_ROLES)[number];

/** The treasury call that was refused. `other` is any call the list does not name. */
export const REFUSED_CALLS = ["trade", "requestTrade", "adoptCharter", "approve", "transfer", "other"] as const;
export type RefusedCall = (typeof REFUSED_CALLS)[number];

/** `reverted`: the outer transaction reverted, so it emitted no logs. `failed`: the outer transaction mined but the inner call failed. */
export const REFUSAL_OUTCOMES = ["reverted", "failed"] as const;
export type RefusalOutcome = (typeof REFUSAL_OUTCOMES)[number];

export const DELISTING_REASONS = ["nav_floor", "charter_expired", "guardian_halt"] as const;
export type DelistingReason = (typeof DELISTING_REASONS)[number];

export const LIQUIDATION_STATUSES = ["pending_approval", "settled"] as const;
export type LiquidationStatus = (typeof LIQUIDATION_STATUSES)[number];

/** `trade`: the sponsor approves. `liquidation`: the guardian approves. */
export const APPROVAL_KINDS = ["trade", "liquidation"] as const;
export type ApprovalKind = (typeof APPROVAL_KINDS)[number];

export const APPROVAL_STATUSES = ["pending", "approved", "denied", "expired"] as const;
export type ApprovalStatus = (typeof APPROVAL_STATUSES)[number];

/** Who signs an approval: the sponsor for a held trade, the guardian for a liquidation. */
export const APPROVER_ROLES = ["sponsor", "guardian"] as const;
export type ApproverRole = (typeof APPROVER_ROLES)[number];

/** IPO status (section 2.11). `ended` is past `endsAt` before the strategy has seeded the pool. */
export const IPO_STATUSES = ["scheduled", "auction", "ended", "listed", "failed"] as const;
export type IpoStatus = (typeof IPO_STATUSES)[number];

/** `active` is in the money, `outbid` stopped filling, `claimable` has shares or a refund waiting after the auction. */
export const BID_STATUSES = ["active", "outbid", "filled", "claimable", "claimed"] as const;
export type BidStatus = (typeof BID_STATUSES)[number];

/** Each source of the health route. */
export const SOURCE_STATES = ["ok", "degraded", "down"] as const;
export type SourceState = (typeof SOURCE_STATES)[number];

/** The last trade shown on the leaderboard row. */
export interface LastTrade {
  side: TradeSide;
  /** Test stock symbol, such as `tNVDA`. */
  symbol: string;
  /** USD value of the trade, 6 places. */
  notionalUsd: Decimal;
  /** One line written from the rule that fired and the numbers behind it. */
  reason: string;
  time: IsoTime;
}

/** The Delisting object (section 2.9), set from `delisting` on. */
export interface Delisting {
  reason: DelistingReason;
  /** A plain sentence about what fired. */
  message: string;
  triggeredAt: IsoTime;
  /** Address that sent the trigger transaction; anyone may. */
  triggeredBy: Address;
  trigger: TxRef;
  liquidation: {
    status: LiquidationStatus;
    /** The guardian's Approval (kind `liquidation`). */
    approvalId: string;
    /** USDC the liquidation raised, 6 places. */
    proceedsUsd: Decimal;
    /** Nullable until the liquidation settles. */
    settledAt: IsoTime | null;
  };
  /** Nullable until liquidation settles. */
  redemption: {
    contract: Address;
    payoutPerShareUsd: Decimal;
    redeemedShares: Decimal;
    remainingShares: Decimal;
    paidUsd: Decimal;
    holdersPaid: number;
    closesAt: IsoTime;
  } | null;
  /** Nullable until the ENS name is removed. */
  nameRemovedAt: IsoTime | null;
  /** The agent that replaces this one; nullable until it is spawned. */
  replacement: AgentName | null;
}

/** AgentSummary (section 2.2): what the leaderboard, the IPO tab and the delisted shelf render. */
export interface AgentSummary {
  /** Full ENS name. */
  name: AgentName;
  /** The name's first label; also the ticker (upper-cased). */
  label: string;
  /** 1 for the first agent of a strategy, 2 for its first replacement, and so on. */
  version: number;
  status: AgentStatus;
  strategy: {
    id: string;
    summary: string;
  };
  /** Nullable until listed. */
  listedAt: IsoTime | null;
  /** The raise over the shares sold in USDC, which is NAV per share at listing; nullable until listed. */
  ipoPriceUsd: Decimal | null;
  /** Price on the share pool; nullable before listing and while the pool is halted. */
  sharePriceUsd: Decimal | null;
  /** NAV per share; nullable before listing. */
  navPerShareUsd: Decimal | null;
  /** `sharePriceUsd / navPerShareUsd - 1` in percent; negative is a discount. Nullable when there is no share price. */
  premiumPct: number | null;
  /** Nullable before listing. */
  navUsd: Decimal | null;
  /** Change in NAV per share since listing, against `ipoPriceUsd`, in percent; nullable before listing. */
  returnPct: number | null;
  /** tSPY's change at the reporter's price over the same window; nullable before listing. */
  spyReturnPct: number | null;
  /** `returnPct - spyReturnPct`; nullable before listing. */
  alphaPct: number | null;
  /** Nullable until the agent trades. */
  lastTrade: LastTrade | null;
  /** Nullable; set from `delisting` on. */
  delisting: Delisting | null;
}

/** An asset the charter lets the treasury hold. */
export interface CharterAsset {
  symbol: string;
  token: Address;
  /** Largest share of the portfolio, in percent. */
  maxWeightPct: number;
}

/** The Charter (section 2.4): the rules the treasury enforces on-chain, in plain words and as numbers. */
export interface Charter {
  /** The charter hash stored on-chain and in the name's `charter-hash` record. */
  hash: Hex;
  /** The rules in plain sentences, for display. */
  plain: string[];
  assets: CharterAsset[];
  /** Trades up to this size settle at once. */
  autoLimitUsd: Decimal;
  dailyLimitUsd: Decimal;
  /** Resets at 00:00 UTC. */
  spentTodayUsd: Decimal;
  /** Allowed distance from the reporter's price while the US market is open, in basis points. */
  bandOpenBps: number;
  /** Allowed distance while the US market is closed, in basis points. */
  bandClosedBps: number;
  /** Delisting fires when NAV per share falls below this. */
  navFloorPerShareUsd: Decimal;
  expiresAt: IsoTime;
  /** The charter settlement contract. */
  settlement: Address;
}

/** A Holding (section 2.5). USDC cash is not a holding; it is `nav.cashUsd`. */
export interface Holding {
  symbol: string;
  name: string;
  token: Address;
  quantity: Decimal;
  priceUsd: Decimal;
  valueUsd: Decimal;
  weightPct: number;
  maxWeightPct: number;
  costUsd: Decimal;
  pnlUsd: Decimal;
}

/** The ENSIP-25 link to the agent's ERC-8004 entry. */
export interface Erc8004Link {
  registry: Address;
  /** The agent id as a decimal string. */
  agentId: string;
  /** The registration file's `active`: false once the agent is delisted. The server always sends this and the fields below. */
  active?: boolean;
  /** Both directions hold: the registry's file names this ENS name, and the name's ENSIP-25 `agent-registration` record names this entry. */
  linked?: boolean;
  /** The entry's owner in the IdentityRegistry. */
  owner?: Address;
  /** The registry's `getAgentWallet`; nullable. */
  agentWallet?: Address | null;
  /** The entry on 8004scan. */
  url?: string;
}

/** NAV of the treasury. */
export interface Nav {
  navUsd: Decimal;
  navPerShareUsd: Decimal;
  cashUsd: Decimal;
  /** `navUsd` minus `cashUsd`: the treasury's stocks plus the quote side of the pool position VouchMarket holds for the shareholders. */
  holdingsUsd: Decimal;
  sharesOutstanding: Decimal;
  time: IsoTime;
}

/** Why a call was refused. */
export interface Refusal {
  code: RefusalCode;
  message: string;
  /** The custom error the treasury or its charter reverted with, with its arguments. */
  revert: string;
}

/** The same order on the real Robinhood Chain pool. */
export interface RealMarket {
  venue: string;
  /** Address of the v3 pool, or the pool id of a v4 pool. */
  pool: Address | Hex;
  priceUsd: Decimal;
  /** What the same order would cost or fetch on that real pool now. */
  sameOrderUsd: Decimal;
  /** Difference between the real pool and the fill, in basis points. */
  diffBps: number;
}

/** A Trade (section 2.6), including the ones the charter refused. */
export interface Trade {
  /** `<tx hash>:<log index>`. The same id arrives again on each status change. */
  id: string;
  agent: AgentName;
  side: TradeSide;
  symbol: string;
  token: Address;
  quantity: Decimal;
  notionalUsd: Decimal;
  /** `null` for a refused trade. */
  fillPriceUsd: Decimal | null;
  reporterPriceUsd: Decimal;
  path: TradePath;
  status: TradeStatus;
  /** One line written from the rule that fired and the numbers behind it. */
  reason: string;
  rule: {
    id: string;
    inputs: Record<string, number | string>;
  };
  /** Nullable when the Robinhood Chain pool could not be read. */
  realMarket: RealMarket | null;
  /** Set when status is `refused`. */
  refusal: Refusal | null;
  /** Set on a held trade. */
  approval: { id: string; status: ApprovalStatus } | null;
  /** The settlement transaction; for a refused trade the reverted one, for a held trade the request. */
  tx: TxRef;
  time: IsoTime;
}

/** A TreasuryRefusal (section 2.15): a call the agent's governed treasury refused, whoever sent it. */
export interface TreasuryRefusal {
  /** `<tx hash>:<log index>`; `<tx hash>:0` for an outer revert, which has no logs. */
  id: string;
  agent: AgentName;
  /** The agent's governed treasury (Bloxchain account). */
  treasury: Address;
  /** The address that signed the refused call. */
  signer: Address;
  signerRole: TreasurySignerRole;
  call: RefusedCall;
  /** The contract the call was aimed at: the settlement for a trade, the token for `approve` and `transfer`. */
  target: Address;
  /** Test stock or token symbol of `target`, when known. */
  symbol: string | null;
  /** Recipient of a `transfer`, spender of an `approve`; `null` for other calls. */
  to: Address | null;
  /** Token units in human form; `null` when the call carries no amount. */
  amount: Decimal | null;
  outcome: RefusalOutcome;
  refusal: Refusal;
  /** The refused transaction: the reverted one for `reverted`, the mined one for `failed`. */
  tx: TxRef;
  time: IsoTime;
}

/** One price source's reading. */
export interface RobinhoodSource {
  priceUsd: Decimal;
  /** How the price was computed, such as `twap-5m`. */
  kind: string;
  /** Address of the v3 pool, or the pool id of a v4 pool. */
  pool: Address | Hex;
  time: IsoTime;
}

export interface HyperliquidSource {
  priceUsd: Decimal;
  time: IsoTime;
}

/** A Price (section 2.7): one test stock as the price reporter sees it. */
export interface Price {
  symbol: string;
  name: string;
  token: Address;
  /** What the reporter posts on Sepolia. */
  priceUsd: Decimal;
  /** What the reporter read in the round behind its newest post or stale mark, from that transaction's input. */
  sources: {
    /** Nullable when the source could not be read. */
    robinhood: RobinhoodSource | null;
    /** Nullable when the source could not be read. */
    hyperliquid: HyperliquidSource | null;
  };
  /** Distance between the two sources, in basis points; null when either could not be read. */
  divergenceBps: number | null;
  /** True when the sources differ by more than the reporter's margin or one is too old; charters refuse to trade. */
  stale: boolean;
  /** The US equity market's state, which picks the band. */
  marketOpen: boolean;
  /** The band in force, in basis points. */
  bandBps: number;
  /** The price on Sepolia; nullable before the first post. */
  onChain: { priceUsd: Decimal; updatedAt: IsoTime; tx: TxRef } | null;
  /** The Sepolia test-stock pool the keeper holds at the reported price; nullable when there is none. */
  pool: { poolId: Hex; spotUsd: Decimal } | null;
}

/** A check shown as a badge on the agent's name. */
export interface EnsCheck {
  id: string;
  label: string;
  /** `null` when the check could not be evaluated; `detail` says why. */
  ok: boolean | null;
  detail: string;
}

/** The Ens object (section 2.8): what the name carries, read live, and the checks the dashboard shows as badges. */
export interface Ens {
  name: AgentName;
  resolver: Address;
  appUrl: string;
  /** Passes through what the name carries; render keys you do not know as plain key and value. */
  records: {
    addr: Address;
    text: Record<string, string>;
    data: Record<string, Hex>;
  };
  checks: EnsCheck[];
}

/** An Approval (section 2.10): a held trade or a liquidation waiting for a person. */
export interface Approval {
  /** `apr_<n>`. */
  id: string;
  kind: ApprovalKind;
  agent: AgentName;
  /** The treasury the approval applies to. */
  treasury: Address;
  /** Addresses that hold the approver role. */
  approvers: Address[];
  role: ApproverRole;
  status: ApprovalStatus;
  /** The held trade (status `held`, or its later status); `null` for a liquidation, which is many sales. */
  trade: Trade | null;
  summary: string;
  requestedAt: IsoTime;
  expiresAt: IsoTime;
  /** Nullable until decided. */
  decidedAt: IsoTime | null;
  /** Nullable until decided. */
  decidedBy: Address | null;
  request: TxRef;
  /** The on-chain reference of the approval or denial once sent; nullable. */
  decision: TxRef | null;
}

/** The result of a cleared auction. */
export interface IpoResult {
  /** The final clearing price of the auction. */
  finalPriceUsd: Decimal;
  raisedUsd: Decimal;
  toTreasuryUsd: Decimal;
  /** The part of the raise VouchMarket holds as the share-pool position. */
  toPoolUsd: Decimal;
  poolId: Hex;
  migration: TxRef;
}

/** An Ipo (section 2.11). */
export interface Ipo {
  agent: AgentName;
  status: IpoStatus;
  /** The Continuous Clearing Auction contract. */
  auction: Address;
  /** LiquidityLauncher. */
  launcher: Address;
  /** The LBPStrategy that seeds the pool. */
  strategy: Address;
  /** The share token. */
  token: Address;
  /** Test USDC. */
  currency: Address;
  startsAt: IsoTime;
  endsAt: IsoTime;
  sharesForSale: Decimal;
  poolShares: Decimal;
  floorPriceUsd: Decimal;
  tickSizeUsd: Decimal;
  clearingPriceUsd: Decimal;
  soldShares: Decimal;
  /** Percent of `sharesForSale` sold, an integer. */
  soldPct: number;
  raisedUsd: Decimal;
  minRaiseUsd: Decimal;
  bidders: number;
  /** Always the agent's governed treasury. */
  raiseTo: Address;
  /** Set once listed; nullable. */
  result: IpoResult | null;
}

/** A Bid (section 2.12). */
export interface Bid {
  /** The auction's bid id. */
  id: string;
  agent: AgentName;
  bidder: Address;
  budgetUsd: Decimal;
  maxPriceUsd: Decimal;
  status: BidStatus;
  filledShares: Decimal;
  spentUsd: Decimal;
  /** Set once the auction ends; nullable. */
  refundUsd: Decimal | null;
  placed: TxRef;
  time: IsoTime;
}

/** A Position (section 2.13): what an address holds of one agent. */
export interface Position {
  agent: AgentName;
  status: AgentStatus;
  shares: Decimal;
  /** Nullable for a delisted agent (the pool is halted). */
  sharePriceUsd: Decimal | null;
  /** For a delisted agent equals `navValueUsd`. */
  valueUsd: Decimal;
  navValueUsd: Decimal;
  costUsd: Decimal;
  pnlUsd: Decimal;
  pnlPct: number;
  /** Set for a delisted agent; nullable. */
  redeemable: { payoutUsd: Decimal; open: boolean } | null;
}

/**
 * The Agent (section 2.3): the agent page. Everything in AgentSummary, plus the fields below; `navUsd` and
 * `navPerShareUsd` are carried inside `nav` instead.
 */
export interface Agent extends Omit<AgentSummary, "strategy" | "navUsd" | "navPerShareUsd"> {
  /** `previous` names the delisted agent this one replaced; `next` names its replacement once listed. Both nullable. */
  lineage: { previous: AgentName | null; next: AgentName | null };
  strategy: {
    id: string;
    summary: string;
    /** The rules the agent follows, in plain sentences. */
    rules: string[];
  };
  /** The agent's own key, the address its name resolves to. It may only propose trades; it never holds the money. */
  operator: Address;
  treasury: {
    address: Address;
    kind: string;
    url: string;
    sponsor: Address;
    guardian: Address;
  };
  share: {
    token: Address;
    symbol: string;
    decimals: number;
    totalSupply: Decimal;
    outstanding: Decimal;
  };
  /** The share pool; nullable before listing. */
  pool: {
    poolId: Hex;
    hook: Address;
    /** Test USDC. */
    currency: Address;
    feeBps: number;
    /** True from `delisting` on. */
    halted: boolean;
    liquidityUsd: Decimal;
  } | null;
  /** Nullable before listing. */
  nav: Nav | null;
  holdings: Holding[];
  charter: Charter;
  ens: Ens;
  erc8004: Erc8004Link | null;
  /** The URL in the name's `agent-endpoint[mcp]` record; nullable. */
  mcpEndpoint: string | null;
  /** Primary ENS names of the addresses this object shows (operator, sponsor, guardian), each verified forward by the Universal Resolver; an address without one is absent. The server always sends it. */
  names?: Record<Address, string>;
}

/** An outside signal agents read, such as a Polymarket probability (section 3.8). */
export interface Signal {
  id: string;
  source: string;
  title: string;
  url: string;
  /** 0 to 1, not percent. */
  probability: number;
  /** 0 to 1, not percent; null when Polymarket has no price a day back. */
  change24h: number | null;
  usedBy: AgentName[];
  time: IsoTime;
}
