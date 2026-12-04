import type {
  Agent,
  Approval,
  ApprovalPrepared,
  BidQuote,
  ClaimQuote,
  Ipo,
  PrepareApprovalRequest,
  PrepareBidRequest,
  PrepareClaimRequest,
  PrepareRedeemRequest,
  PrepareSwapRequest,
  PreparedTransactions,
  QuoteRequest,
  RedeemQuote,
  SubmitApprovalRequest,
  SwapQuote,
} from "@agentic-markets/api-types";

/**
 * Builds the transactions and typed data a person signs, and relays signed approvals. The server
 * validates the request and checks the state the store shows (auction live, pool open, approval
 * pending and not expired, signer an approver) before it calls any method, so an implementation
 * handles what only the chain can tell: balances, quotes, relayer results. It throws an
 * `ApiException` for the codes of docs/api.md section 1.3 (`insufficient_balance`, `quote_expired`,
 * `upstream_error`). The server never holds a key.
 */
export interface Preparer {
  prepareBid(ipo: Ipo, request: PrepareBidRequest): Promise<PreparedTransactions<BidQuote>>;
  prepareClaim(ipo: Ipo, request: PrepareClaimRequest): Promise<PreparedTransactions<ClaimQuote>>;
  /** `slippageBps` is always set: the server fills the default of 50. */
  quote(agent: Agent, request: QuoteRequest & { slippageBps: number }): Promise<SwapQuote>;
  prepareSwap(request: PrepareSwapRequest): Promise<PreparedTransactions<SwapQuote>>;
  prepareRedeem(agent: Agent, request: PrepareRedeemRequest): Promise<PreparedTransactions<RedeemQuote>>;
  prepareApproval(approval: Approval, request: PrepareApprovalRequest): Promise<ApprovalPrepared>;
  /** Relays the signature through the treasury's broadcaster and returns the Approval once mined. */
  submitApproval(approval: Approval, request: SubmitApprovalRequest): Promise<Approval>;
}
