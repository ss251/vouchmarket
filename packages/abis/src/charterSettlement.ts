import { parseAbi } from "viem";

// CharterSettlement and VouchPriceFeed surfaces the agents lane calls, written from C1's sources
// (contracts/src/CharterSettlement.sol, contracts/src/VouchPriceFeed.sol). Re-check against the
// built ABI whenever C1 changes either contract.

export const CHARTER_TUPLE =
  "(address guardian,uint64 expiry,uint128 maxTradeQuote,uint128 dailyLimitQuote,uint16 maxWeightBps,uint16 bandBpsOpen,uint16 bandBpsClosed,uint32 maxPriceAge,uint128 navFloorPerShare,address[] assets)";

export const charterSettlementAbi = parseAbi([
  `function adoptCharter(${CHARTER_TUPLE} c) returns (bytes32 hash)`,
  `function charterOf(address treasury) view returns (${CHARTER_TUPLE})`,
  "function charterHash(address treasury) view returns (bytes32)",
  "function allowedAsset(address treasury, address asset) view returns (bool)",
  "function halted(address treasury) view returns (bool)",
  "function delisted(address treasury) view returns (bool)",
  "function spentOnDay(address treasury, uint256 day) view returns (uint256)",
  "function assetUnit(address asset) view returns (uint256)",
  "function stockPool(address asset) view returns ((address currency0, address currency1, uint24 fee, int24 tickSpacing, address hooks))",
  "function heldTrades(uint256 id) view returns (address treasury, address asset, bool buy, bool open, uint128 amountIn, uint128 minAmountOut)",
  "function navOf(address treasury) view returns (uint256 nav)",
  "function spentToday(address treasury) view returns (uint256)",
  "function trade(address asset, bool buy, uint256 amountIn, uint256 minAmountOut) returns (uint256 amountOut)",
  "function requestTrade(address asset, bool buy, uint128 amountIn, uint128 minAmountOut) returns (uint256 id)",
  "function approveTrade(uint256 id) returns (uint256 amountOut)",
  "function cancelTrade(uint256 id)",
  "function halt(address treasury)",
  "function resume(address treasury)",
  "function liquidate(address treasury, address asset, uint256 minAmountOut) returns (uint256 amountOut)",
  "event CharterAdopted(address indexed treasury, bytes32 indexed charterHash, address guardian, uint64 expiry)",
  "event TradeHeld(uint256 indexed id, address indexed treasury, address indexed asset, bool buy, uint256 amountIn)",
  "event TradeCancelled(uint256 indexed id)",
  "event HeldTradeApproved(uint256 indexed id, address by)",
  "event Halted(address indexed treasury, address by)",
  "event Resumed(address indexed treasury)",
  "event Delisted(address indexed treasury)",
  "error CharterExpired(address treasury, uint64 expiry)",
  "error TreasuryHalted(address treasury)",
  "error AssetNotInCharter(address asset)",
  "error PriceStale(address asset)",
  "error OverTradeLimit(uint256 notional, uint256 limit)",
  "error OverDailyLimit(uint256 spent, uint256 limit)",
  "error PriceOutOfBand(uint256 execPrice, uint256 refPrice, uint256 bandBps)",
  "error OverWeight(address asset, uint256 weightBps, uint256 maxWeightBps)",
  "error InsufficientOutput(uint256 amountOut, uint256 minAmountOut)",
  "error NoCharter(address treasury)",
  "error ZeroAmount()",
]);

/** A price is quote-token base units for one whole token: $150.25 with 6-decimal USDC is 150_250_000. */
export const vouchPriceFeedAbi = parseAbi([
  "function post(address[] tokens, uint256[] prices, uint64 observedAt, bool marketOpen)",
  "function markStale(address[] tokens)",
  "function priceOf(address token) view returns ((uint128 price, uint64 updatedAt, bool marketOpen, bool stale))",
  "function isReporter(address reporter) view returns (bool)",
  "event PricePosted(address indexed token, uint256 price, uint64 observedAt, bool marketOpen)",
  "event PriceMarkedStale(address indexed token)",
  "error OnlyReporter(address caller)",
  "error InvalidPrice(address token, uint256 price)",
  "error ObservedInFuture(uint64 observedAt)",
]);

export const stockPoolHookAbi = parseAbi([
  "function keeperSwap((address currency0, address currency1, uint24 fee, int24 tickSpacing, address hooks) key, (bool zeroForOne, int256 amountSpecified, uint160 sqrtPriceLimitX96) params) returns (int256 delta)",
  "function keeper() view returns (address)",
  "function settlement() view returns (address)",
  "event KeeperSwap(bytes32 indexed poolId, bool zeroForOne, int128 amount0, int128 amount1)",
]);

/** The settlement's custom errors, mapped to the refusal codes of docs/api.md, section 2.6. */
export const REFUSAL_BY_ERROR: Record<string, string> = {
  OverTradeLimit: "over_limit",
  OverDailyLimit: "daily_limit",
  AssetNotInCharter: "asset_not_allowed",
  OverWeight: "weight_cap",
  PriceOutOfBand: "price_out_of_band",
  PriceStale: "price_stale",
  CharterExpired: "charter_expired",
  TreasuryHalted: "agent_halted",
};
