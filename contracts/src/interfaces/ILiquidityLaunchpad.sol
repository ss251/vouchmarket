// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IERC165} from "@openzeppelin/contracts/utils/introspection/IERC165.sol";

/// @notice ABI mirror of the Uniswap Liquidity Launchpad types and entry points this repository calls.
/// @dev Copied field for field from Uniswap/liquidity-launcher v3.3.0 (commit 1c5904912aef,
///      src/libraries/MigratorParams.sol, src/types/Distribution.sol, src/types/PositionPlannerTypes.sol,
///      src/interfaces/IInitializerHook.sol) and Uniswap/continuous-clearing-auction v2.1.0 (commit 7d7602d2,
///      src/interfaces/IContinuousClearingAuction.sol). The deployed Sepolia contracts are the source of
///      truth: LiquidityLauncher 0x0000FffFBE8efE702c8703aE3477FF5dE3d319C0, LBPStrategy
///      0x95434E898Af471945Cab33D5064d2aC1A6Ba2000, CCA factory 0x000000001F26a0044BaA66024e7b6599c61963F8.

/// @notice Migration parameters LBPStrategy stores per auction (MigratorParams.sol).
struct MigratorParameters {
    address token;
    address currency;
    uint64 migrationBlock;
    uint128 reservedTokenAmountForLP;
    address recipient;
    address positionRecipient;
    PoolParameters poolParameters;
    bytes positionDefinitions;
    bytes lpAllocationSchedule;
}

struct PoolParameters {
    uint24 fee;
    int24 tickSpacing;
    address hook;
}

/// @notice One bracket of the share of the raise that seeds the pool; `rate` is in mps (1e7 = 100%).
struct LiquidityAllocationBracket {
    uint128 lowerThreshold;
    uint24 rate;
}

struct PositionDefinition {
    int24 offsetLower;
    int24 offsetUpper;
    uint24 weight;
    address overridePositionRecipient;
}

struct Distribution {
    address strategy;
    uint128 amount;
    bytes configData;
}

/// @notice Continuous Clearing Auction parameters (IContinuousClearingAuction.sol).
struct AuctionParameters {
    address currency;
    address tokensRecipient;
    address fundsRecipient;
    uint64 startBlock;
    uint64 endBlock;
    uint64 claimBlock;
    uint256 tickSpacing;
    address validationHook;
    uint256 floorPrice;
    uint128 requiredCurrencyRaised;
    bytes auctionStepsData;
}

interface ILiquidityLauncher {
    function distributeToken(address token, Distribution calldata distribution, bytes32 salt) external payable;
}

interface ILBPStrategy {
    function migrate(address initializer) external;
    function registeredPoolIds(bytes32 poolId) external view returns (address initializer);
    function initializers(address initializer) external view returns (MigratorParameters memory);
}

/// @notice The hook interface LBPStrategy requires of any pool hook it initializes (IInitializerHook.sol).
interface IInitializerHook is IERC165 {
    function authorized() external view returns (address);
}

/// @notice The subset of the Continuous Clearing Auction this repository and its tests use.
interface IContinuousClearingAuction {
    /// @dev Uniswap's CheckpointLib.Checkpoint; currencyRaisedAtClearingPriceQ96X7 is a ValueX7 (uint256).
    struct Checkpoint {
        uint256 clearingPrice;
        uint256 currencyRaisedAtClearingPriceQ96X7;
        uint256 cumulativeMpsPerPrice;
        uint24 cumulativeMps;
        uint64 prev;
        uint64 next;
    }

    /// @dev Uniswap's BidLib.Bid.
    struct Bid {
        uint64 startBlock;
        uint24 startCumulativeMps;
        uint64 exitedBlock;
        uint256 maxPrice;
        address owner;
        uint256 amountQ96;
        uint256 tokensFilled;
    }

    function submitBid(uint256 maxPrice, uint128 amount, address owner, bytes calldata hookData)
        external
        payable
        returns (uint256 bidId);
    function checkpoint() external;
    function clearingPrice() external view returns (uint256);
    function isGraduated() external view returns (bool);
    function currencyRaised() external view returns (uint256);
    function exitBid(uint256 bidId) external;
    /// @notice Exits a bid filled only in part: one whose max price is the final clearing price, or one outbid
    ///         during the auction. lastFullyFilledCheckpointBlock is the last checkpoint whose clearing price is
    ///         strictly below the bid's max price; outbidBlock is the first checkpoint strictly above it, or 0.
    function exitPartiallyFilledBid(uint256 bidId, uint64 lastFullyFilledCheckpointBlock, uint64 outbidBlock) external;
    function claimTokens(uint256 bidId) external;
    function bids(uint256 bidId) external view returns (Bid memory);
    function nextBidId() external view returns (uint256);
    function checkpoints(uint64 blockNumber) external view returns (Checkpoint memory);
    function token() external view returns (address);
    function currency() external view returns (address);
    function endBlock() external view returns (uint64);
    function claimBlock() external view returns (uint64);
    function tokensRecipient() external view returns (address);
    function fundsRecipient() external view returns (address);
    function sweepUnsoldTokens() external;
}
