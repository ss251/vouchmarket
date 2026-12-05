/** Primitives shared by every object, request and response of the VouchMarket API (docs/api.md, section 1). */

/** EIP-55 checksummed address on Sepolia. */
export type Address = string;

/** Lower-case hex string with a `0x` prefix (transaction hashes, pool ids, calldata, signatures). */
export type Hex = string;

/** Decimal string in human units, never a JavaScript number: USD with 6 places, quantities with up to 18 places, trailing zeros trimmed. */
export type Decimal = string;

/** ISO 8601 time in UTC with a `Z`: `"2026-12-04T09:31:12Z"`. */
export type IsoTime = string;

/** Full ENS name of an agent, such as `ai-bull.vouchmarket.eth`. Responses always carry the full name; paths also accept the label. */
export type AgentName = string;

/** Sepolia chain id, the chain of every write and every on-chain read the API serves. */
export const CHAIN_ID = 11155111;

/** An on-chain reference: `{ hash, block, url }`. */
export interface TxRef {
  /** Transaction hash, lower-case hex. */
  hash: Hex;
  /** Block number the transaction was mined in. */
  block: number;
  /** Block explorer link for the transaction. */
  url: string;
}

/** The Sepolia block the data was read at (section 1.2). */
export interface AsOf {
  /** Sepolia block number the data was read at. */
  block: number;
  /** Time of that block. */
  time: IsoTime;
  /** True when the server could not reach a source and serves its last good copy; show a small "delayed" mark. */
  stale: boolean;
}

/** Every successful response (section 1.2). */
export interface Envelope<T> {
  data: T;
  asOf: AsOf;
}

/** A successful list response: the envelope plus the cursor for the next page. */
export interface ListEnvelope<T> extends Envelope<T[]> {
  /** Pass as `?cursor=` for the next page; `null` on the last page. */
  nextCursor: string | null;
}

/** Error codes (section 1.3). Branch on `code`, never on the message. */
export const ERROR_CODES = [
  "bad_request",
  "invalid_address",
  "invalid_amount",
  "not_authorized",
  "not_found",
  "auction_not_live",
  "market_halted",
  "already_decided",
  "quote_expired",
  "expired",
  "below_clearing_price",
  "insufficient_balance",
  "redemption_not_open",
  "rate_limited",
  "payment_required",
  "upstream_error",
  "unavailable",
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

/** The HTTP status each error code is sent with (section 1.3). */
export const ERROR_HTTP_STATUS: Record<ErrorCode, number> = {
  bad_request: 400,
  invalid_address: 400,
  invalid_amount: 400,
  not_authorized: 403,
  not_found: 404,
  auction_not_live: 409,
  market_halted: 409,
  already_decided: 409,
  quote_expired: 409,
  expired: 410,
  below_clearing_price: 422,
  insufficient_balance: 422,
  redemption_not_open: 422,
  rate_limited: 429,
  payment_required: 402,
  upstream_error: 502,
  unavailable: 503,
};

/** Every error response (section 1.3). */
export interface ApiError {
  error: {
    /** Stable machine-readable code. */
    code: ErrorCode;
    /** A plain sentence the dashboard may show as is. */
    message: string;
    /**
     * Context for the code: `field` on bad_request, `resource` on not_found, `clearingPriceUsd` on
     * below_clearing_price, `balance` and `required` on insufficient_balance.
     */
    details?: Record<string, unknown>;
  };
}
