// The API's shapes for principal-granted agent permissions, shared by the API, the dashboard and the
// agent script. Amounts in USD are decimal strings, like every other API amount. It imports
// nothing, so the dashboard can use it the way it uses packages/api-types.

type Address = `0x${string}`;
type Hex = `0x${string}`;

/** active: redeemable now; scheduled: starts later; spent: the cap is used up. */
export type PermissionStatus = "active" | "scheduled" | "expired" | "revoked" | "spent";

export const PERMISSION_STATUSES: readonly PermissionStatus[] = ["active", "scheduled", "expired", "revoked", "spent"];

export interface PermissionTrade {
  txHash: Hex;
  blockNumber: number;
  /** The agent whose shares were bought, such as ai-bull.vouchmarket.eth, or "unknown" for a redemption that bought nothing. */
  agent: string;
  /** tUSDC the redemption paid into the buy's router. */
  spentUsd: string;
  shares: string;
  /** tUSDC the principal's account moved somewhere else in the same transaction: the session key can spend
   * the whole cap anywhere, so a trade with this set is not a buy. */
  movedUsd?: string;
  movedTo?: Address[];
  at: string;
}

/**
 * A buy the API refused to prepare with this permission: what was asked for and why not. These are requests
 * to the API, not proof the agent made them: the prepare route needs no authentication, so anyone can ask
 * with any permission's context. Read them as "someone asked the API for this and it said no".
 */
export interface PermissionRefusal {
  at: string;
  /** Always "request": the API refused a request. Only an agent's own log proves the agent tried. */
  source: "request";
  /** The agent the request named, which the API checks against the permission's own limit. */
  agent: string;
  amountUsd: string;
  code: string;
  reason: string;
}

export interface PermissionGrant {
  /** The delegation hash, which the DelegationManager keys the grant's state by. */
  id: Hex;
  standard: "erc-7715";
  kind: "allowance" | "periodic";
  chainId: number;
  principal: Address;
  /** The session account: the agent's own key, the only account that can redeem. */
  session: Address;
  sessionName: string | null;
  /** The agent whose shares the API will prepare buys of, or null for any listed agent. */
  agent: string | null;
  token: Address;
  tokenSymbol: string;
  capUsd: string;
  spentUsd: string;
  remainingUsd: string;
  periodSeconds: number | null;
  startsAt: string;
  expiresAt: string | null;
  revoked: boolean;
  status: PermissionStatus;
  /** Whether the principal's account can be spent from: MetaMask's EIP-7702 smart account code (or a deployed
   * smart account). A plain EOA can sign the grant, but the DelegationManager cannot redeem it until the
   * account is upgraded; MetaMask normally does that while granting. */
  principalReady: boolean;
  delegationManager: Address;
  /** The ERC-7715 permission context. Only the session account can redeem it, so it is not a secret. */
  context: Hex;
  grantedAt: string;
  trades: PermissionTrade[];
  /** The latest buys refused with this permission, newest first. */
  refusals: PermissionRefusal[];
  /** When spent, remaining and revoked were last read on-chain. */
  checkedAt: string;
}

export interface PermissionAgent {
  address: Address;
  name: string | null;
  description: string;
}

export interface PermissionsConfig {
  chainId: number;
  standard: "erc-7715";
  delegationManager: Address;
  token: { address: Address; symbol: string; decimals: number };
  /** The EIP-7702 implementation a session account delegates to so it can send its trade as one batch. */
  sessionImplementation: Address;
  /** Session accounts the market runs; any other address works too. */
  agents: PermissionAgent[];
  wallet: { allowance: string; periodic: string };
  maxDurationSeconds: number;
}

export interface RegisterPermissionRequest {
  context: Hex;
  delegationManager: Address;
  /** Limit the API to buys of this agent's shares. */
  agent?: string | null;
}

export interface PermissionBuyRequest {
  /** USD of the principal's tUSDC to spend. */
  amountUsd: string;
  slippageBps?: number;
}

export interface PermissionBuyPrepared {
  chainId: number;
  permission: Hex;
  agent: string;
  quote: { spendUsd: string; estimatedShares: string; minimumShares: string; priceUsd: string; navUsd: string | null; premiumPct: number | null };
  /** One transaction from the session account to itself: redeem the permission into the router, swap, shares to the principal. */
  transaction: { from: Address; to: Address; data: Hex; value: "0"; description: string };
  /** Set when the session account has not yet delegated its code to MetaMask's EIP-7702 implementation: sign this authorization and send it with the transaction. */
  authorization: { contractAddress: Address; chainId: number } | null;
  remainingUsdAfter: string;
  expiresAt: string | null;
}

export interface PermissionTradeReport {
  txHash: Hex;
}
