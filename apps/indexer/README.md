# vouch-indexer

A [Ponder](https://ponder.sh) indexer for VouchMarket's Sepolia contracts. It replaces the API's own
eth_getLogs loop as the source of chain history: the API (`apps/api`) reads Ponder's tables from
Postgres and keeps serving the same REST, stream and MCP contract, so no client changes.

## What it indexes

Every source the API's indexer used to scan, from the same start block (`INDEXER_START_BLOCK`, else the
lowest block of `deployments/sepolia.json`):

| Ponder source | Address | Events |
| --- | --- | --- |
| `VouchMarket` | `market.VouchMarket` | AgentListed, Delisted, RedemptionOpened, Redeemed |
| `CharterSettlement` | `market.CharterSettlement` | TradeSettled, TradeHeld, HeldTradeApproved, TradeCancelled, Liquidated |
| `VouchPriceFeed` | `market.VouchPriceFeed` | PricePosted, PriceMarkedStale |
| `Auction` | each listing's auction, found from AgentListed | BidSubmitted, BidExited, TokensClaimed |
| `PoolManager` | `market.PoolManager` | Initialize, kept only for pools paired with tUSDC (a share pool's migration); Swap, as a trigger for the NAV history only |
| `Registry` | the ENSv2 registries holding the agents' names | LabelUnregistered |
| `Treasury`, `ListedTreasury` (accounts) | the governed lane's treasuries, and each listing's treasury | every transaction sent to them, reverted ones included |

The event ABIs are the API's own (`apps/api/src/abi.ts`), so the two cannot drift.

## Tables (`ponder.schema.ts`)

- **`chain_log`**: one row per log, kept raw (topics and data) with its block time and sender. The API
  decodes it with the same viem call eth_getLogs gave it, so the indexer's domain logic sees byte-identical input.
- **`treasury_call`**: every transaction sent to a treasury, with its status and, for a reverted one, the
  revert data of the call replayed on the block before (what explains a refusal).
- **`receipt`**: the receipts of treasury calls and share-pool migrations.
- **`share_listing`**: each listing's share and pool id from AgentListed, with the block its pool was initialized.
- **`nav_sample`**: the NAV history since listing (below).
- **`feed_call`**: every transaction that logged a price feed event, with its input. The reporter appends what it
  read for each token after the call's arguments, and the API serves those readings as each price's sources.

## NAV history

The API's `/v1/agents/:name/history` used to come from samples it took of its own head each pass and kept in
memory, so every restart emptied "since listing". The indexer rebuilds it from the chain instead: at every
block where a live listing's NAV, share price or SPY index can change (a feed post, a settlement event, a
market event, a successful call to a treasury, the pool's initialization, or a Uniswap v4 swap in a live
share pool), it reads, in one Multicall3 call at that block, each live listing's `navPerShare` from the market,
its share pool's slot0 through the StateView, and tSPY's feed price (`src/nav.ts`), and stores them in
`nav_sample`. The backfill starts at each listing's own migration block, and the rows outlive any restart of
either service. With `INDEXER_SOURCE=ponder` the API makes each point from those rows with the same formulas
and the same rule for dropping an unchanged point as its live sampler, and keeps every point since listing.
`apps/api/scripts/history-check.ts --against <API origin>` checks that history against a running API's
in-memory one. A token sent to a treasury by a plain transfer, which no indexed event marks, shows at the
next sampled block (a feed post comes about once a minute).

Ponder's `/graphql` and `/sql/*` serve them read-only; `/health`, `/ready` and `/status` are Ponder's own.

## How the API reads it

`INDEXER_SOURCE=ponder` makes the API build its chain from `apps/api/src/ponder.ts`: logs, treasury calls,
receipts, replays and block times come from these tables, and its head is the newest block Ponder has
indexed, so a pass never reads past what the tables hold. Contract reads (NAV, balances, charters, pool
prices) and ENS records still go to `RPC_URL` at the head, as before. A pass fails, and the served data is
marked stale, while Ponder has indexed nothing or trails the chain by more than `PONDER_MAX_LAG_BLOCKS` (25).

| API variable | Meaning |
| --- | --- |
| `INDEXER_SOURCE` | `rpc` (default: eth_getLogs and block reads) or `ponder` |
| `PONDER_DATABASE_URL` | The indexer's Postgres |
| `PONDER_SCHEMA` | The views schema the indexer publishes, `vouch` by default |
| `PONDER_MAX_LAG_BLOCKS` | Blocks Ponder may trail the chain before a pass fails, 25 by default |

## Running it

```sh
docker run -d --name vouch-pg -e POSTGRES_PASSWORD=vouch -e POSTGRES_USER=vouch -p 127.0.0.1:5433:5432 -v vouch-pg:/var/lib/postgresql/data postgres:17
cd apps/indexer
DATABASE_URL=postgres://vouch:vouch@127.0.0.1:5433/vouch ALCHEMY_API_KEY=... \
  bun --bun ponder start --schema vouch_local --views-schema vouch
```

| Indexer variable | Meaning |
| --- | --- |
| `DATABASE_URL` | Postgres (Ponder falls back to an embedded PGlite without it) |
| `ALCHEMY_API_KEY` | Adds `https://eth-sepolia.g.alchemy.com/v2/<key>` after the public nodes; never logged |
| `PONDER_ALCHEMY_RPS` | Requests a second sent to Alchemy, 10 by default |
| `PONDER_RPC_URLS` | The RPCs tried before Alchemy, comma separated, in order, each capped at 10 requests a second; by default Tenderly's public gateway, then the Ethereum Foundation's `rpc.sepolia.ethpandaops.io` |
| `PONDER_ALCHEMY_FIRST` | `1` tries Alchemy before the others; `0` (default) after them |
| `PONDER_POLLING_INTERVAL_MS` | How often Ponder checks for a new block, 6,000 by default (half a Sepolia block) |
| `PONDER_GETLOGS_BLOCK_RANGE` | Caps eth_getLogs spans; Ponder otherwise learns the provider's cap from its errors |
| `DEPLOYMENTS_FILE`, `INDEXER_START_BLOCK` | The same as the API's |

Then point the API at it: `INDEXER_SOURCE=ponder PONDER_DATABASE_URL=postgres://vouch:vouch@127.0.0.1:5433/vouch RPC_URL=... bun apps/api/src/main.ts`.

**Restarts.** `ponder start` on the same schema resumes from its last checkpoint (crash recovery), and
Ponder's RPC cache (`ponder_rpc_cache_1`) means a fresh schema re-indexes from Postgres rather than the RPC.
An API restart rebuilds its view from the tables in seconds, with no eth_getLogs and no block reads.

**RPC budget.** The Alchemy key is on the free tier (30M compute units a month, eth_getLogs spans of at most
10 blocks, 429s on bursts) and shared with the API's last-resort fallback and the signers (about 12M CU a
month, `deploy/railway/README.md`). Following the chain costs Ponder, measured over 580 s of live indexing on
5 Dec: about 14,450 eth_getBlockByNumber (20 CU), 2,235 eth_getLogs (60 CU) and 6,110 eth_getBlockReceipts
(20 CU, and 500 throughput CU each) a day, about 545,000 CU a day or 16M a month. From Alchemy alone that is over
half the month's allowance, so the indexer tries the public nodes first and Alchemy last
(`PONDER_ALCHEMY_FIRST=1` reverses that), as the API's `RPC_URL` does.

Every endpoint has its own cap on requests in any rolling second: 10 for each public node and 10 for Alchemy
(`PONDER_ALCHEMY_RPS`). Each request goes to the first endpoint, in order, with a free slot, so Alchemy takes
only a backfill's overflow beyond the public nodes' 20 a second, and whatever they throttle, fail or time out.
When every endpoint is at its cap the request waits for a slot; when every endpoint failed it transiently, the
whole list is tried again after 1, 2, 4 and 8 seconds, never hot; a provider's error counts as throttling
whether it arrives as HTTP 429 or as a JSON-RPC -32005 that viem wraps. An eth_getLogs span one endpoint refuses
(Alchemy's free tier takes at most 10 blocks) moves on to the next, and goes back to Ponder, which splits it,
only when every endpoint refuses; a revert goes straight back. Ponder polls for a new block every 6 s instead of
its default 1 s, which would alone cost 86,400 block reads a day.

**Reverted calls.** Ponder 0.18.9 stores reverted transactions in its sync store but drops them when it builds
account events, and a reverted call to a treasury is exactly a refusal the API reports. `patches/ponder@0.18.9.patch`
(registered in the root `package.json`, applied by `bun install`) removes that one check, and
`test/indexer.test.ts` runs Ponder's own event builder on a reverted call and checks the patch is registered
for the installed version, so it fails if an upgrade drops the patch. Upgrading Ponder means re-making the
patch for the new version (`bun patch ponder`).

## Parity

`apps/api/scripts/ponder-parity.ts` builds the store twice at one pinned block, from eth_getLogs and from
these tables, serves both through the real server and diffs every GET endpoint:

```sh
PARITY_RPC_URL=<archive-capable Sepolia RPC> PONDER_DATABASE_URL=postgres://... PONDER_SCHEMA=vouch \
  bun apps/api/scripts/ponder-parity.ts --out parity-out
```

It writes `parity-out/parity.md` and both sides' responses, and exits 1 on any difference.
