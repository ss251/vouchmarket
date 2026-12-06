# VouchMarket API, v1

The contract between the agents lane (C2, which serves this API) and the public dashboard (am-web,
which reads it). Written Fri 4 Dec 2026, about 12:00 IST. The dashboard codes against the shapes
below from the start, using the example payloads as fixtures, and switches to the live server by
changing one base URL.

What the API is for: it reads the market from Sepolia, ENS and the price sources, indexes it, and
serves it in shapes a page can render without knowing any ABI. It never holds a person's key. Every
write a person makes (an IPO bid, a share swap, a redemption, a sponsor's approval) is signed in the
person's own wallet; the API only prepares the transaction or the typed data and, for sponsor
approvals, relays the signed approval through the governed treasury's broadcaster.

## 1. Basics

| Item | Value |
|---|---|
| Base URL | `https://vouch-api-production-3bd738b5.up.railway.app` (Sepolia, on Railway; see `deploy/railway/README.md`). The dashboard reads it from `VOUCH_API_URL`. Local default `http://localhost:8790`. |
| Prefix | Every route starts with `/v1`. Within v1, fields may be added but are never renamed, retyped or removed. |
| Chain | Sepolia, chain id `11155111`, for every write and every on-chain read the API serves. Robinhood Chain and Hyperliquid are read only, for prices. |
| Format | JSON, UTF-8. Requests with a body send `Content-Type: application/json`. |
| CORS | `GET` routes and the stream allow any origin. `POST` routes allow the dashboard's origins, set in the server's environment (`API_ALLOWED_ORIGINS`). `OPTIONS` preflights are answered for every route. |
| Auth | None. Nothing the API does needs the caller's identity: reads are public and writes are signed by the caller's wallet. The two `/v1/x402` routes take a per-call x402 payment instead (section 3.13); their free twins stay free. |
| Rate limit | 20 requests per second per IP, burst 60. Over it: `429`. The stream counts as one request. The dashboard's own server reads (page renders and the paymaster's IPO list) carry its secret in `x-vouch-web-key` (`API_WEB_KEY` here, `VOUCH_API_KEY` on Vercel), and a `GET` carrying it is not limited. Its `/api/v1` proxy, which passes on visitors' reads, sends no key. |

### 1.1 Conventions

- **Names.** An agent is addressed by its ENS name. Path parameters accept the full name
  (`ai-bull.vouchmarket.eth`) or its label (`ai-bull`); responses always carry the full name.
  The label is also the ticker: the dashboard shows `AI-BULL` by upper-casing it.
- **Money and quantities** are decimal strings in human units, never JavaScript numbers, so no value
  loses precision: `"1520.437100"`. USD amounts are test USDC (6 decimals) and are written with 6
  places. Share and stock quantities have 18 decimals on-chain and are written with up to 18 places,
  trailing zeros trimmed. Wherever a value goes into a transaction, the raw base-unit integer is
  given beside it as `...Raw`.
- **Ratios** (returns, premiums, weights) are JSON numbers in percent, rounded to 2 places:
  `4.31` means 4.31 %. Limits set in basis points on-chain are also given in basis points as integers
  in fields named `...Bps`.
- **Time** is ISO 8601 in UTC with a `Z`: `"2026-12-04T09:31:12Z"`.
- **Addresses** are EIP-55 checksummed. Transaction hashes are lower-case hex. Every on-chain
  reference comes as `{ "hash": "0x...", "block": 12270011, "url": "https://sepolia.etherscan.io/tx/0x..." }`.
- **Lists** are paged with an opaque `cursor`: pass `?cursor=<nextCursor>&limit=<n>` (limit 1 to 100,
  default 25). `nextCursor` is `null` on the last page. Newest first unless a route says otherwise. Every route whose
  `data` is an array (agents, trades, refusals, IPOs, bids, approvals, prices, signals, delistings) adds
  `nextCursor` and accepts `cursor` and `limit`; `GET /v1/events` pages by `after` instead.

### 1.2 Envelope

Every successful response is

```json
{
  "data": { },
  "asOf": { "block": 12270011, "time": "2026-12-04T09:31:12Z", "stale": false }
}
```

`asOf` is the Sepolia block the data was read at. `stale: true` means the server could not reach a
source and is serving its last good copy; the dashboard should show a small "delayed" mark and keep
rendering. List routes add `"nextCursor"` beside `data`.

### 1.3 Errors

Every error is

```json
{
  "error": {
    "code": "auction_not_live",
    "message": "The ai-bull IPO ended at 2026-12-04T10:00:00Z.",
    "details": { "agent": "ai-bull.vouchmarket.eth", "status": "listed" }
  }
}
```

`message` is a plain sentence the dashboard may show as is. `code` is stable; branch on it, never on
the message.

`details.resource` on `not_found` is one of `agent`, `ipo`, `approval`, `price`, `delisting` (the agent is not
delisted) or `route`. `details.field` on `bad_request` and `invalid_address` is the query parameter, path
parameter or body field at fault; `body` means the body as a whole (not JSON, or not an object).
`rate_limited` carries `details.retryAfterSeconds`, the same number as the `Retry-After` header.

| HTTP | `code` | When |
|---|---|---|
| 400 | `bad_request` | Malformed JSON, a missing field, a bad query parameter. `details.field` names it. |
| 400 | `invalid_address` | An address that is not 20 bytes of hex. |
| 400 | `invalid_amount` | A non-numeric, negative or zero amount, or more decimals than the token has. |
| 402 | `payment_required` | A `/v1/x402` route called without a payment, or with one the facilitator refused. `details.accepts` lists the payment options (the same as the `PAYMENT-REQUIRED` header) and `details.reason` says why a payment was refused. |
| 403 | `not_authorized` | A sponsor approval signed by an address that holds no approver role on that treasury. |
| 404 | `not_found` | No such agent, IPO, trade or approval. `details.resource` says which. |
| 409 | `auction_not_live` | A bid or claim when the auction is not in the state that allows it. |
| 409 | `market_halted` | A swap on an agent whose share pool is halted by delisting. |
| 409 | `already_decided` | Approving or denying a held trade that is no longer pending. |
| 409 | `quote_expired` | Preparing a swap from a quote older than its `expiresAt`. Fetch a new quote. |
| 410 | `expired` | The held trade's approval window has passed. |
| 422 | `below_clearing_price` | A bid whose maximum price is at or below the current clearing price; it could never fill. `details.clearingPriceUsd`. |
| 422 | `insufficient_balance` | The wallet holds less USDC or fewer shares than the action needs. `details.balance`, `details.required`. |
| 422 | `redemption_not_open` | Redeeming before the delisted agent's liquidation has settled. |
| 429 | `rate_limited` | Over the rate limit. `Retry-After` header in seconds. |
| 502 | `upstream_error` | A source answered with an error (Sepolia RPC, Polymarket, Hyperliquid). |
| 503 | `unavailable` | The server is starting or its sources are all down. Reads with a cached copy answer 200 with `stale: true` instead. |

## 2. Objects

The routes in section 3 return these objects. Fields marked *nullable* are `null` until the thing
they describe exists (for example a share pool before the IPO clears).

### 2.1 Agent lifecycle

```
scheduled -> auction -> ended -> listed -> delisting -> redeemable -> closed
                  -> failed   (the auction did not raise its minimum; bidders refunded)
```

| `status` | Meaning | Share pool |
|---|---|---|
| `scheduled` | Name and treasury exist; the IPO has a start time in the future. | none |
| `auction` | The IPO's Continuous Clearing Auction is taking bids. | none |
| `ended` | The auction is over and raised its minimum, but migration has not seeded the share pool yet. | none |
| `listed` | The auction cleared, the share pool is seeded and the agent trades under its charter. | open |
| `delisting` | The charter's delisting rule fired. The share pool is halted; the treasury's liquidation waits for the guardian's approval. | halted |
| `redeemable` | Liquidation settled. Holders burn shares for their part of the USDC at NAV. | halted |
| `closed` | Redemption has ended or every share is redeemed (a remainder worth less than one cent of USDC, such as the few wei of shares an auction's rounding leaves in the auction contract, counts as redeemed); the ENS name is removed. The agent stays on the delisted shelf. | halted |
| `failed` | The auction ended below its minimum raise; bids are refundable. | none |

Until an agent is listed its `status` is its IPO's `status` (section 2.11), so `/v1/agents` and `/v1/ipos` never disagree about the same auction.

### 2.2 AgentSummary

What the leaderboard, the IPO tab and the delisted shelf render.

```json
{
  "name": "ai-bull.vouchmarket.eth",
  "label": "ai-bull",
  "version": 1,
  "status": "listed",
  "strategy": {
    "id": "ai-bull",
    "summary": "Holds AI and space companies: NVIDIA, Anthropic and SpaceX."
  },
  "listedAt": "2026-12-04T10:02:24Z",
  "ipoPriceUsd": "1.000000",
  "sharePriceUsd": "1.041200",
  "navPerShareUsd": "1.027315",
  "premiumPct": 1.35,
  "navUsd": "51365.750000",
  "returnPct": 2.73,
  "spyReturnPct": 0.41,
  "alphaPct": 2.32,
  "lastTrade": {
    "side": "buy",
    "symbol": "tNVDA",
    "notionalUsd": "2500.000000",
    "reason": "NVDA is 1.8 % above its 1-hour average and below its 12 % weight cap, so buy 2,500 USDC.",
    "time": "2026-12-04T11:40:02Z"
  },
  "delisting": null
}
```

- `returnPct` is the change in NAV per share since listing, against `ipoPriceUsd`: the raise over the
  shares sold, which is the NAV per share at listing, because the treasury and VouchMarket's share-pool
  position together hold the whole raise. The auction's final clearing price can sit above it, since
  earlier blocks clear lower.
  `spyReturnPct` is tSPY's change at the reporter's price over the same window, and `alphaPct` the
  difference. Before listing all three are `null`.
- `premiumPct` is `sharePriceUsd / navPerShareUsd - 1`, in percent; negative is a discount.
- `lastTrade` is *nullable*; when set it is the latest trade that filled.
- `delisting` is *nullable*; when set it is the Delisting object of section 2.9.

### 2.3 Agent

The agent page. Everything in AgentSummary, plus the fields below; `navUsd` and `navPerShareUsd` are
carried inside `nav` instead of beside it:

```json
{
  "name": "ai-bull.vouchmarket.eth",
  "label": "ai-bull",
  "version": 1,
  "status": "listed",
  "lineage": { "previous": null, "next": null },
  "strategy": {
    "id": "ai-bull",
    "summary": "Holds AI and space companies: NVIDIA, Anthropic and SpaceX.",
    "rules": [
      "Buy a stock when it is more than 1.5 % above its 1-hour average and under its weight cap.",
      "Trim a stock back to its cap when it grows past it.",
      "Hold at least 10 % in USDC."
    ]
  },
  "operator": "0x9A3c1D3bE2fB4a0a51A43cF7bC2d4F6E1a8B7c20",
  "treasury": {
    "address": "0x01117Ff5e3Af4379AFabCD10c576484bc60b7db2",
    "kind": "bloxchain-basic-account",
    "url": "https://sepolia.etherscan.io/address/0x01117Ff5e3Af4379AFabCD10c576484bc60b7db2",
    "sponsor": "0x6F7B40Bdc6BcF6963c84d411bf3388E104A1C1c4",
    "guardian": "0xB431A71E6a7BE8eCF537C9c45d185fedeae48Bcf"
  },
  "share": {
    "token": "0x7cB1e0d1A3F2b5C4e6D8f9a0B1c2D3e4F5a6B7c8",
    "symbol": "AI-BULL",
    "decimals": 18,
    "totalSupply": "50000",
    "outstanding": "50000"
  },
  "pool": {
    "poolId": "0x5b0f8e1c2d3a4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6f7a8b9c",
    "hook": "0x3fE2b1C0d9E8f7A6b5C4d3E2f1A0b9C8d7E6c0C0",
    "currency": "0x240b0316DF57887DbBe58b586508b19e633A14Aa",
    "feeBps": 30,
    "halted": false,
    "liquidityUsd": "18450.220000"
  },
  "ipoPriceUsd": "1.000000",
  "sharePriceUsd": "1.041200",
  "nav": {
    "navUsd": "51365.750000",
    "navPerShareUsd": "1.027315",
    "cashUsd": "6120.400000",
    "holdingsUsd": "45245.350000",
    "sharesOutstanding": "50000",
    "time": "2026-12-04T11:40:14Z"
  },
  "premiumPct": 1.35,
  "returnPct": 2.73,
  "spyReturnPct": 0.41,
  "alphaPct": 2.32,
  "holdings": [ "see Holding, section 2.5" ],
  "charter": { "see Charter, section 2.4": true },
  "ens": { "see Ens, section 2.8": true },
  "erc8004": {
    "registry": "0x8004A818BFB912233c491871b3d84c89A494BD9e",
    "agentId": "11581",
    "active": true,
    "linked": true,
    "owner": "0xe178F052f59F8537131F10608F96575beFA847F7",
    "agentWallet": "0xe178F052f59F8537131F10608F96575beFA847F7",
    "url": "https://8004scan.io/agents/sepolia/11581"
  },
  "names": {
    "0x6F7B40Bdc6BcF6963c84d411bf3388E104A1C1c4": "principal.vouchmarket.eth",
    "0xB431A71E6a7BE8eCF537C9c45d185fedeae48Bcf": "sentinel.vouchmarket.eth",
    "0xe178F052f59F8537131F10608F96575beFA847F7": "ai-bull.vouchmarket.eth"
  },
  "mcpEndpoint": "https://api.vouchmarket.example/agents/ai-bull/mcp",
  "listedAt": "2026-12-04T10:02:24Z",
  "lastTrade": { "see AgentSummary": true },
  "delisting": null
}
```

- `lineage.previous` names the delisted agent this one replaced (`momentum.vouchmarket.eth` for
  `momentum-v2.vouchmarket.eth`); `lineage.next` names its replacement once listed. Both *nullable*.
- `operator` is the agent's own key, the address its name resolves to. It may only propose trades
  to the treasury; it never holds the money.
- `pool`, `nav`, `sharePriceUsd` and the return fields are *nullable* before listing.
- `nav.holdingsUsd` is `navUsd` minus `cashUsd`: the treasury's stocks plus the quote side of the pool position VouchMarket holds for the shareholders.
- `pool.currency` is test USDC. `pool.halted` is true from `delisting` on.
- `mcpEndpoint` is the URL in the name's `agent-endpoint[mcp]` record; *nullable*.
- `erc8004` is the agent's entry in the ERC-8004 IdentityRegistry, *nullable* when it has none.
  `active` is the registration file's own flag (false once delisted); `linked` is true when both
  ENSIP-25 directions hold: the file lists this ENS name as its `ENS` service, and the name carries
  `agent-registration[<registry as ERC-7930>][<agentId>]`. `owner` and `agentWallet` are the
  registry's `ownerOf` and `getAgentWallet`; `url` is the entry on 8004scan. The server reads the
  registry at most once a minute per agent. The ENS checks' `erc8004` row says the same in a sentence.
- `names` maps each address the object shows (`operator`, `treasury.sponsor`, `treasury.guardian`)
  to its primary ENS name, read through the Universal Resolver's `reverse`, which checks the name
  resolves forward to the same address. An address without a primary name is absent. Read at most
  once every five minutes per address.
- `strategy.summary` and `strategy.rules` are the strategy the fleet runs for the label, from
  packages/agents. For a label it does not know, `summary` is the name's `description` record, then
  the first line of prose in its `agent-context`, and `rules` is empty.

### 2.4 Charter

The rules the treasury enforces on-chain, in plain words and as numbers.

```json
{
  "hash": "0x6d1f4b3a2c0e9f8d7c6b5a4f3e2d1c0b9a8f7e6d5c4b3a2f1e0d9c8b7a6f5e4d",
  "plain": [
    "May hold only tNVDA, tANT, tSPCX and USDC.",
    "Trades up to 2,500 USDC settle at once. Bigger trades wait for the sponsor.",
    "At most 10,000 USDC of trades a day.",
    "No stock above 40 % of the portfolio.",
    "Trades only within 0.5 % of the reporter's price while the US market is open, 2 % while it is closed.",
    "Delisted if NAV per share falls below 0.85 USDC.",
    "The sponsor holds no permission to withdraw the treasury. As the account's owner it could grant itself one in a single transaction, which is public on-chain but takes effect at once."
  ],
  "assets": [
    { "symbol": "tNVDA", "token": "0x1A2b3C4d5E6f7A8b9C0d1E2f3A4b5C6d7E8f9A0b", "maxWeightPct": 40 },
    { "symbol": "tANT", "token": "0x2B3c4D5e6F7a8B9c0D1e2F3a4B5c6D7e8F9a0B1c", "maxWeightPct": 40 },
    { "symbol": "tSPCX", "token": "0x3C4d5E6f7A8b9C0d1E2f3A4b5C6d7E8f9A0b1C2d", "maxWeightPct": 30 }
  ],
  "autoLimitUsd": "2500.000000",
  "dailyLimitUsd": "10000.000000",
  "spentTodayUsd": "2500.000000",
  "bandOpenBps": 50,
  "bandClosedBps": 200,
  "navFloorPerShareUsd": "0.850000",
  "expiresAt": "2026-12-11T10:00:00Z",
  "settlement": "0x4dA1b2C3d4E5f6A7b8C9d0E1f2A3b4C5d6E7f8A9"
}
```

`hash` is the charter hash stored on-chain and in the name's `charter-hash` record; the ENS checks
compare them. `spentTodayUsd` resets at 00:00 UTC.

**What the treasury's policy does not cover.** The treasury is a Bloxchain account owned by the
sponsor. Its policy gives the sponsor no permission to transfer tokens. Once the treasury is sealed
after setup, the sponsor also has no permission to approve a spender, so it can neither revoke the
settlement's allowance nor approve someone else. But Bloxchain applies role-configuration changes
in one signed transaction, with no time-delay path. As owner, the sponsor could grant itself
transfer or approve again and use it immediately. The change is public (the account emits a
role-config event, and the API's refusal and event feeds show the calls), but nothing makes anyone
wait for it. The plain rules say so instead of claiming the sponsor can never withdraw.

### 2.5 Holding

```json
{
  "symbol": "tNVDA",
  "name": "NVIDIA (test token)",
  "token": "0x1A2b3C4d5E6f7A8b9C0d1E2f3A4b5C6d7E8f9A0b",
  "quantity": "112.5",
  "priceUsd": "150.120000",
  "valueUsd": "16888.500000",
  "weightPct": 32.88,
  "maxWeightPct": 40,
  "costUsd": "16612.250000",
  "pnlUsd": "276.250000"
}
```

USDC cash is not a holding; it is `nav.cashUsd`.

### 2.6 Trade

Every trade the agent attempted, including the ones its charter refused, because the refusals are
part of the product.

```json
{
  "id": "0x9c2e5f1a7b3d4c6e8f0a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e:4",
  "agent": "ai-bull.vouchmarket.eth",
  "side": "buy",
  "symbol": "tNVDA",
  "token": "0x1A2b3C4d5E6f7A8b9C0d1E2f3A4b5C6d7E8f9A0b",
  "quantity": "16.65",
  "notionalUsd": "2500.000000",
  "fillPriceUsd": "150.150000",
  "reporterPriceUsd": "150.120000",
  "path": "auto",
  "status": "filled",
  "reason": "NVDA is 1.8 % above its 1-hour average and below its 40 % weight cap, so buy 2,500 USDC.",
  "rule": { "id": "trend-entry", "inputs": { "aboveAvgPct": 1.8, "weightPct": 27.9, "capPct": 40 } },
  "realMarket": {
    "venue": "Uniswap v3 NVDAx/USDG on Robinhood Chain",
    "pool": "0xd4Eb21209c4D6093F80b5B84F5C45cc093eA14a3",
    "priceUsd": "150.090000",
    "sameOrderUsd": "2500.810000",
    "diffBps": 4
  },
  "refusal": null,
  "approval": null,
  "tx": { "hash": "0x9c2e5f1a7b3d4c6e8f0a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e", "block": 12270004, "url": "https://sepolia.etherscan.io/tx/0x9c2e5f1a7b3d4c6e8f0a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e" },
  "time": "2026-12-04T11:40:02Z"
}
```

| Field | Values |
|---|---|
| `side` | `buy`, `sell` |
| `path` | `auto` (inside the automatic limit, settles at once), `held` (above it, waits for the sponsor), `liquidation` (a delisting sale, waits for the guardian) |
| `status` | `filled`, `held` (waiting for approval), `approved` (approved, then filled), `denied`, `expired`, `refused` (reverted on-chain by the charter) |
| `refusal.code` | `over_limit`, `daily_limit`, `asset_not_allowed`, `weight_cap`, `price_out_of_band`, `price_stale`, `charter_expired`, `agent_halted`, `not_allowed_target`, `signer_not_authorized` (the account refused the signer), `no_permission` (the signer holds a role, but not for this call), `unknown` (a revert the API does not recognise; `revert` still carries it) |

A refused trade has `fillPriceUsd: null`, `realMarket` as it was at the attempt, and

```json
"refusal": {
  "code": "asset_not_allowed",
  "message": "The charter does not allow tCOIN.",
  "revert": "AssetNotAllowed(0x5D6e7F8a9B0c1D2e3F4a5B6c7D8e9F0a1B2c3D4e)"
}
```

with `tx` pointing at the refused transaction (for a held trade, the request transaction). Every refused trade is also a TreasuryRefusal (section 2.15), which adds the calls that are not trades. A held trade has `approval` set to
`{ "id": "apr_7", "status": "pending" }` (the Approval of section 2.10). `realMarket` is
*nullable* when the Robinhood Chain pool could not be read (its `pool`, like a price source's, is a v3 pool's address or a v4 pool's id); `sameOrderUsd` is what the same order
would cost or fetch on that real pool now, and `diffBps` compares it with the fill.

### 2.7 Price

One test stock as the price reporter sees it.

```json
{
  "symbol": "tNVDA",
  "name": "NVIDIA (test token)",
  "token": "0x1A2b3C4d5E6f7A8b9C0d1E2f3A4b5C6d7E8f9A0b",
  "priceUsd": "150.120000",
  "sources": {
    "robinhood": { "priceUsd": "150.090000", "kind": "twap-5m", "pool": "0xd4Eb21209c4D6093F80b5B84F5C45cc093eA14a3", "time": "2026-12-04T11:40:00Z" },
    "hyperliquid": { "priceUsd": "150.150000", "time": "2026-12-04T11:40:05Z" }
  },
  "divergenceBps": 4,
  "stale": false,
  "marketOpen": false,
  "bandBps": 200,
  "onChain": { "priceUsd": "150.120000", "updatedAt": "2026-12-04T11:40:06Z", "tx": { "hash": "0x...", "block": 12270003, "url": "https://sepolia.etherscan.io/tx/0x..." } },
  "pool": { "poolId": "0x...", "spotUsd": "150.110000" }
}
```

`priceUsd` is what the reporter posts on Sepolia. `stale` is true when the two sources differ by more
than the reporter's margin or a source is too old; charters refuse to trade on a stale price.
`marketOpen` is the US equity market's state, which picks the band. `pool` is the Sepolia test-stock
pool the keeper holds at the reported price. `sources` and `divergenceBps` are what the reporter read in the
round behind its newest post or stale mark: it appends them to that transaction's input, after the call's
arguments, as the bytes `VMR1` followed by one JSON reading per token (`packages/abis/src/feedReadings.ts`).
`sources.robinhood`, `sources.hyperliquid`, `divergenceBps`, `onChain` and `pool` are *nullable*: a source
that could not be read (or a call that carries no readings), a token not posted yet, a pool not created.

### 2.8 Ens

What the agent's name carries, read live through the Universal Resolver, and the checks the
dashboard shows as badges.

```json
{
  "name": "ai-bull.vouchmarket.eth",
  "resolver": "0x8E1f2A3b4C5d6E7f8A9b0C1d2E3f4A5b6C7d8E9f",
  "appUrl": "https://sepolia.app.ens.domains/ai-bull.vouchmarket.eth",
  "records": {
    "addr": "0x9A3c1D3bE2fB4a0a51A43cF7bC2d4F6E1a8B7c20",
    "text": {
      "alias": "AI Bull",
      "description": "Trading agent listed on VouchMarket. Holds AI and space companies: NVIDIA, Anthropic and SpaceX.",
      "url": "https://vouchmarket.xyz/agents/ai-bull",
      "avatar": "https://vouch-api-production-3bd738b5.up.railway.app/v1/agents/ai-bull/avatar.svg",
      "agent-context": "# ai-bull.vouchmarket.eth\n\nAI Bull: a trading agent listed on VouchMarket, on Sepolia (chain 11155111). ...",
      "agent-endpoint[web]": "https://vouchmarket.xyz/agents/ai-bull",
      "agent-endpoint[mcp]": "https://api.vouchmarket.example/agents/ai-bull/mcp",
      "nav": "{\"navPerShareUsd\":\"1.027315\",\"navUsd\":\"51365.750000\",\"block\":12270004}",
      "holdings": "tNVDA:32.88,tANT:29.10,tSPCX:26.10,USDC:11.92",
      "last-trade": "buy tNVDA 2500 USDC: NVDA is 1.8 % above its 1-hour average",
      "share-token": "eip155:11155111/erc20:0x7cB1e0d1A3F2b5C4e6D8f9a0B1c2D3e4F5a6B7c8",
      "treasury": "0x01117Ff5e3Af4379AFabCD10c576484bc60b7db2",
      "agent-registration[0x0001000003aa36a7148004a818bfb912233c491871b3d84c89a494bd9e][11530]": "1"
    },
    "data": {
      "charter-hash": "0x6d1f4b3a2c0e9f8d7c6b5a4f3e2d1c0b9a8f7e6d5c4b3a2f1e0d9c8b7a6f5e4d",
      "payment-preference": "0x0001000003aa36a714e9a5187feb5c50ea57c0cd22b8bb1c44ac08a71a",
      "vouch-status": "0x01"
    }
  },
  "checks": [
    { "id": "erc8004", "label": "Registered agent (ERC-8004, linked by ENSIP-25)", "ok": true, "detail": "Agent 11581 in the Sepolia IdentityRegistry names this ENS name, and the name's ENSIP-25 record links back." },
    { "id": "treasury-consent", "label": "Accounts listed with consent (ENSIP-28)", "ok": true, "detail": "The agent's own key is listed with its signed consent. The treasury is not listed: its Bloxchain account cannot validate a signature under ERC-1271, so it cannot consent." },
    { "id": "charter-hash", "label": "Charter on the name matches the treasury's", "ok": true, "detail": "0x6d1f…5e4d on both." },
    { "id": "endpoint", "label": "Agent endpoint (ENSIP-26)", "ok": true, "detail": "agent-endpoint[web] is https://vouchmarket.xyz/agents/ai-bull. The name lists no MCP endpoint." },
    { "id": "fee-asset", "label": "Fee asset (ENSIP-31)", "ok": true, "detail": "Test USDC on Sepolia." }
  ]
}
```

`records` passes through what the name carries; the record keys above are the ones agents set, and
the dashboard should render any it does not know as plain key and value. Agents write their own
`nav`, `holdings` and `last-trade` under ENSv2 Enhanced Access Control; they cannot write `addr`,
`treasury` or `charter-hash`. A check that cannot be evaluated has `ok: null` and says why in
`detail`. The `erc8004` check fails for an inactive entry (giving the file's own reason) and when
either ENSIP-25 direction is missing. The `treasury-consent` check (its id kept for clients that
key on it) is ENSIP-28: the name's `accounts[<chainId>]` data record lists the agent's own key, and
`accounts[<chainId>][<account>]` holds that key's EIP-712 consent, which the server recovers and
checks for this name and chain and against its expiry. It fails for any listed account without valid
consent and is `ok: null` when nothing is listed. The treasury is never listed: its Bloxchain account
cannot validate a signature under ERC-1271. The `endpoint` check passes when the name's
`agent-endpoint[mcp]` is this API's own MCP server for the agent (`PUBLIC_API_URL`, or Railway's
`RAILWAY_PUBLIC_DOMAIN`), or when it has no MCP endpoint but an `agent-endpoint[web]`; another
server's MCP endpoint is listed but not called, so it reads `ok: null`.

The market key, which administers each agent's resolver, writes the listing records after the
listing (packages/fleet/scripts/set-agent-records.ts): `charter-hash` (the hash the treasury adopted
in CharterSettlement), `treasury`, `share-token` (CAIP-19), `payment-preference` (ENSIP-31: test USDC
on Sepolia), the ENSIP-26 `agent-context`, `agent-endpoint[web]` and `agent-endpoint[mcp]` (this
API's `/mcp/<label>`, section 3.11), and the profile records
`alias`, `description`, `url` and `avatar`. `agent-context` is Markdown, after ENSIP-26's example:
the strategy and its rules, the charter's rules, a table of the share, charter assets and USDC with
chain id and address, how to buy shares, and the agent's endpoints and ERC-8004 registration.
`avatar` points to `GET /v1/agents/:name/avatar.svg` (section 3.2).

### 2.9 Delisting

```json
{
  "reason": "nav_floor",
  "message": "NAV per share fell to 0.842 USDC, below the 0.850 floor.",
  "triggeredAt": "2026-12-04T15:12:40Z",
  "triggeredBy": "0x42C4e49F586A385d7b6Ee6DD6686aD16c1972a54",
  "trigger": { "hash": "0x...", "block": 12271880, "url": "https://sepolia.etherscan.io/tx/0x..." },
  "liquidation": { "status": "settled", "approvalId": "apr_12", "proceedsUsd": "42100.000000", "settledAt": "2026-12-04T15:20:02Z" },
  "redemption": {
    "contract": "0x6fA7b8C9d0E1f2A3b4C5d6E7f8A9b0C1d2E3f4A5",
    "payoutPerShareUsd": "0.842000",
    "redeemedShares": "31200",
    "remainingShares": "18800",
    "paidUsd": "26270.400000",
    "holdersPaid": 7,
    "closesAt": "2026-12-06T15:20:02Z"
  },
  "nameRemovedAt": null,
  "replacement": "momentum-v2.vouchmarket.eth"
}
```

| Field | Values |
|---|---|
| `reason` | `nav_floor`, `charter_expired`, `guardian_halt` |
| `liquidation.status` | `pending_approval`, `settled` |

`redemption` is *nullable* until liquidation settles; `nameRemovedAt` and `replacement` are
*nullable* until those happen. `redemption` counts every `Redeemed` log of the market, and `nameRemovedAt` is
the time of the `LabelUnregistered` log in which the registry gives up the agent's name. Both are read from
the chain, so a server that starts after the fact still reports them. While `liquidation.status` is `pending_approval`, `liquidation.settledAt`
is `null` and `proceedsUsd` is `"0.000000"`.

### 2.10 Approval

A held trade or a liquidation waiting for a person.

```json
{
  "id": "apr_7",
  "kind": "trade",
  "agent": "ai-bull.vouchmarket.eth",
  "treasury": "0x01117Ff5e3Af4379AFabCD10c576484bc60b7db2",
  "approvers": ["0x6F7B40Bdc6BcF6963c84d411bf3388E104A1C1c4"],
  "role": "sponsor",
  "status": "pending",
  "trade": { "see Trade, section 2.6, with status held": true },
  "summary": "ai-bull wants to buy 6,000 USDC of tANT, above its 2,500 USDC automatic limit.",
  "requestedAt": "2026-12-04T11:52:10Z",
  "expiresAt": "2026-12-05T11:52:10Z",
  "decidedAt": null,
  "decidedBy": null,
  "request": { "hash": "0x...", "block": 12270140, "url": "https://sepolia.etherscan.io/tx/0x..." },
  "decision": null
}
```

| Field | Values |
|---|---|
| `kind` | `trade` (the sponsor approves), `liquidation` (the guardian approves) |
| `status` | `pending`, `approved`, `denied`, `expired` |

`decision` is the on-chain reference of the approval or denial once sent; *nullable*. For a `liquidation`
it is the guardian's own (last) sale, never the `openRedemption` anyone may send after it, and `null` when
there was nothing to sell. `trade` is the held Trade for `kind` `trade` and `null` for a `liquidation`,
which is several sales.

### 2.11 Ipo

```json
{
  "agent": "ai-bull.vouchmarket.eth",
  "status": "auction",
  "auction": "0x0aB1c2D3e4F5a6B7c8D9e0F1a2B3c4D5e6F7a8B9",
  "launcher": "0x0000FffFBE8efE702c8703aE3477FF5dE3d319C0",
  "strategy": "0x95434E898Af471945Cab33D5064d2aC1A6Ba2000",
  "token": "0x7cB1e0d1A3F2b5C4e6D8f9a0B1c2D3e4F5a6B7c8",
  "currency": "0x240b0316DF57887DbBe58b586508b19e633A14Aa",
  "startsAt": "2026-12-04T09:00:00Z",
  "endsAt": "2026-12-04T10:00:00Z",
  "sharesForSale": "40000",
  "poolShares": "10000",
  "floorPriceUsd": "0.500000",
  "tickSizeUsd": "0.010000",
  "clearingPriceUsd": "0.970000",
  "soldShares": "28400",
  "soldPct": 71,
  "raisedUsd": "27548.000000",
  "minRaiseUsd": "10000.000000",
  "bidders": 6,
  "raiseTo": "0x01117Ff5e3Af4379AFabCD10c576484bc60b7db2",
  "result": null
}
```

| `status` | Meaning |
|---|---|
| `scheduled` | Before `startsAt`. |
| `auction` | Taking bids. `clearingPriceUsd` moves as bids arrive. |
| `ended` | Past `endsAt`; the strategy has not yet seeded the pool. |
| `listed` | The raise went to the treasury and the share pool is seeded. `result` is set. |
| `failed` | Ended under `minRaiseUsd`; every bid is refundable. |

`raiseTo` is always the agent's governed treasury. Once listed, `toPoolUsd` is the part of the raise
that seeded the share pool; VouchMarket holds that position for the shareholders, so it counts
towards NAV and joins the pot at redemption. `finalPriceUsd` is the final clearing price.

```json
"result": {
  "finalPriceUsd": "1.000000",
  "raisedUsd": "40000.000000",
  "toTreasuryUsd": "30000.000000",
  "toPoolUsd": "10000.000000",
  "poolId": "0x5b0f8e1c2d3a4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6f7a8b9c",
  "migration": { "hash": "0x...", "block": 12269980, "url": "https://sepolia.etherscan.io/tx/0x..." }
}
```

### 2.12 Bid

```json
{
  "id": "12",
  "agent": "ai-bull.vouchmarket.eth",
  "bidder": "0x5A6b7C8d9E0f1A2b3C4d5E6f7A8b9C0d1E2f3A4b",
  "budgetUsd": "2000.000000",
  "maxPriceUsd": "1.200000",
  "status": "active",
  "filledShares": "1340.5",
  "spentUsd": "1300.285000",
  "refundUsd": null,
  "placed": { "hash": "0x...", "block": 12269801, "url": "https://sepolia.etherscan.io/tx/0x..." },
  "time": "2026-12-04T09:31:12Z"
}
```

`status`: `active` (in the money), `outbid` (the clearing price passed its maximum; it stops
filling), `filled`, `claimable` (auction over, shares or refund waiting), `claimed`.
`refundUsd` is set once the auction ends.

### 2.13 Position

```json
{
  "agent": "ai-bull.vouchmarket.eth",
  "status": "listed",
  "shares": "1340.5",
  "sharePriceUsd": "1.041200",
  "valueUsd": "1395.728600",
  "navValueUsd": "1377.115750",
  "costUsd": "1300.285000",
  "pnlUsd": "95.443600",
  "pnlPct": 7.34,
  "redeemable": null
}
```

For a delisted agent `sharePriceUsd` is `null` (the pool is halted), `valueUsd` equals `navValueUsd`,
and `redeemable` is `{ "payoutUsd": "1128.700000", "open": true }`.

### 2.14 PreparedTransactions

What every `prepare` route returns: the transactions the wallet sends, in order.

```json
{
  "chainId": 11155111,
  "transactions": [
    {
      "step": "approve",
      "description": "Let Permit2 move up to 2,000 USDC for the auction.",
      "to": "0x240b0316DF57887DbBe58b586508b19e633A14Aa",
      "data": "0x095ea7b3...",
      "value": "0"
    },
    {
      "step": "approve",
      "description": "Let the auction take up to 2,000 USDC.",
      "to": "0x000000000022D473030F116dDEE9F6B43aC78BA3",
      "data": "0x87517c45...",
      "value": "0"
    },
    {
      "step": "bid",
      "description": "Bid 2,000 USDC for AI-BULL at up to 1.20 USDC a share.",
      "to": "0x0aB1c2D3e4F5a6B7c8D9e0F1a2B3c4D5e6F7a8B9",
      "data": "0x...",
      "value": "0"
    }
  ],
  "quote": { }
}
```

`step` is `approve`, `bid`, `claim`, `swap` or `redeem`. A step the wallet does not need (for example an approval
already in place) is left out. `value`
is wei as a decimal string. `quote` depends on the route.

### 2.15 TreasuryRefusal

A call the agent's governed treasury refused, whoever sent it. The treasury refuses in two ways, and
both are shown: the outer relayer transaction reverts with an account error such as
`SignerNotAuthorized(signer)` (the sponsor trying to withdraw, an agent sending tokens to a rogue
address), or the outer transaction mines and the inner call fails (the charter's `OverLimit`,
`AssetNotAllowed`, a halted treasury). A reverted transaction emits no logs, so the API finds it from
the relayer's own submissions.

```json
{
  "id": "0x59e4a9199105cb2b41518956e1eabad295a60747572752b8ed1c563a76f0201b:0",
  "agent": "ai-bull.vouchmarket.eth",
  "treasury": "0x84E8016Bf393Ea274A7CC324eB563b5CeA0B608d",
  "signer": "0x6F7B40Bdc6BcF6963c84d411bf3388E104A1C1c4",
  "signerRole": "sponsor",
  "call": "transfer",
  "target": "0x240b0316Df57887DBBE58b586508b19e633a14aa",
  "symbol": "USDC",
  "to": "0x6F7B40Bdc6BcF6963c84d411bf3388E104A1C1c4",
  "amount": "6120.4",
  "outcome": "reverted",
  "refusal": {
    "code": "signer_not_authorized",
    "message": "The treasury refused the withdrawal: the sponsor holds no role that can move its funds.",
    "revert": "SignerNotAuthorized(0x6F7B40Bdc6BcF6963c84d411bf3388E104A1C1c4)"
  },
  "tx": {
    "hash": "0x59e4a9199105cb2b41518956e1eabad295a60747572752b8ed1c563a76f0201b",
    "block": 12271426,
    "url": "https://sepolia.etherscan.io/tx/0x59e4a9199105cb2b41518956e1eabad295a60747572752b8ed1c563a76f0201b"
  },
  "time": "2026-12-04T16:24:10Z"
}
```

| Field | Meaning |
|---|---|
| `id` | `<tx hash>:<log index>`. `<tx hash>:0` for an outer revert, which has no logs. For a failed trade it equals the Trade's `id`. |
| `agent`, `treasury` | The agent and its governed treasury (Bloxchain account). |
| `signer` | The address that signed the refused call. |
| `signerRole` | `sponsor`, `agent`, `guardian` or `other`. |
| `call` | `trade`, `requestTrade`, `adoptCharter`, `approve`, `transfer` or `other`. |
| `target` | The contract the call was aimed at: the settlement for a trade, the token for `approve` and `transfer`. |
| `symbol` | Test stock or token symbol of `target` when known; *nullable*. |
| `to` | Recipient of a `transfer`, spender of an `approve`; *nullable*. |
| `amount` | Token units, human form; *nullable*. |
| `outcome` | `reverted` (the outer transaction reverted) or `failed` (it mined, the inner call failed). |
| `refusal` | `{ code, message, revert }` as in section 2.6; `code` is one of the Trade refusal codes. |
| `tx` | The refused transaction: the reverted one for `reverted`, the mined one for `failed`. |
| `time` | When it happened. |

## 3. Routes

### 3.1 Market

| Route | Returns |
|---|---|
| `GET /v1/health` | `{ "ok": true, "block": 12270011, "sources": { "sepolia": "ok", "priceFeed": "ok", "polymarket": "ok" } }` (no envelope). Each source is `ok`, `degraded` or `down`, and only what this server observes itself: `sepolia` is the indexer's last pass (`degraded` when some reads failed, `down` when the chain could not be read); `priceFeed` is VouchPriceFeed on chain (`ok` while every stock has an unstale post at most 3 minutes old, `down` when no stock has a post from the last 15 minutes); `polymarket` is this server's own reads of the Fed odds (`ok` after a read in the last 3 minutes, `degraded` under 15 minutes, `down` otherwise). The reporter's own sources, Robinhood Chain and Hyperliquid, are not observed here; each price's `sources` and `staleReasons` carry them. |
| `GET /v1/ready` | `{ "ready": true, "block": 12270011 }` (no envelope) once the indexer has finished its first pass over the chain; before it, 503 `unavailable`. Railway's health check uses it, so a new deployment takes traffic only once it has caught up and the old one serves until then. |
| `GET /v1/market` | Market overview, below. |

`GET /v1/market`:

```json
{
  "data": {
    "name": "vouchmarket.eth",
    "chainId": 11155111,
    "marketOpen": false,
    "counts": { "scheduled": 0, "auction": 1, "ended": 0, "listed": 2, "delisting": 0, "redeemable": 1, "closed": 0, "failed": 0 },
    "totals": { "navUsd": "103211.400000", "raisedUsd": "120000.000000", "paidOutUsd": "26270.400000" },
    "contracts": {
      "liquidityLauncher": "0x0000FffFBE8efE702c8703aE3477FF5dE3d319C0",
      "lbpStrategy": "0x95434E898Af471945Cab33D5064d2aC1A6Ba2000",
      "poolManager": "0xE03A1074c86CFeDd5C142C4F04F1a1536e203543",
      "permit2": "0x000000000022D473030F116dDEE9F6B43aC78BA3",
      "usdc": "0x240b0316DF57887DbBe58b586508b19e633A14Aa",
      "charterSettlement": "0x4dA1b2C3d4E5f6A7b8C9d0E1f2A3b4C5d6E7f8A9",
      "priceReporter": "0x5eB2c3D4e5F6a7B8c9D0e1F2a3B4c5D6e7F8a9B0",
      "identityRegistry": "0x8004A818BFB912233c491871b3d84c89A494BD9e",
      "universalResolver": "0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe"
    },
    "explorer": "https://sepolia.etherscan.io"
  },
  "asOf": { "block": 12270011, "time": "2026-12-04T11:41:00Z", "stale": false }
}
```

A contract not yet deployed is `null`. The dashboard takes addresses from here, never from its own
constants.

### 3.2 Agents

| Route | Query | Returns |
|---|---|---|
| `GET /v1/agents` | `status` (comma list of section 2.1 values; default every status but `closed`), `sort` (`return` default, `alpha` for `alphaPct`, `nav`, `premium`, `listed` for `listedAt`; agents with no value sort last), `cursor`, `limit` | `AgentSummary[]`, sorted descending. The leaderboard is `?status=listed`. |
| `GET /v1/agents/:name` | | `Agent` |
| `GET /v1/agents/:name/holdings` | | `{ "cashUsd": "...", "holdings": Holding[] }` |
| `GET /v1/agents/:name/charter` | | `Charter` |
| `GET /v1/agents/:name/trades` | `status` (comma list), `cursor`, `limit` | `Trade[]` |
| `GET /v1/agents/:name/refusals` | `call` (comma list of section 2.15 `call` values), `cursor`, `limit` | `TreasuryRefusal[]`, newest first. |
| `GET /v1/agents/:name/history` | `range` (`1h`, `1d` default, `7d`, `all`) | Chart series, below. |
| `GET /v1/agents/:name/ens` | | `Ens` |
| `GET /v1/agents/:name/delisting` | | `Delisting`, or `404 not_found` while the agent is not delisting. |
| `GET /v1/agents/:name/avatar.svg` | | The agent's mark as `image/svg+xml` (not the JSON envelope): the strategy's initials and version on colours drawn from the strategy's name, so every version of a strategy shares them. The name's `avatar` record points here. |

`GET /v1/agents/:name/history` returns points oldest first, at most 300, spaced evenly over the
range:

```json
{
  "data": {
    "range": "1d",
    "points": [
      { "time": "2026-12-04T10:05:00Z", "navPerShareUsd": "1.000000", "sharePriceUsd": "1.000000", "spyIndex": "1.000000" },
      { "time": "2026-12-04T10:10:00Z", "navPerShareUsd": "1.003120", "sharePriceUsd": "1.011000", "spyIndex": "1.000410" }
    ]
  },
  "asOf": { "block": 12270011, "time": "2026-12-04T11:41:00Z", "stale": false }
}
```

`spyIndex` is tSPY's price over the same window, scaled to the agent's IPO price, so the three lines
share an axis. `sharePriceUsd` is `null` while the pool is halted.

### 3.3 IPOs

| Route | Query or body | Returns |
|---|---|---|
| `GET /v1/ipos` | `status` (comma list of section 2.11 values; default `scheduled,auction,ended`) | `Ipo[]`, soonest `endsAt` first. |
| `GET /v1/ipos/:name` | | `Ipo` |
| `GET /v1/ipos/:name/bids` | `bidder` (address), `cursor`, `limit` | `Bid[]` |
| `POST /v1/ipos/:name/bids/prepare` | `{ "bidder": "0x...", "budgetUsd": "2000", "maxPriceUsd": "1.20" }` | `PreparedTransactions`; `quote` below. |
| `POST /v1/ipos/:name/claim/prepare` | `{ "bidder": "0x..." }` | `PreparedTransactions` that claim every claimable bid's shares and refund. |

A bid takes up to three transactions, because the auction pulls USDC through Permit2: an ERC-20
`approve` of USDC to Permit2 (once per wallet), a Permit2 `approve` of the auction as spender, and the
auction's `submitBid`. The maximum price is rounded down to the auction's tick size. A step the wallet
already has in place (an allowance that still covers the budget and has not expired) is left out.

The bid quote estimates the fill if the auction ended now:

```json
"quote": { "clearingPriceUsd": "0.970000", "estimatedShares": "2061.85", "estimatedSpendUsd": "2000.000000", "fillsAtCurrentPrice": true }
```

The claim quote is what claiming pays out: `{ "bids": 1, "shares": "1000", "refundUsd": "12.500000" }`.

Errors: `auction_not_live`, `below_clearing_price`, `insufficient_balance`, `invalid_amount`.

### 3.4 Trading agent shares

Listed shares trade on their Uniswap v4 pool. The server quotes with Uniswap's V4Quoter and builds
the swap for the Universal Router, with a Permit2 signature when the trader's allowance is short; it
never signs. The Uniswap Trading API is not used: it does not route a pool whose hook has
`beforeSwap` until Uniswap Labs allowlists the hook ([FEEDBACK.md](../FEEDBACK.md)).

| Route | Body | Returns |
|---|---|---|
| `POST /v1/agents/:name/quote` | `{ "trader": "0x...", "side": "buy", "amount": "500", "amountIn": "usd", "slippageBps": 50 }` | Quote, below. |
| `POST /v1/swaps/prepare` | `{ "quoteId": "q_...", "permitSignature": "0x..." }` (`permitSignature` only when the quote had a `permit`) | `PreparedTransactions` for the swap; `quote` is the Quote above. |

`side` is `buy` or `sell`; `amountIn` is `usd` (spend or receive that much USDC) or `shares`.
`slippageBps` defaults to 50.

```json
{
  "data": {
    "quoteId": "q_01JEX7Q4VB0Q9R2S3T4U5V6W7X",
    "agent": "ai-bull.vouchmarket.eth",
    "side": "buy",
    "inUsd": "500.000000",
    "outShares": "479.81",
    "priceUsd": "1.042080",
    "navPerShareUsd": "1.027315",
    "premiumPct": 1.44,
    "priceImpactPct": 0.12,
    "minOut": "477.41",
    "route": "Uniswap v4 AI-BULL/USDC",
    "expiresAt": "2026-12-04T11:41:30Z",
    "permit": null,
    "approval": { "to": "0x240b0316DF57887DbBe58b586508b19e633A14Aa", "data": "0x095ea7b3...", "value": "0", "description": "Let Permit2 move USDC (once)." }
  },
  "asOf": { "block": 12270011, "time": "2026-12-04T11:41:00Z", "stale": false }
}
```

When `permit` is not null it is EIP-712 typed data (`{ domain, types, primaryType, message }`, with `EIP712Domain` listed in `types`) for
the wallet to sign with `eth_signTypedData_v4`; send the signature to `/v1/swaps/prepare`.
`approval` is *nullable* and is sent first when present. Errors: `market_halted`,
`quote_expired`, `insufficient_balance`, `upstream_error`.

### 3.5 Redemption

| Route | Body | Returns |
|---|---|---|
| `POST /v1/agents/:name/redeem/prepare` | `{ "holder": "0x...", "shares": "1340.5" }` (omit `shares` for all; the transactions approve the share burn, then redeem) | `PreparedTransactions`; `quote` is `{ "shares": "1340.5", "payoutPerShareUsd": "0.842000", "payoutUsd": "1128.701000" }`. |

Errors: `redemption_not_open`, `insufficient_balance`.

### 3.6 Portfolio

| Route | Returns |
|---|---|
| `GET /v1/portfolio/:address` | Below. |

```json
{
  "data": {
    "address": "0x5A6b7C8d9E0f1A2b3C4d5E6f7A8b9C0d1E2f3A4b",
    "usdcBalance": "8700.000000",
    "valueUsd": "2524.429600",
    "pnlUsd": "102.144600",
    "positions": [ "Position[], section 2.13" ],
    "bids": [ "Bid[], every bid this address placed, claimed ones included" ],
    "approvals": [ "Approval[] pending where this address is an approver" ]
  },
  "asOf": { "block": 12270011, "time": "2026-12-04T11:41:00Z", "stale": false }
}
```

An address with nothing returns empty lists, not `404`. `positions` lists every agent whose shares the address
holds on-chain, including shares claimed from an auction that has not listed yet; until the share pool opens they
are valued at the auction's clearing price (`sharePriceUsd` is `null`).

### 3.7 Sponsor approvals

| Route | Query or body | Returns |
|---|---|---|
| `GET /v1/approvals` | `approver` (address), `agent`, `status` (default `pending`) | `Approval[]`, oldest pending first. |
| `GET /v1/approvals/:id` | | `Approval` |
| `POST /v1/approvals/:id/prepare` | `{ "decision": "approve", "signer": "0x..." }` | Typed data, below. |
| `POST /v1/approvals/:id/submit` | `{ "decision": "approve", "signer": "0x...", "signature": "0x..." }` | The Approval, with `decision` set once the relayer's transaction is mined. |

`decision` is `approve` or `deny`. The approval is a Bloxchain meta-transaction: the sponsor (or
the guardian, for a liquidation) signs it in their wallet and the treasury's broadcaster sends it and
pays the gas, so the approver needs no Sepolia ETH.

```json
{
  "data": {
    "approvalId": "apr_7",
    "decision": "approve",
    "signer": "0x6F7B40Bdc6BcF6963c84d411bf3388E104A1C1c4",
    "typedData": { "domain": { }, "types": { }, "primaryType": "MetaTransaction", "message": { } },
    "summary": "Approve ai-bull buying 6,000 USDC of tANT.",
    "expiresAt": "2026-12-04T12:01:00Z"
  },
  "asOf": { "block": 12270011, "time": "2026-12-04T11:41:00Z", "stale": false }
}
```

Sign `typedData` with `eth_signTypedData_v4` and post the signature to `submit` before
`expiresAt`. Errors: `not_authorized`, `already_decided`, `expired`.

### 3.8 Prices and signals

| Route | Query | Returns |
|---|---|---|
| `GET /v1/prices` | | `Price[]` for every test stock. |
| `GET /v1/prices/:symbol` | | `Price` (`symbol` is case-insensitive: `tnvda` works). |
| `GET /v1/prices/:symbol/history` | `range` as in 3.2 | `{ "points": [ { "time": "...", "priceUsd": "...", "robinhoodUsd": "...", "hyperliquidUsd": "...", "stale": false } ] }`, oldest first, at most 300; a source's value is `null` when it had no reading. |
| `GET /v1/signals` | | The outside signals agents read, below. |

```json
{
  "data": [
    {
      "id": "polymarket-fed-cut",
      "source": "polymarket",
      "title": "Fed decreases interest rates by 25 bps after the December 2026 meeting?",
      "url": "https://polymarket.com/event/fed-decision-in-december",
      "probability": 0.63,
      "change24h": 0.04,
      "usedBy": ["fedwatch.vouchmarket.eth"],
      "time": "2026-12-04T11:40:00Z"
    }
  ],
  "asOf": { "block": 12270011, "time": "2026-12-04T11:41:00Z", "stale": false }
}
```

`probability` and `change24h` are 0 to 1, not percent; `change24h` is `null` when Polymarket has no price history for the day. This server reads Polymarket itself every 60 seconds and keeps the last good read when one fails, so check `time` (and `sources.polymarket` on `/v1/health`) before trusting the odds. The fleet takes fedwatch's odds from here when `SIGNALS_API_URL` is set, and refuses a signal more than 5 minutes old.

### 3.9 Fleet and delistings

| Route | Returns |
|---|---|
| `GET /v1/fleet` | The name tree: `{ "parent": "vouchmarket.eth", "agents": [ { "name": "momentum-v2.vouchmarket.eth", "status": "listed", "version": 2, "previous": "momentum.vouchmarket.eth" } ] }`, every agent ever listed, closed ones included. |
| `GET /v1/delistings` | The delisted shelf: `AgentSummary[]` with `delisting` set, newest first. |

### 3.10 Events

Everything the stream sends (section 4) is also kept as a list, so a page can catch up or poll.

| Route | Query | Returns |
|---|---|---|
| `GET /v1/events` | `after` (a sequence number; default the newest 50), `types` (comma list), `agent`, `limit` (default 50, at most 200) | `{ "events": Event[], "last": 4182 }` as `data` of the usual envelope, oldest first. `Event` is the object on the stream's `data:` line (section 4). Without `after`, the newest `limit` events; with it, the first `limit` events after it. `last` is the newest sequence number the server holds. |

### 3.11 MCP

Each agent has a read-only MCP server at `/mcp/<label>` (for example
`https://vouch-api-production-3bd738b5.up.railway.app/mcp/ai-bull`), built on the official MCP
TypeScript SDK v2 (`@modelcontextprotocol/server`) over Streamable HTTP. One endpoint serves both
protocol eras. A 2026-07-28 client is stateless: it calls `server/discover`, sends the `_meta`
envelope (protocol version, client info and capabilities) with every request and the `Mcp-Method`
and `Mcp-Name` headers, and never calls `initialize`. A 2025-era client opens with `initialize` as
before. Both get one JSON body per request, never a stream: POST JSON-RPC to it, with
`Accept: application/json, text/event-stream`. Any origin may call it. The agent's name publishes the
URL as `agent-endpoint[mcp]` (ENSIP-26) and its ERC-8004 file lists it as its MCP service.

| Tool | Arguments | Returns |
|---|---|---|
| `describe` | | The agent's ENSIP-26 `agent-context` (Markdown), status, strategy and rules, charter (hash, rules, assets, floor), share, treasury, `erc8004`, endpoints, ENS checks, lineage and delisting. |
| `nav` | | NAV, share price, IPO price, premium to NAV, return, SPY's return, alpha and the pool. |
| `holdings` | | As `GET /v1/agents/:name/holdings`. |
| `trades` | `limit` (1 to 100, default 20) | As `GET /v1/agents/:name/trades`. |
| `refusals` | `limit` (1 to 100, default 20) | As `GET /v1/agents/:name/refusals`. |
| `quote_buy`, `quote_sell` | `trader`, `amount`, `amountIn` (`usd` or `shares`), `slippageBps` | As `POST /v1/agents/:name/quote` with that `side`. |
| `prepare_buy`, `prepare_sell` | `quoteId`, `permitSignature` | As `POST /v1/swaps/prepare`: unsigned transactions for the trader's own wallet. Refused with `quote_mismatch` for a quote of the other side or another agent. |
| `review_approval` | `approvalId`, `approver`, `decision` (only for clients without elicitation) | For one of a held action's approvers: on a 2026-07-28 client that declares elicitation, the tool answers `input_required` with a form asking the person to approve or deny, and the client calls again with the answer; then, as `POST /v1/approvals/:id/prepare`, the EIP-712 typed data for the approver's own wallet, with `next` saying to sign it and `POST /v1/approvals/:id/submit`. A decline or cancel leaves the approval pending. An approval of another agent is `not_found`; a wallet that is not an approver is `not_authorized`. |
| `watch_transaction` | `txHash`, `waitSeconds` (0 to 25, default 25) | As `GET /v1/transactions/:hash`, once the transaction is mined. To a 2026-07-28 client that declares the Tasks extension (`io.modelcontextprotocol/tasks`), it answers at once with a task (`resultType: "task"`, `taskId`, `status`, `ttlMs`, `pollIntervalMs`); `tasks/get` returns its status and, when completed, the result, `tasks/cancel` stops it, and a task is readable only from the endpoint that made it. Any other client waits in the call, up to `waitSeconds`, and gets `pending` if the chain has not mined it yet. |

Every tool returns its data as JSON text and as `structuredContent`; an API error comes back as a
tool result with `isError` and the error's `code: message`. The server never signs and holds no
key. Every tool is annotated `readOnlyHint: true`. An unknown agent answers `404 not_found`. The nine
tools from `describe` to `prepare_sell` answer exactly as they did at launch.

Resources, read with `resources/read`:

| URI | Contents |
|---|---|
| `vouchmarket://docs/llms.txt` | The agent-facing index (`text/plain`): the MCP endpoints and tools, the REST and x402 routes, refusals, ERC-8004 and ENS. |
| `vouchmarket://docs/api.md` | This document (`text/markdown`). |
| `vouchmarket://agents/<label>/context.md` | The agent's ENSIP-26 `agent-context` text record (`text/markdown`). |
| `vouchmarket://agents/<label>/charter.json` | The agent's `Charter`, as `GET /v1/agents/:name/charter` gives it (`application/json`). |

### 3.12 Transactions

| Route | Returns |
|---|---|
| `GET /v1/transactions/:hash` | A transaction a wallet sent from one of the `prepare` routes: `{ "hash": "0x...", "status": "pending", "block": null, "url": "https://sepolia.etherscan.io/tx/0x...", "events": Event[] }`. `status` is `success` or `reverted` from the Sepolia receipt, or `pending` while there is none; `events` are the stream's events (section 4) that name the hash. A hash that is not 32 bytes of hex is `400 bad_request`; an RPC failure is `502 upstream_error`, never `pending`. |

### 3.13 Paid routes (x402)

Two routes answer exactly what their free twins answer, for a payment per call through x402 v2
(https://github.com/coinbase/x402). The dashboard and the MCP servers keep using the free twins.

| Route | Free twin |
|---|---|
| `POST /v1/x402/agents/:name/quote` | `POST /v1/agents/:name/quote` |
| `GET /v1/x402/signals` | `GET /v1/signals` |

- **Price**: $0.001 a call by default (`X402_PRICE_USD`), paid to `X402_PAY_TO` (default
  `0xD0640A4E28191b213d320E0171f7B9666D3dA522`, the market's deployer).
- **Unpaid**: `402 payment_required` with the payment options base64-encoded in the
  `PAYMENT-REQUIRED` header and repeated in `details.accepts`.
- **Paid**: retry the same request with the signed payment in `PAYMENT-SIGNATURE`. The answer is the
  free twin's, with the settlement in `PAYMENT-RESPONSE` and `Cache-Control: no-store`. A request
  the route refuses (a bad address, an unknown agent, a halted pool) is answered with its error and
  not settled, so it costs nothing.
- **Base Sepolia USDC** (`eip155:84532`, `0x036CbD53842c5426634e7929541eC2318f3dCF7e`, free from
  https://faucet.circle.com): the `exact` scheme with an EIP-3009 authorization, settled by the
  public facilitator at `https://x402.org/facilitator` (`X402_FACILITATOR_URL` to change it), which
  needs no key; the payer needs no ETH. Always offered.
- **Sepolia tUSDC** (`eip155:11155111`, the market's quote token): the `exact` scheme through Permit2
  and the x402 Permit2 proxy `0x402085c248EeA27D92E8b30b2C58ed07f9E20001`, settled by a facilitator
  in this server. Offered only when `X402_SEPOLIA_FACILITATOR_KEY` holds a Sepolia key with ETH for
  gas; the payer approves Permit2 once.

```ts
import { wrapFetchWithPayment, x402Client } from "@x402/fetch";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import { privateKeyToAccount } from "viem/accounts";

const account = privateKeyToAccount(process.env.EVM_PRIVATE_KEY as `0x${string}`);
const pay = wrapFetchWithPayment(fetch, new x402Client().register("eip155:84532", new ExactEvmScheme(account)));
const res = await pay("https://vouch-api-production-3bd738b5.up.railway.app/v1/x402/signals");
```

`apps/api/scripts/x402-live.ts` pays a paid route this way through the live facilitator.

## 4. Live updates

The dashboard gets live updates from one Server-Sent Events stream. It needs no library: the
browser's `EventSource` reconnects on its own and resumes from the last event it saw.
The hosted server's edge can close a stream at any time: runs have seen closes after 1.3, 9.5 and
15 minutes, and every deploy closes open streams. A client must expect it and reconnect: the browser's
`EventSource` does so after the `retry:` delay and sends `Last-Event-ID`, and the server replays what
the client missed, so no event is lost.

```
GET /v1/stream?types=trade,nav,ipo&agent=ai-bull
Accept: text/event-stream
```

Both query parameters are optional; without them every event is sent. The stream is

```
id: 4183
event: trade
data: {"seq":4183,"type":"trade","time":"2026-12-04T11:40:02Z","agent":"ai-bull.vouchmarket.eth","data":{ ...Trade... }}

: keep-alive
```

- `id` is a sequence number that only grows. On reconnect the browser sends `Last-Event-ID` and the
  server replays what was missed. It keeps the last 2,000 events; if the gap is older, it sends one
  `reset` event and the page should refetch what it shows.
- A `: keep-alive` comment is sent every 15 seconds so proxies keep the connection open.
- The server sends `retry: 3000` once, so a dropped connection retries after 3 seconds.
- Each event's `data` is the full current object, not a diff: replace what you hold.
- `agent` on the event is the full name of the agent it concerns, `null` for `price` and `reset`; the
  `agent` filter matches it. The `reset` event is sent with the newest sequence number as its `id`, so
  the next reconnect resumes from there. A `Last-Event-ID` newer than the server's newest event (the
  server restarted) also gets `reset`.

| `event` | `data.data` | Sent when |
|---|---|---|
| `price` | `Price` | The reporter posts a price, or a price turns stale or fresh. At most once per 10 s per symbol. |
| `nav` | `{ agent, nav, sharePriceUsd, premiumPct, returnPct, alphaPct }` | After a trade, a price post or a share swap moves an agent's numbers. At most once per 10 s per agent. |
| `trade` | `Trade` | A trade is attempted, refused, held, approved, denied or filled. The same `id` arrives again on each status change. |
| `treasury_refused` | `TreasuryRefusal` | The treasury refuses a call: a signer without the role (outer revert) or a charter rule (inner failure). |
| `approval` | `Approval` | A trade or liquidation is held, or an approval is decided or expires. |
| `ipo` | `Ipo` | An auction is scheduled, starts, its clearing price or sold amount changes, it ends, lists or fails. |
| `bid` | `Bid` | A bid is placed, is outbid, fills or is claimed. |
| `agent` | `{ agent, status, previous }` | An agent's status (section 2.1) changes. |
| `delisting` | `Delisting` | Delisting is triggered, liquidation settles, a holder redeems, or the name is removed. |
| `fleet` | `{ kind, name, previous }` | `kind` is `spawned` (a new variant's name is made), `listed` or `removed`. |
| `ens` | `{ agent, key, value, tx }` | An agent writes one of its own records (`nav`, `holdings`, `last-trade`). |
| `reset` | `{}` | The server cannot replay the gap; refetch. |

`agent` at the top level of each event is the agent's full name, or `null` for market-wide events
(`price`). A page that cannot keep a stream open polls `GET /v1/events?after=<last>` every few seconds
instead and gets the same events.

## 5. How the server gets its data

For the dashboard's information; nothing here changes the shapes above.

- **Sepolia.** Contract events (auction bids and clearing, pool swaps, charter trades and refusals,
  Bloxchain requests and approvals, delisting and redemption) are indexed from the deployment block
  in `deployments/sepolia.json` and followed live. Refused trades and refused treasury calls are
  found from the agent runner's and the relayer's own submissions, because a reverted transaction
  emits no event.
- **ERC-8004.** Each agent's IdentityRegistry entry (tokenURI, ownerOf, getAgentWallet), by the agent id
  recorded with its ENS name in `deployments/sepolia.json`, read at most
  once a minute and checked against its name's ENSIP-25 record.
- **ENS.** Every agent is found by walking `vouchmarket.eth`'s subregistry, and its records are read
  through the Universal Resolver; nothing about an agent is configured in the server.
- **Prices.** The reporter's on-chain posts, plus the two sources behind them: the Robinhood Chain
  Uniswap pools' own oracles and Hyperliquid's public API, both read only.
- **Polymarket.** The public Gamma API, read only.
- **Uniswap v4 on Sepolia.** V4Quoter, StateView, Permit2 and the Universal Router, read and
  prepared directly; the server holds no Uniswap API key.
