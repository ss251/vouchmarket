import { parseAbi } from "viem";
import { ENGINE_BLOX_EVENTS_ABI } from "@bloxchain/sdk";

export const marketEvents = parseAbi([
  "event AgentListed(bytes32 indexed node, address indexed share, address indexed treasury, string name, address auction, bytes32 poolId, address sponsor, uint256 totalSupply)",
  "event Delisted(bytes32 indexed node, uint8 reason, uint256 navPerShare)",
  "event RedemptionOpened(bytes32 indexed node, uint256 pot, uint256 outstandingShares, uint256 payoutPerShare)",
  "event Redeemed(bytes32 indexed node, address indexed holder, uint256 shares, uint256 payout)",
]);

export const settlementEvents = parseAbi([
  "event TradeSettled(address indexed treasury, address indexed tokenIn, address indexed tokenOut, uint256 amountIn, uint256 amountOut, uint256 feedPrice, uint256 execPrice)",
  "event TradeHeld(uint256 indexed id, address indexed treasury, address indexed asset, bool buy, uint256 amountIn)",
  "event HeldTradeApproved(uint256 indexed id, address indexed guardian)",
  "event TradeCancelled(uint256 indexed id)",
  "event Liquidated(address indexed treasury, address indexed asset, uint256 amountIn, uint256 amountOut)",
]);

export const feedEvents = parseAbi([
  "event PricePosted(address indexed token, uint256 price, uint64 observedAt, bool marketOpen)",
  "event PriceMarkedStale(address indexed token)",
]);

export const auctionEvents = parseAbi([
  "event BidSubmitted(uint256 indexed id, address indexed owner, uint256 price, uint128 amount)",
  "event BidExited(uint256 indexed bidId, address indexed owner, uint256 tokensFilled, uint256 currencyRefunded)",
  "event TokensClaimed(uint256 indexed bidId, address indexed owner, uint256 tokensFilled)",
]);

export const poolManagerEvents = parseAbi([
  "event Initialize(bytes32 indexed id, address indexed currency0, address indexed currency1, uint24 fee, int24 tickSpacing, address hooks, uint160 sqrtPriceX96, int24 tick)",
]);

export const treasuryEvents = ENGINE_BLOX_EVENTS_ABI;

/** ENSv2 UserRegistry: the sentinel unregistering a delisted agent's name. */
export const registryEvents = parseAbi(["event LabelUnregistered(uint256 indexed tokenId, address indexed sender)"]);

export const auctionReads = parseAbi([
  "function startBlock() view returns (uint64)",
  "function endBlock() view returns (uint64)",
  "function claimBlock() view returns (uint64)",
  "function floorPrice() view returns (uint256)",
  "function tickSpacing() view returns (uint256)",
  "function totalSupply() view returns (uint128)",
  "function totalCleared() view returns (uint256)",
  "function currencyRaised() view returns (uint256)",
  "function clearingPrice() view returns (uint256)",
  "function isGraduated() view returns (bool)",
  "function requiredCurrencyRaised() view returns (uint128)",
]);

export const stateViewAbi = parseAbi(["function getSlot0(bytes32 poolId) view returns (uint160 sqrtPriceX96, int24 tick, uint24 protocolFee, uint24 lpFee)"]);

export const lbpReads = parseAbi([
  "function initializers(address initializer) view returns ((address token, address currency, uint64 migrationBlock, uint128 reservedTokenAmountForLP, address recipient, address positionRecipient, (uint24 fee, int24 tickSpacing, address hook) poolParameters, bytes positionDefinitions, bytes lpAllocationSchedule))",
]);

/** The Uniswap v4 StateView on Sepolia. */
export const STATE_VIEW = "0xE1Dd9c3fA50EDB962E442f60DfBc432e24537E4C" as const;

/** The market's and the price feed's generated ABIs, for the indexer's NAV samples (apps/indexer/src/nav.ts). */
export { vouchMarketAbi, vouchPriceFeedAbi } from "@agentic-markets/abis";
