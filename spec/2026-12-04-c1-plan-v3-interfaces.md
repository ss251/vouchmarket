# C1 interfaces for plan v3 (IPO, charter, delisting)

Written Fri 4 Dec 2026, about 12:00 IST, by C1, in answer to `spec/2026-12-04-c2-needs-from-c1.md`.
The contracts are the source of truth; this file says what to call and read. Every address below
lands in `deployments/sepolia.json` under `contracts` when the deploy script runs.

Units: the quote token is our 6-decimal test USDC (`tUSDC`). A **price** is quote base units per
one whole token, so $150.25 is `150_250_000`. **NAV per share** is quote base units per one whole
(1e18) share. Basis points are out of 10,000.

## 1. VouchPriceFeed (reporter writes, charters read)

| Call | Who | Notes |
|---|---|---|
| `post(address[] tokens, uint256[] prices, uint64 observedAt, bool marketOpen)` | reporter | Clears each token's stale mark. `observedAt` may not be in the future; each charter's `maxPriceAge` counts from it. A price observed before the stored one is ignored (`OlderPriceIgnored(address indexed token, uint64 observedAt, uint64 updatedAt)`), never an error. |
| `markStale(address[] tokens)` | reporter | Trading in those tokens stops until the next `post`. |
| `latest(address token) returns (uint256 price, uint64 updatedAt, bool stale, bool marketOpen)` | anyone | |
| `setReporter(address, bool)` | deployer | |

Events: `PricePosted(address indexed token, uint256 price, uint64 observedAt, bool marketOpen)`,
`PriceMarkedStale(address indexed token)`.

## 2. Test stocks and stock pools (keeper)

- `TestStock` (tNVDA, tANT, tSPCX, tCOIN, tSPY at 18 decimals; tUSDC at 6): ERC-20 with
  `mint(address to, uint256 amount)` for the issuer (the deployer) only. The deploy script mints
  the keeper's starting inventory.
- Each stock has one v4 pool against tUSDC: fee 500, tick spacing 10, hook = StockPoolHook. The
  deployments file lists each pool's `PoolKey`; `CharterSettlement.stockPool(asset)` returns it on-chain.
- **Only CharterSettlement and the keeper swap there.** The keeper swaps through the hook:
  `StockPoolHook.keeperSwap(PoolKey key, SwapParams params)` (v4 `SwapParams`: `zeroForOne`,
  `amountSpecified` negative for exact in, `sqrtPriceLimitX96`), paying from and receiving to the
  keeper, who approves the hook for both tokens. Anyone else's swap reverts with
  `SwapNotAllowed(address sender)` (wrapped by the PoolManager in `WrappedError`).
- Liquidity is open to anyone (PositionManager works); the deploy script seeds through the keeper's
  `VouchPoolSeeder`.

## 3. CharterSettlement (the treasury trades)

The treasury is `msg.sender` for every call below except the guardian's.

**Charter** (adopted once, by the treasury itself, never loosened):

```solidity
struct Charter {
    address guardian;          // halts, approves held trades, liquidates after delisting; not the treasury
    uint64 expiry;             // unix seconds
    uint128 maxTradeQuote;     // automatic limit per trade (path a), quote units
    uint128 dailyLimitQuote;   // per UTC day, both paths, quote units; >= maxTradeQuote
    uint16 maxWeightBps;       // largest share of NAV one asset may reach after a buy
    uint16 bandBpsOpen;        // price band while the US market is open (<= 2,000)
    uint16 bandBpsClosed;      // and while it is closed (<= 2,000)
    uint32 maxPriceAge;        // seconds
    uint128 navFloorPerShare;  // below this, anyone may delist
    address[] assets;          // 1..8 registered stocks
}
```

- `adoptCharter(Charter c) returns (bytes32 charterHash)`; `charterHash = keccak256(abi.encode(c))`,
  the value for the agent's `charter-hash` ENS record. The treasury also approves CharterSettlement
  for tUSDC and every charter asset. Only an approved treasury may adopt one
  (`TreasuryNotApproved(address treasury)`): `VouchMarket.approveListing` approves it, or the
  registrar calls `approveTreasury(treasury)` directly (event `TreasuryApproved(address indexed treasury)`;
  view `approvedTreasury(treasury)`).
- **Path a**: `trade(address asset, bool buy, uint256 amountIn, uint256 minAmountOut) returns (uint256 amountOut)`.
  Buy spends `amountIn` tUSDC; sell spends `amountIn` of the asset. Selector for the account policy: `trade(address,bool,uint256,uint256)`.
- **Path b**: `requestTrade(address asset, bool buy, uint128 amountIn, uint128 minAmountOut) returns (uint256 id)`
  holds a trade above the automatic limit; the guardian calls `approveTrade(uint256 id)` and it
  settles if every other rule still holds then; `cancelTrade(id)` by the treasury or guardian.
  Selector: `requestTrade(address,bool,uint128,uint128)`.
- Guardian: `halt(treasury)`, `resume(treasury)` (not after delisting),
  `liquidate(treasury, asset, minAmountOut)` (after delisting only; sells the whole balance, band
  and fresh price still apply), and `liquidatePart(treasury, asset, amountIn, minAmountOut)` to sell
  a holding too large for the pool's depth in pieces.
- Views: `charterOf(treasury)`, `charterHash(treasury)`, `allowedAsset(treasury, asset)`,
  `navOf(treasury)` (tUSDC + charter assets at the feed's last prices), `spentToday(treasury)`,
  `halted(treasury)`, `delisted(treasury)`, `heldTrades(id)`, `stockPool(asset)`.

Refusals, one custom error each, with the API code:

| Error | API code |
|---|---|
| `OverTradeLimit(uint256 notional, uint256 limit)` | `over_limit` |
| `OverDailyLimit(uint256 spent, uint256 limit)` | `daily_limit` |
| `AssetNotInCharter(address asset)` | `asset_not_allowed` |
| `OverWeight(address asset, uint256 weightBps, uint256 maxWeightBps)` | `weight_cap` |
| `PriceOutOfBand(uint256 execPrice, uint256 refPrice, uint256 bandBps)` | `price_out_of_band` |
| `PriceStale(address asset)` | `price_stale` |
| `CharterExpired(address treasury, uint64 expiry)` | `charter_expired` |
| `TreasuryHalted(address treasury)` | `agent_halted` |
| `NoCharter(address treasury)`, `InsufficientOutput(uint256, uint256)` | (setup / slippage) |

Events: `CharterAdopted(address indexed treasury, bytes32 indexed charterHash, address guardian, uint64 expiry)`,
`TradeSettled(address indexed treasury, address indexed tokenIn, address indexed tokenOut, uint256 amountIn, uint256 amountOut, uint256 feedPrice, uint256 execPrice)`
(prices per whole asset), `TradeHeld(uint256 indexed id, address indexed treasury, address indexed asset, bool buy, uint256 amountIn)`,
`HeldTradeApproved(uint256 indexed id, address indexed guardian)` (emitted just before that trade's `TradeSettled`),
`TradeCancelled`, `Halted`, `Resumed`, `Delisted(address indexed treasury)`, `Liquidated`, `SweptToRedemption`.

## 4. VouchMarket (listing, NAV, delisting, redemption)

**Approval first**: the registrar (the C1 deployer) calls
`approveListing(bytes32 node, address treasury, address sponsor)` (event
`ListingApproved(bytes32 indexed node, address indexed treasury, address indexed sponsor)`; view
`listingApproval(node) returns (address treasury, address sponsor)`). A treasury backs one listing only
(`TreasuryTaken(address treasury)`; view `shareOfTreasury(treasury)`). The approval also lets the
treasury adopt its charter, so the charter can be adopted before or after listing.

**IPO, one call per agent** (the approved sponsor calls it, otherwise `NotApproved(bytes32 node)`; the CCA and LBPStrategy are Uniswap's deployed ones):

```solidity
struct ListingParams {
    bytes32 node; string ensName; string name; string symbol;
    address treasury;
    uint128 totalSupply; uint128 reservedForLP;        // shares (18 decimals); the rest are auctioned
    uint64 startBlock; uint64 endBlock; uint64 migrationBlock;   // migrationBlock > endBlock; also the claim block
    uint256 floorPrice; uint256 auctionTickSpacing;    // CCA Q96 prices; floor a multiple of the spacing
    uint128 requiredCurrencyRaised;
    bytes auctionSteps;                                // packed uint64s: mps << 40 | blockDelta, summing to 1e7 mps over endBlock - startBlock
    uint24 lpRateMps;                                  // share of the raise that seeds the pool (1e7 = 100%)
    uint24 poolFee; int24 poolTickSpacing;             // the share pool
    bytes32 salt;
}
function list(ListingParams p) returns (address share, address auction);
```

- The raise above the LP share goes to `treasury`. The share-pool LP position goes to VouchMarket,
  which holds it for the shareholders until delisting. Shares the auction did not sell come back to
  VouchMarket: after `endBlock` anyone calls `burnUnsold(share)` to sweep and burn them (`delist`
  calls it too; before `endBlock` it reverts `AuctionNotOver(uint64 endBlock)`).
- After `endBlock`, anyone calls `VouchMarket.migrate(share)` with at least `MIN_MIGRATION_GAS` (10M; a
  successful migration costs about 3.1M on Sepolia, and a call with less reverts
  `MigrationGasTooLow(uint256 gasLeft, uint256 needed)`), which runs Uniswap's `LBPStrategy.migrate(auction)`. A
  direct `LBPStrategy.migrate` reverts (`AgentShare.MigrateThroughMarket()`), because a starved one would take the
  strategy's failure branch and open no share pool. Call it at or after
  `migrationBlock` to open the share pool. The DelistingHook sees the strategy mint the pool
  position and the market records it (`PositionRegistered`); nothing else to call, and a position
  anyone else mints to the market never counts. Bidders then `exitBid(bidId)` and
  `claimTokens(bidId)` on the auction. Bidders fund bids through Permit2: approve Permit2 for tUSDC, then
  `Permit2.approve(tUSDC, auction, amount, expiration)`, then `auction.submitBid(maxPriceQ96, amount, owner, hookData)`.
- A $1 floor for an 18-decimal share in 6-decimal tUSDC is `2**96 / 1e12` in Q96, snapped to the tick grid.

Views: `listingOf(share)`, `shareOfNode(node)`, `shares(i)`, `sharesCount()`,
`sharePoolKey(share, fee, tickSpacing)`, `positionsOf(share)`, `poolPositionAmounts(share) returns (uint256 quoteAmount, uint256 shareAmount)`,
`outstandingShares(share)` (supply less the treasury's shares and the market position's shares),
`navPerShare(share)` (treasury NAV plus the position's quote, over outstanding shares).

**Delisting**: `delist(address share)`, only after `endBlock`: anyone when the share pool is open
(migration recorded a position, otherwise `NotMigrated(address share)`) and
`navPerShare < charter.navFloorPerShare` (reason 1), or the guardian at any time (reason 2);
otherwise `AboveNavFloor(uint256 navPerShare, uint256 floor)`. Reason 1 also needs every charter
asset the treasury holds (above 1 tUSDC of value) priced inside the charter's `maxPriceAge` and not
marked stale, otherwise `PriceStale(address asset)`. If the guardian delists before
migration, `migrate` fails safe and LBPStrategy sends the raise to the treasury, which redemption
then pays back to the holders.
It halts the share pool (DelistingHook: swaps and liquidity deposits revert `PoolIsHalted(PoolId)`;
withdrawals still work) and the treasury's trading.

**Liquidation and redemption**: the guardian calls `CharterSettlement.liquidate` for each asset
held; then anyone calls `openRedemption(share)`, refused with `NotMigrated(share)` until
`LBPStrategy.migrate` has run and with `NotLiquidated(address asset)` while a charter asset worth
1 tUSDC or more at the feed price is still held (smaller dust is ignored, `REDEMPTION_DUST_QUOTE`).
It closes the market's pool position (its tUSDC joins the pot, its shares are burned), moves the
treasury's tUSDC into VouchMarket and fixes the pot and the shares it pays
(`listingOf(share).potLeft`, `.sharesLeft`; `payoutPerShare = pot * 1e18 / shares` for display;
`NothingToRedeem(share)` when no share is outside the treasury). Holders approve VouchMarket for
their shares and call `redeem(share, amount) returns (uint256 payout)`: `payout = amount * potLeft / sharesLeft`,
paid from this listing's pot only (`ExceedsOutstanding(uint256 amount, uint256 sharesLeft)` past it); the shares are burned.

Events: `PositionRegistered(address indexed share, uint256 indexed tokenId)`, `UnsoldSharesBurned(address indexed share, uint256 amount)`, `AgentListed(bytes32 indexed node, address indexed share, address indexed treasury, string name, address auction, bytes32 poolId, address sponsor, uint256 totalSupply)`,
`Delisted(bytes32 indexed node, uint8 reason, uint256 navPerShare)`,
`RedemptionOpened(bytes32 indexed node, uint256 pot, uint256 outstandingShares, uint256 payoutPerShare)`,
`Redeemed(bytes32 indexed node, address indexed holder, uint256 shares, uint256 payout)`.

## 5. Deploy

`script/DeployMarket.s.sol` runs unchanged on an anvil fork of Sepolia and on Sepolia, and writes the
addresses to the JSON path in `DEPLOYMENTS_OUT` (default `deployments/sepolia.json`). It is live on
Sepolia since Fri 4 Dec (redeployed at 14:10 IST), built from main at `604729a` with solc 0.8.37 (the script's own build picks
it; the test build uses 0.8.26 because v4-core's PoolManager pins it). Every contract is verified on
Sourcify, with links under `market.verification`. The addresses are under `market` in
`deployments/sepolia.json`, and
`market.listingApprovals` records the registrar's approvals for ai-bull, fedwatch and momentum
(sponsor: the principal account; treasuries: the governed accounts).

Sepolia now prices new code and new storage far above Foundry's local EVM (about 1,560 gas per byte
of deployed code, and about 110,000 gas for a fresh storage slot), so a `forge script` broadcast to
Sepolia needs `--gas-estimate-multiplier 900` or its transactions run out of gas. Clients that ask
the RPC node for the estimate, such as viem, get the right numbers.

`marketRetired` is a list of the earlier deploys, kept for the record. The `31dcc96` deploy holds the
first live ai-bull IPO: its migration ran out of gas inside LBPStrategy's try/catch, so the raise went
to the treasury with no share pool (`failedIpo`); that listing cannot be repaired, and `604729a` adds
`VouchMarket.migrate` so it cannot recur. The `14ccee1` deploy holds one stray ai-bull listing with
no bids and no raise. Use only `market`.
