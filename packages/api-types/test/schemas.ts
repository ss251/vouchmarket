import {
  AGENT_STATUSES,
  APPROVAL_DECISIONS,
  APPROVAL_KINDS,
  APPROVAL_STATUSES,
  APPROVER_ROLES,
  BID_STATUSES,
  DELISTING_REASONS,
  ERROR_CODES,
  HISTORY_RANGES,
  IPO_STATUSES,
  LIQUIDATION_STATUSES,
  REFUSAL_CODES,
  REFUSAL_OUTCOMES,
  REFUSED_CALLS,
  SOURCE_STATES,
  TRADE_PATHS,
  TRADE_SIDES,
  TRADE_STATUSES,
  TREASURY_SIGNER_ROLES,
} from "../src/index.ts";
import type {
  Agent,
  AgentEventData,
  AgentHistory,
  AgentSummary,
  ApiError,
  Approval,
  ApprovalPrepared,
  AsOf,
  Bid,
  BidQuote,
  Charter,
  ClaimQuote,
  Delisting,
  Ens,
  EnsEventData,
  EventsResponse,
  Fleet,
  FleetEventData,
  Health,
  Holding,
  HoldingsResponse,
  Ipo,
  Market,
  NavEventData,
  Portfolio,
  PrepareApprovalRequest,
  PrepareBidRequest,
  PrepareClaimRequest,
  PrepareRedeemRequest,
  PrepareSwapRequest,
  PreparedTransactions,
  Price,
  PriceHistory,
  QuoteRequest,
  RedeemQuote,
  Signal,
  StreamEvent,
  SubmitApprovalRequest,
  SwapQuote,
  Trade,
  TreasuryRefusal,
  TxRef,
  TypedData,
} from "../src/index.ts";
import {
  address,
  agentName,
  approvalId,
  arr,
  bool,
  dec,
  exact,
  fraction,
  hash32,
  hex,
  int,
  isoTime,
  lit,
  nullable,
  num,
  obj,
  oneOf,
  opt,
  pctNum,
  qty,
  rec,
  str,
  tagged,
  unit,
  unknownObj,
  url,
  usd,
  type V,
} from "./validator.ts";

const txRef: V<TxRef> = obj<TxRef>({ hash: hash32, block: int, url });
const asOf: V<AsOf> = obj<AsOf>({ block: int, time: isoTime, stale: bool });
export const envelope = <T>(data: V<T>): V<{ data: T; asOf: AsOf }> => obj({ data, asOf });
export const listEnvelope = <T>(item: V<T>): V<{ data: T[]; asOf: AsOf; nextCursor: string | null }> => obj({ data: arr(item), asOf, nextCursor: nullable(str) });

const lastTrade = obj<NonNullable<AgentSummary["lastTrade"]>>({ side: lit(TRADE_SIDES), symbol: str, notionalUsd: usd, reason: str, time: isoTime });

export const delisting: V<Delisting> = obj<Delisting>({
  reason: lit(DELISTING_REASONS),
  message: str,
  triggeredAt: isoTime,
  triggeredBy: address,
  trigger: txRef,
  liquidation: obj<Delisting["liquidation"]>({ status: lit(LIQUIDATION_STATUSES), approvalId, proceedsUsd: usd, settledAt: nullable(isoTime) }),
  redemption: nullable(obj<NonNullable<Delisting["redemption"]>>({ contract: address, payoutPerShareUsd: usd, redeemedShares: qty, remainingShares: qty, paidUsd: usd, holdersPaid: int, closesAt: isoTime })),
  nameRemovedAt: nullable(isoTime),
  replacement: nullable(agentName),
});

export const agentSummary: V<AgentSummary> = obj<AgentSummary>({
  name: agentName,
  label: str,
  version: int,
  status: lit(AGENT_STATUSES),
  strategy: obj<AgentSummary["strategy"]>({ id: str, summary: str }),
  listedAt: nullable(isoTime),
  ipoPriceUsd: nullable(usd),
  sharePriceUsd: nullable(usd),
  navPerShareUsd: nullable(usd),
  premiumPct: nullable(pctNum),
  navUsd: nullable(usd),
  returnPct: nullable(pctNum),
  spyReturnPct: nullable(pctNum),
  alphaPct: nullable(pctNum),
  lastTrade: nullable(lastTrade),
  delisting: nullable(delisting),
});

export const charter: V<Charter> = obj<Charter>({
  hash: hash32,
  plain: arr(str),
  assets: arr(obj<Charter["assets"][number]>({ symbol: str, token: address, maxWeightPct: num })),
  autoLimitUsd: usd,
  dailyLimitUsd: usd,
  spentTodayUsd: usd,
  bandOpenBps: int,
  bandClosedBps: int,
  navFloorPerShareUsd: usd,
  expiresAt: isoTime,
  settlement: address,
});

export const holding: V<Holding> = obj<Holding>({ symbol: str, name: str, token: address, quantity: qty, priceUsd: usd, valueUsd: usd, weightPct: pctNum, maxWeightPct: num, costUsd: usd, pnlUsd: usd });

const poolRef = oneOf(address, hash32);

const refusal = obj<Trade["refusal"] & {}>({ code: lit(REFUSAL_CODES), message: str, revert: str });

export const trade: V<Trade> = obj<Trade>({
  id: str,
  agent: agentName,
  side: lit(TRADE_SIDES),
  symbol: str,
  token: address,
  quantity: qty,
  notionalUsd: usd,
  fillPriceUsd: nullable(usd),
  reporterPriceUsd: usd,
  path: lit(TRADE_PATHS),
  status: lit(TRADE_STATUSES),
  reason: str,
  rule: obj<Trade["rule"]>({ id: str, inputs: rec(oneOf(num, str)) }),
  realMarket: nullable(obj<NonNullable<Trade["realMarket"]>>({ venue: str, pool: poolRef, priceUsd: usd, sameOrderUsd: usd, diffBps: int })),
  refusal: nullable(refusal),
  approval: nullable(obj<NonNullable<Trade["approval"]>>({ id: approvalId, status: lit(APPROVAL_STATUSES) })),
  tx: txRef,
  time: isoTime,
});

export const treasuryRefusal: V<TreasuryRefusal> = obj<TreasuryRefusal>({
  id: str,
  agent: agentName,
  treasury: address,
  signer: address,
  signerRole: lit(TREASURY_SIGNER_ROLES),
  call: lit(REFUSED_CALLS),
  target: address,
  symbol: nullable(str),
  to: nullable(address),
  amount: nullable(qty),
  outcome: lit(REFUSAL_OUTCOMES),
  refusal,
  tx: txRef,
  time: isoTime,
});

export const price: V<Price> = obj<Price>({
  symbol: str,
  name: str,
  token: address,
  priceUsd: usd,
  sources: obj<Price["sources"]>({
    robinhood: nullable(obj<NonNullable<Price["sources"]["robinhood"]>>({ priceUsd: usd, kind: str, pool: poolRef, time: isoTime })),
    hyperliquid: nullable(obj<NonNullable<Price["sources"]["hyperliquid"]>>({ priceUsd: usd, time: isoTime })),
  }),
  divergenceBps: nullable(int),
  stale: bool,
  marketOpen: bool,
  bandBps: int,
  onChain: nullable(obj<NonNullable<Price["onChain"]>>({ priceUsd: usd, updatedAt: isoTime, tx: txRef })),
  pool: nullable(obj<NonNullable<Price["pool"]>>({ poolId: hash32, spotUsd: usd })),
});

export const ens: V<Ens> = obj<Ens>({
  name: agentName,
  resolver: address,
  appUrl: url,
  records: obj<Ens["records"]>({ addr: address, text: rec(str), data: rec(hex) }),
  checks: arr(obj<Ens["checks"][number]>({ id: str, label: str, ok: nullable(bool), detail: str })),
});

export const approval: V<Approval> = obj<Approval>({
  id: approvalId,
  kind: lit(APPROVAL_KINDS),
  agent: agentName,
  treasury: address,
  approvers: arr(address),
  role: lit(APPROVER_ROLES),
  status: lit(APPROVAL_STATUSES),
  trade: nullable(trade),
  summary: str,
  requestedAt: isoTime,
  expiresAt: isoTime,
  decidedAt: nullable(isoTime),
  decidedBy: nullable(address),
  request: txRef,
  decision: nullable(txRef),
});

export const ipo: V<Ipo> = obj<Ipo>({
  agent: agentName,
  status: lit(IPO_STATUSES),
  auction: address,
  launcher: address,
  strategy: address,
  token: address,
  currency: address,
  startsAt: isoTime,
  endsAt: isoTime,
  sharesForSale: qty,
  poolShares: qty,
  floorPriceUsd: usd,
  tickSizeUsd: usd,
  clearingPriceUsd: usd,
  soldShares: qty,
  soldPct: int,
  raisedUsd: usd,
  minRaiseUsd: usd,
  bidders: int,
  raiseTo: address,
  result: nullable(obj<NonNullable<Ipo["result"]>>({ finalPriceUsd: usd, raisedUsd: usd, toTreasuryUsd: usd, toPoolUsd: usd, poolId: hash32, migration: txRef })),
});

export const bid: V<Bid> = obj<Bid>({
  id: str,
  agent: agentName,
  bidder: address,
  budgetUsd: usd,
  maxPriceUsd: usd,
  status: lit(BID_STATUSES),
  filledShares: qty,
  spentUsd: usd,
  refundUsd: nullable(usd),
  placed: txRef,
  time: isoTime,
});

const position = obj<Portfolio["positions"][number]>({
  agent: agentName,
  status: lit(AGENT_STATUSES),
  shares: qty,
  sharePriceUsd: nullable(usd),
  valueUsd: usd,
  navValueUsd: usd,
  costUsd: usd,
  pnlUsd: usd,
  pnlPct: pctNum,
  redeemable: nullable(obj<NonNullable<Portfolio["positions"][number]["redeemable"]>>({ payoutUsd: usd, open: bool })),
});

const nav = obj<NonNullable<Agent["nav"]>>({ navUsd: usd, navPerShareUsd: usd, cashUsd: usd, holdingsUsd: usd, sharesOutstanding: qty, time: isoTime });

export const agent: V<Agent> = obj<Agent>({
  name: agentName,
  label: str,
  version: int,
  status: lit(AGENT_STATUSES),
  lineage: obj<Agent["lineage"]>({ previous: nullable(agentName), next: nullable(agentName) }),
  strategy: obj<Agent["strategy"]>({ id: str, summary: str, rules: arr(str) }),
  operator: address,
  treasury: obj<Agent["treasury"]>({ address, kind: str, url, sponsor: address, guardian: address }),
  share: obj<Agent["share"]>({ token: address, symbol: str, decimals: int, totalSupply: qty, outstanding: qty }),
  pool: nullable(obj<NonNullable<Agent["pool"]>>({ poolId: hash32, hook: address, currency: address, feeBps: int, halted: bool, liquidityUsd: usd })),
  ipoPriceUsd: nullable(usd),
  sharePriceUsd: nullable(usd),
  nav: nullable(nav),
  premiumPct: nullable(pctNum),
  returnPct: nullable(pctNum),
  spyReturnPct: nullable(pctNum),
  alphaPct: nullable(pctNum),
  holdings: arr(holding),
  charter,
  ens,
  erc8004: nullable(obj<NonNullable<Agent["erc8004"]>>({ registry: address, agentId: str, active: opt(bool), linked: opt(bool), owner: opt(address), agentWallet: opt(nullable(address)), url: opt(url) })),
  mcpEndpoint: nullable(url),
  names: opt(rec(str)),
  listedAt: nullable(isoTime),
  lastTrade: nullable(lastTrade),
  delisting: nullable(delisting),
});

export const typedData: V<TypedData> = obj<TypedData>({ domain: unknownObj, types: rec(arr(obj<TypedData["types"][string][number]>({ name: str, type: str }))), primaryType: str, message: unknownObj });

const preparedTx = obj<PreparedTransactions["transactions"][number]>({ step: str, description: str, to: address, data: hex, value: dec });
export const prepared = <Q>(quote: V<Q>): V<PreparedTransactions<Q>> => obj<PreparedTransactions<Q>>({ chainId: exact(11155111) as V<number>, transactions: arr(preparedTx), quote });

export const swapQuote: V<SwapQuote> = obj<SwapQuote>({
  quoteId: str,
  agent: agentName,
  side: lit(TRADE_SIDES),
  inUsd: usd,
  outShares: qty,
  priceUsd: usd,
  navPerShareUsd: usd,
  premiumPct: pctNum,
  priceImpactPct: pctNum,
  minOut: qty,
  route: str,
  expiresAt: isoTime,
  permit: nullable(typedData),
  approval: nullable(obj<NonNullable<SwapQuote["approval"]>>({ to: address, data: hex, value: dec, description: str })),
});

const bidQuote = obj<BidQuote>({ clearingPriceUsd: usd, estimatedShares: qty, estimatedSpendUsd: usd, fillsAtCurrentPrice: bool });
const claimQuote = obj<ClaimQuote>({ bids: int, shares: qty, refundUsd: usd });
const redeemQuote = obj<RedeemQuote>({ shares: qty, payoutPerShareUsd: usd, payoutUsd: usd });

export const portfolio: V<Portfolio> = obj<Portfolio>({ address, usdcBalance: usd, valueUsd: usd, pnlUsd: usd, positions: arr(position), bids: arr(bid), approvals: arr(approval) });

export const signal: V<Signal> = obj<Signal>({ id: str, source: str, title: str, url, probability: unit, change24h: nullable(fraction), usedBy: arr(agentName), time: isoTime });

const health: V<Health> = obj<Health>({
  ok: bool,
  block: int,
  sources: obj<Health["sources"]>({ sepolia: lit(SOURCE_STATES), priceFeed: lit(SOURCE_STATES), polymarket: lit(SOURCE_STATES) }),
});

const market: V<Market> = obj<Market>({
  name: str,
  chainId: exact(11155111) as V<number>,
  marketOpen: bool,
  counts: obj<Market["counts"]>({ scheduled: int, auction: int, ended: int, listed: int, delisting: int, redeemable: int, closed: int, failed: int }),
  totals: obj<Market["totals"]>({ navUsd: usd, raisedUsd: usd, paidOutUsd: usd }),
  contracts: obj<Market["contracts"]>({
    liquidityLauncher: nullable(address),
    lbpStrategy: nullable(address),
    poolManager: nullable(address),
    permit2: nullable(address),
    usdc: nullable(address),
    charterSettlement: nullable(address),
    priceReporter: nullable(address),
    identityRegistry: nullable(address),
    universalResolver: nullable(address),
  }),
  explorer: url,
});

const holdingsResponse: V<HoldingsResponse> = obj<HoldingsResponse>({ cashUsd: usd, holdings: arr(holding) });
const agentHistory: V<AgentHistory> = obj<AgentHistory>({ range: lit(HISTORY_RANGES), points: arr(obj<AgentHistory["points"][number]>({ time: isoTime, navPerShareUsd: usd, sharePriceUsd: nullable(usd), spyIndex: usd })) });
const priceHistory: V<PriceHistory> = obj<PriceHistory>({ points: arr(obj<PriceHistory["points"][number]>({ time: isoTime, priceUsd: usd, robinhoodUsd: nullable(usd), hyperliquidUsd: nullable(usd), stale: bool })) });
const fleet: V<Fleet> = obj<Fleet>({ parent: str, agents: arr(obj<Fleet["agents"][number]>({ name: agentName, status: lit(AGENT_STATUSES), version: int, previous: nullable(agentName) })) });
const approvalPrepared: V<ApprovalPrepared> = obj<ApprovalPrepared>({ approvalId, decision: lit(APPROVAL_DECISIONS), signer: address, typedData, summary: str, expiresAt: isoTime });

const navEvent: V<NavEventData> = obj<NavEventData>({ agent: agentName, nav, sharePriceUsd: nullable(usd), premiumPct: nullable(pctNum), returnPct: nullable(pctNum), alphaPct: nullable(pctNum) });
const agentEvent: V<AgentEventData> = obj<AgentEventData>({ agent: agentName, status: lit(AGENT_STATUSES), previous: nullable(lit(AGENT_STATUSES)) });
const fleetEvent: V<FleetEventData> = obj<FleetEventData>({ kind: lit(["spawned", "listed", "removed"] as const), name: agentName, previous: nullable(agentName) });
const ensEvent: V<EnsEventData> = obj<EnsEventData>({ agent: agentName, key: str, value: str, tx: txRef });
const eventBase = { seq: int, time: isoTime };

export const streamEvent: V<StreamEvent> = tagged<StreamEvent>({
  price: obj({ ...eventBase, type: exact("price"), agent: exact(null), data: price }),
  nav: obj({ ...eventBase, type: exact("nav"), agent: agentName, data: navEvent }),
  trade: obj({ ...eventBase, type: exact("trade"), agent: agentName, data: trade }),
  treasury_refused: obj({ ...eventBase, type: exact("treasury_refused"), agent: agentName, data: treasuryRefusal }),
  approval: obj({ ...eventBase, type: exact("approval"), agent: agentName, data: approval }),
  ipo: obj({ ...eventBase, type: exact("ipo"), agent: agentName, data: ipo }),
  bid: obj({ ...eventBase, type: exact("bid"), agent: agentName, data: bid }),
  agent: obj({ ...eventBase, type: exact("agent"), agent: agentName, data: agentEvent }),
  delisting: obj({ ...eventBase, type: exact("delisting"), agent: agentName, data: delisting }),
  fleet: obj({ ...eventBase, type: exact("fleet"), agent: agentName, data: fleetEvent }),
  ens: obj({ ...eventBase, type: exact("ens"), agent: agentName, data: ensEvent }),
  reset: obj({ ...eventBase, type: exact("reset"), agent: exact(null), data: obj<Record<string, never>>({}) }),
});

const eventsResponse: V<EventsResponse> = obj<EventsResponse>({ events: arr(streamEvent), last: int });

export const apiError: V<ApiError> = obj<ApiError>({ error: obj<ApiError["error"]>({ code: lit(ERROR_CODES), message: str, details: opt(unknownObj) }) });

const requests = {
  PrepareBidRequest: obj<PrepareBidRequest>({ bidder: address, budgetUsd: dec, maxPriceUsd: dec }),
  PrepareClaimRequest: obj<PrepareClaimRequest>({ bidder: address }),
  QuoteRequest: obj<QuoteRequest>({ trader: address, side: lit(TRADE_SIDES), amount: dec, amountIn: lit(["usd", "shares"] as const), slippageBps: opt(int) }),
  PrepareSwapRequest: obj<PrepareSwapRequest>({ quoteId: str, permitSignature: opt(hex) }),
  PrepareRedeemRequest: obj<PrepareRedeemRequest>({ holder: address, shares: opt(dec) }),
  PrepareApprovalRequest: obj<PrepareApprovalRequest>({ decision: lit(APPROVAL_DECISIONS), signer: address }),
  SubmitApprovalRequest: obj<SubmitApprovalRequest>({ decision: lit(APPROVAL_DECISIONS), signer: address, signature: hex }),
};

/** Schemas by the type names used in examples/index.json. */
export const dataSchemas: Record<string, V<any>> = {
  Market: market,
  AgentSummary: agentSummary,
  Agent: agent,
  HoldingsResponse: holdingsResponse,
  Charter: charter,
  Trade: trade,
  TreasuryRefusal: treasuryRefusal,
  AgentHistory: agentHistory,
  Ens: ens,
  Delisting: delisting,
  Ipo: ipo,
  Bid: bid,
  PreparedBid: prepared(bidQuote),
  PreparedClaim: prepared(claimQuote),
  SwapQuote: swapQuote,
  PreparedSwap: prepared(swapQuote),
  PreparedRedeem: prepared(redeemQuote),
  Portfolio: portfolio,
  Approval: approval,
  ApprovalPrepared: approvalPrepared,
  Price: price,
  PriceHistory: priceHistory,
  Signal: signal,
  Fleet: fleet,
  EventsResponse: eventsResponse,
};

export const bareSchemas: Record<string, V<any>> = { Health: health, ApiError: apiError, ...requests };
