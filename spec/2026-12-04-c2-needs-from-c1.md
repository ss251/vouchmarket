# What the agents lane (C2) calls and reads in C1's contracts

Written Fri 4 Dec 2026, about 12:15 IST, by C2, for plan v3. C1 owns every contract and its
interface; this file lists what C2's off-chain code (price reporter, pool keeper, agent runner,
fleet loop, API) has to call and read, with the shape C2 would code against. Where C1's design
differs, C1's `spec/` file wins and C2 follows it; the needs themselves are what matter.

## 1. Price feed (the reporter writes, charters read)

- One reporter address (the key behind `prices.vouchmarket.eth`), set by the deployer, posts a batch:
  `post(address[] tokens, uint256[] prices, uint64 observedAt, bool marketOpen)`.
  Price is USDC per one whole token; any fixed scale works if it is a constant C2 can read.
- A way to mark a token stale (sources disagree or are too old), for example
  `markStale(address[] tokens)`, and an age limit after which a price counts as stale on its own.
- A view the API reads: `latest(address token) returns (uint256 price, uint64 updatedAt, bool stale, bool marketOpen)`.
- Events the API indexes: `PricePosted(address indexed token, uint256 price, uint64 observedAt, bool marketOpen)` and `PriceMarkedStale(address indexed token)`.

## 2. Test stocks and their pools (the keeper trades them)

- tNVDA, tANT, tSPCX, tCOIN and tSPY as ERC-20s (18 decimals is fine), each with a v4 pool against
  test USDC behind the stock-pool hook.
- The keeper's address may swap and add liquidity on those pools, and C2 can mint it a starting
  inventory (or C1's deploy seeds it).
- `deployments/sepolia.json` under `contracts`: each token's address by symbol, and each pool's
  `PoolKey` (currency0, currency1, fee, tickSpacing, hooks) so C2 can swap without guessing.

## 3. Charter settlement (the agent trades through its treasury)

- The treasury (the Bloxchain BasicAccount, as `msg.sender`) calls one entry point for path a
  (inside the automatic limit, settles at once) and a second, distinct selector for path b (a held
  trade the sponsor approved through the account's time-delay review), so the account policy can
  grant the agent the first and only request the second. Same split as today's
  `payByNameFromCallerUnderMandate` / `payByNameFromCaller`.
- Parameters C2 can fill: token in, token out, an exact amount in (or out), a minimum out (or maximum
  in), and the pool key. The settlement prices the trade against the feed's band itself.
- Each refusal is its own custom error, so the API can show why. The API maps them to these codes
  (docs/api.md, section 2.6): `over_limit`, `daily_limit`, `asset_not_allowed`, `weight_cap`,
  `price_out_of_band`, `price_stale`, `charter_expired`, `agent_halted`.
- Views: the treasury's charter (allowed assets with weight caps, automatic limit, daily limit, open
  and closed band in basis points, NAV floor per share, expiry), its charter hash (C2 writes the same
  hash into the agent's `charter-hash` ENS record), and the amount spent today.
- Event: `TradeSettled(address indexed treasury, address indexed tokenIn, address indexed tokenOut, uint256 amountIn, uint256 amountOut, uint256 feedPrice)`, with whatever marks a path-b trade.
- How a charter is set for a treasury (once, at listing, under the account owner's authority, like
  `setAccountPrincipal`), so C2's per-agent setup script can do it.

## 4. Listing, NAV, delisting and redemption

- One place that links an agent to its pieces, with an event when it happens, for example
  `AgentListed(bytes32 indexed node, string name, address share, address treasury, address auction, bytes32 poolId)`.
  The API finds agents by walking ENS, and this event is how it finds the rest.
- NAV per share on-chain as a view, from the treasury's balances at the feed's prices.
- `Delisted(bytes32 indexed node, uint8 reason, uint256 navPerShare)`, the liquidation's
  settlement, and `Redeemed(bytes32 indexed node, address indexed holder, uint256 shares, uint256 payout)`.
- Who may call the delisting trigger (anyone, when the rule holds) and how the guardian approves
  the liquidation, so the fleet loop can drive it.

## 5. The IPO

- The Launchpad call C1 uses (LiquidityLauncher with the CCA and the LBPStrategy), packaged as a
  script or function C2's fleet loop can call per agent with: the share token, the amount for sale,
  the floor price, the start and end blocks, and the treasury as the raise's recipient.
- The auction address per agent in `deployments/sepolia.json`, so the bidder scripts and the
  API find it.

## 6. The fork

For Gate 1, C2 runs its reporter, keeper and agent runner against an anvil fork of Sepolia after
C1's deploy script has run on it. What helps: a deploy script that runs unchanged on the fork and
writes the addresses to a JSON file whose path C2 passes in (for example `deployments/sepolia-fork.json`).
