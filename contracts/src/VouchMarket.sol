// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {SqrtPriceMath} from "@uniswap/v4-core/src/libraries/SqrtPriceMath.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {IPositionManager} from "@uniswap/v4-periphery/src/interfaces/IPositionManager.sol";
import {Actions} from "@uniswap/v4-periphery/src/libraries/Actions.sol";
import {PositionInfo, PositionInfoLibrary} from "@uniswap/v4-periphery/src/libraries/PositionInfoLibrary.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

import {AgentShare} from "./AgentShare.sol";
import {CharterSettlement} from "./CharterSettlement.sol";
import {VouchPriceFeed} from "./VouchPriceFeed.sol";
import {DelistingHook} from "./DelistingHook.sol";
import {
    AuctionParameters,
    Distribution,
    IContinuousClearingAuction,
    ILBPStrategy,
    ILiquidityLauncher,
    LiquidityAllocationBracket,
    MigratorParameters,
    PoolParameters,
    PositionDefinition
} from "./interfaces/ILiquidityLaunchpad.sol";

/// @title VouchMarket
/// @notice Lists agents through the Uniswap Liquidity Launchpad.
///
///         The registrar (the deployer) approves each listing first: the agent's ENS node, its governed
///         treasury and the sponsor who may list it. A treasury backs one listing only, and only an
///         approved treasury may adopt a charter.
///
///         `list` mints the agent's fixed share supply and hands it to Uniswap's LiquidityLauncher
///         with the LBPStrategy: the shares are sold in a Continuous Clearing Auction (CCA) in the
///         quote token, and when it clears, LBPStrategy opens the agent's v4 share pool at the
///         clearing price with this market's DelistingHook. `lpRateMps` of the raise seeds that
///         pool, and this market holds the pool position for the shareholders until delisting (the
///         hook records the positions the strategy mints, so no other position counts); the
///         rest of the raise goes to the agent's governed treasury. Shares the auction did not sell
///         come back to this market and are burned (`burnUnsold`, open to anyone after the auction).
///
///         NAV per share counts the treasury's holdings and the quote side of the market's pool
///         position, over the shares outside the treasury and that position.
///
///         When an agent fails, `delist` halts its share pool and its trading: anyone may call it
///         once the share pool is open and NAV per share falls below the charter's floor, and the
///         guardian may call it at any time after the auction. The guardian liquidates the holdings through CharterSettlement (review before
///         settle), `openRedemption` closes the market's pool position (burning its shares), moves the
///         treasury's quote balance into this contract and fixes the payout per share, and holders
///         `redeem`: they burn shares and receive that payout.
contract VouchMarket {
    using PoolIdLibrary for PoolKey;
    using StateLibrary for IPoolManager;
    using PositionInfoLibrary for PositionInfo;
    using SafeERC20 for IERC20;

    struct ListingParams {
        bytes32 node;
        string ensName;
        string name;
        string symbol;
        address treasury;
        uint128 totalSupply;
        uint128 reservedForLP;
        uint64 startBlock;
        uint64 endBlock;
        uint64 migrationBlock;
        uint256 floorPrice;
        uint256 auctionTickSpacing;
        uint128 requiredCurrencyRaised;
        bytes auctionSteps;
        uint24 lpRateMps;
        uint24 poolFee;
        int24 poolTickSpacing;
        bytes32 salt;
    }

    struct Listing {
        bytes32 node;
        address treasury;
        address sponsor;
        address auction;
        uint64 listedAt;
        bool delisted;
        bool redemptionOpen;
        bool unsoldBurned;
        uint8 delistReason;
        uint256 payoutPerShare;
        uint256 potLeft;
        uint256 sharesLeft;
        PoolKey sharePool;
    }

    struct ListingApproval {
        address treasury;
        address sponsor;
    }

    uint8 public constant REASON_NAV_FLOOR = 1;
    uint8 public constant REASON_GUARDIAN = 2;

    ILiquidityLauncher public immutable launcher;
    address public immutable lbpStrategy;
    address public immutable quote;
    CharterSettlement public immutable settlement;
    IPositionManager public immutable positionManager;
    uint256 public constant MAX_POSITIONS = 4;
    /// @notice A charter asset worth less than this (1 tUSDC) at the reporter's price does not block
    ///         redemption, so nobody can stop it by sending a delisted treasury a few wei of a stock.
    uint256 public constant REDEMPTION_DUST_QUOTE = 1e6;
    /// @notice The gas `migrate` must be called with. LBPStrategy catches any failure inside its
    ///         migration and pays the raise to the treasury with no share pool, so a migration that
    ///         runs out of gas must never start. On Sepolia it needs about 3-4M (state is priced far
    ///         above Foundry's local EVM); this leaves a margin and stays under the 16.7M tx cap.
    uint256 public constant MIN_MIGRATION_GAS = 10_000_000;
    /// @dev Transient slot holding the share whose migration this contract is running.
    bytes32 internal constant MIGRATING_SLOT = keccak256("vouchmarket.migrating");
    /// @notice The registrar: wires the delisting hook once and approves listings.
    address public immutable deployer;

    address public delistingHook;
    mapping(address share => Listing) internal _listings;
    mapping(bytes32 node => address share) public shareOfNode;
    mapping(address treasury => address share) public shareOfTreasury;
    mapping(bytes32 node => ListingApproval) public listingApproval;
    mapping(address share => uint256[]) internal _positions;
    mapping(uint256 tokenId => address share) public positionShare;
    address[] public shares;

    event AgentListed(
        bytes32 indexed node,
        address indexed share,
        address indexed treasury,
        string name,
        address auction,
        bytes32 poolId,
        address sponsor,
        uint256 totalSupply
    );
    event ListingApproved(bytes32 indexed node, address indexed treasury, address indexed sponsor);
    event UnsoldSharesBurned(address indexed share, uint256 amount);
    event PositionRegistered(address indexed share, uint256 indexed tokenId);
    event Delisted(bytes32 indexed node, uint8 reason, uint256 navPerShare);
    event RedemptionOpened(bytes32 indexed node, uint256 pot, uint256 outstandingShares, uint256 payoutPerShare);
    event Redeemed(bytes32 indexed node, address indexed holder, uint256 shares, uint256 payout);

    error OnlyDeployer(address caller);
    error AlreadySet();
    error HookNotSet();
    error InvalidListing();
    error AuctionNotRegistered();
    error NodeTaken(bytes32 node);
    error NotApproved(bytes32 node);
    error TreasuryTaken(address treasury);
    error OnlyHook(address caller);
    error NotMigrated(address share);
    error NothingToRedeem(address share);
    error ExceedsOutstanding(uint256 amount, uint256 sharesLeft);
    error UnknownShare(address share);
    error AlreadyDelisted(address share);
    error NotDelisted(address share);
    error AboveNavFloor(uint256 navPerShare, uint256 floor);
    error NotLiquidated(address asset);
    error RedemptionNotOpen(address share);
    error TreasuryCannotRedeem();
    error ZeroShares();
    error AuctionNotOver(uint64 endBlock);
    error PriceStale(address asset);
    error MigrationGasTooLow(uint256 gasLeft, uint256 needed);

    constructor(
        ILiquidityLauncher _launcher,
        address _lbpStrategy,
        address _quote,
        CharterSettlement _settlement,
        IPositionManager _positionManager,
        address _deployer
    ) {
        launcher = _launcher;
        lbpStrategy = _lbpStrategy;
        quote = _quote;
        settlement = _settlement;
        positionManager = _positionManager;
        deployer = _deployer;
    }

    function setDelistingHook(address hook) external {
        if (msg.sender != deployer) revert OnlyDeployer(msg.sender);
        if (delistingHook != address(0) || hook == address(0)) revert AlreadySet();
        delistingHook = hook;
    }

    /// @notice The registrar approves one listing: `sponsor` may list the agent at `node` with
    ///         `treasury` as its governed treasury. It also lets that treasury adopt a charter.
    function approveListing(bytes32 node, address treasury, address sponsor) external {
        if (msg.sender != deployer) revert OnlyDeployer(msg.sender);
        if (node == bytes32(0) || shareOfNode[node] != address(0)) revert NodeTaken(node);
        if (treasury == address(0) || sponsor == address(0)) revert InvalidListing();
        if (shareOfTreasury[treasury] != address(0)) revert TreasuryTaken(treasury);
        listingApproval[node] = ListingApproval({treasury: treasury, sponsor: sponsor});
        settlement.approveTreasury(treasury);
        emit ListingApproved(node, treasury, sponsor);
    }

    /// @notice List an agent: mint its shares and open its IPO on the Liquidity Launchpad. Only the
    ///         sponsor the registrar approved for this node and treasury may call it.
    function list(ListingParams calldata p) external returns (address share, address auction) {
        if (delistingHook == address(0)) revert HookNotSet();
        if (p.treasury == address(0) || p.lpRateMps == 0 || p.lpRateMps > 1e7) revert InvalidListing();
        if (p.node == bytes32(0) || shareOfNode[p.node] != address(0)) revert NodeTaken(p.node);
        if (shareOfTreasury[p.treasury] != address(0)) revert TreasuryTaken(p.treasury);
        ListingApproval memory a = listingApproval[p.node];
        if (a.treasury != p.treasury || a.sponsor != msg.sender) revert NotApproved(p.node);
        delete listingApproval[p.node];

        share = address(new AgentShare(p.name, p.symbol, p.totalSupply, address(this), p.treasury, lbpStrategy));

        bytes memory configData = abi.encode(_migratorParams(p, share), abi.encode(_auctionParams(p)));
        IERC20(share).safeTransfer(address(launcher), p.totalSupply);
        launcher.distributeToken(
            share, Distribution({strategy: lbpStrategy, amount: p.totalSupply, configData: configData}), p.salt
        );

        PoolKey memory key = sharePoolKey(share, p.poolFee, p.poolTickSpacing);
        auction = ILBPStrategy(lbpStrategy).registeredPoolIds(PoolId.unwrap(key.toId()));
        if (auction == address(0)) revert AuctionNotRegistered();

        _listings[share] = Listing({
            node: p.node,
            treasury: p.treasury,
            sponsor: msg.sender,
            auction: auction,
            listedAt: uint64(block.timestamp),
            delisted: false,
            redemptionOpen: false,
            unsoldBurned: false,
            delistReason: 0,
            payoutPerShare: 0,
            potLeft: 0,
            sharesLeft: 0,
            sharePool: key
        });
        shareOfNode[p.node] = share;
        shareOfTreasury[p.treasury] = share;
        shares.push(share);
        emit AgentListed(
            p.node, share, p.treasury, p.ensName, auction, PoolId.unwrap(key.toId()), msg.sender, p.totalSupply
        );
    }

    // ---------------------------------------------------------------- after the auction

    /// @notice After the auction ends, take back the shares it did not sell and burn them, so they
    ///         never count as held by the public. Anyone may call it; delisting calls it too.
    function burnUnsold(address share) public {
        Listing storage l = _listing(share);
        if (l.unsoldBurned) return;
        uint64 end = IContinuousClearingAuction(l.auction).endBlock();
        if (block.number < end) revert AuctionNotOver(end);
        l.unsoldBurned = true;
        IContinuousClearingAuction(l.auction).sweepUnsoldTokens();
        uint256 amount = IERC20(share).balanceOf(address(this));
        AgentShare(share).burn(amount);
        emit UnsoldSharesBurned(share, amount);
    }

    // ---------------------------------------------------------------- migration

    /// @notice Runs Uniswap's LBPStrategy.migrate for `share` once its migration block is reached:
    ///         opens the share pool, seeds it and pays the rest of the raise to the treasury. Anyone
    ///         may call it, with at least MIN_MIGRATION_GAS. The share refuses the strategy's
    ///         payment to the treasury outside this call, so a direct migrate with too little gas
    ///         cannot take the strategy's failure branch.
    function migrate(address share) external {
        Listing storage l = _listing(share);
        uint256 left = gasleft();
        if (left < MIN_MIGRATION_GAS) revert MigrationGasTooLow(left, MIN_MIGRATION_GAS);
        bytes32 slot = MIGRATING_SLOT;
        assembly ("memory-safe") {
            tstore(slot, share)
        }
        ILBPStrategy(lbpStrategy).migrate(l.auction);
        assembly ("memory-safe") {
            tstore(slot, 0)
        }
    }

    /// @notice The share whose migration is running through `migrate`, or zero.
    function migratingShare() external view returns (address share) {
        bytes32 slot = MIGRATING_SLOT;
        assembly ("memory-safe") {
            share := tload(slot)
        }
    }

    // ---------------------------------------------------------------- pool position

    /// @notice The DelistingHook reports each position LBPStrategy mints in a share pool at
    ///         migration. The market keeps the ones it owns in that agent's pool. It never reverts on
    ///         the position itself, so it cannot make a migration fail.
    function recordPosition(PoolKey calldata key, uint256 tokenId) external {
        if (msg.sender != delistingHook) revert OnlyHook(msg.sender);
        address share =
            Currency.unwrap(key.currency0) == quote ? Currency.unwrap(key.currency1) : Currency.unwrap(key.currency0);
        Listing storage l = _listings[share];
        bytes32 poolId = PoolId.unwrap(key.toId());
        if (l.treasury == address(0) || poolId != PoolId.unwrap(l.sharePool.toId())) return;
        if (positionShare[tokenId] != address(0) || _positions[share].length >= MAX_POSITIONS) return;
        (PoolKey memory posKey,) = positionManager.getPoolAndPositionInfo(tokenId);
        if (PoolId.unwrap(posKey.toId()) != poolId) return;
        if (IERC721(address(positionManager)).ownerOf(tokenId) != address(this)) return;
        positionShare[tokenId] = share;
        _positions[share].push(tokenId);
        emit PositionRegistered(share, tokenId);
    }

    function positionsOf(address share) external view returns (uint256[] memory) {
        return _positions[share];
    }

    /// @notice What the market's pool positions for `share` hold right now, rounded down.
    function poolPositionAmounts(address share) public view returns (uint256 quoteAmount, uint256 shareAmount) {
        uint256[] storage ids = _positions[share];
        if (ids.length == 0) return (0, 0);
        PoolKey memory key = _listings[share].sharePool;
        (uint160 sqrtP,,,) = IPoolManager(address(DelistingHook(delistingHook).poolManager())).getSlot0(key.toId());
        uint256 amount0;
        uint256 amount1;
        for (uint256 i; i < ids.length; ++i) {
            (uint256 a0, uint256 a1) = _positionAmounts(ids[i], sqrtP);
            amount0 += a0;
            amount1 += a1;
        }
        (quoteAmount, shareAmount) = Currency.unwrap(key.currency0) == quote ? (amount0, amount1) : (amount1, amount0);
    }

    function _positionAmounts(uint256 tokenId, uint160 sqrtP) internal view returns (uint256 a0, uint256 a1) {
        uint128 liquidity = positionManager.getPositionLiquidity(tokenId);
        PositionInfo info = positionManager.positionInfo(tokenId);
        uint160 sqrtL = TickMath.getSqrtPriceAtTick(info.tickLower());
        uint160 sqrtU = TickMath.getSqrtPriceAtTick(info.tickUpper());
        if (sqrtP <= sqrtL) {
            a0 = SqrtPriceMath.getAmount0Delta(sqrtL, sqrtU, liquidity, false);
        } else if (sqrtP < sqrtU) {
            a0 = SqrtPriceMath.getAmount0Delta(sqrtP, sqrtU, liquidity, false);
            a1 = SqrtPriceMath.getAmount1Delta(sqrtL, sqrtP, liquidity, false);
        } else {
            a1 = SqrtPriceMath.getAmount1Delta(sqrtL, sqrtU, liquidity, false);
        }
    }

    // ---------------------------------------------------------------- NAV

    /// @notice Shares held outside the treasury and the market's pool position.
    function outstandingShares(address share) public view returns (uint256) {
        (, uint256 inPool) = poolPositionAmounts(share);
        IERC20 s = IERC20(share);
        uint256 held = s.balanceOf(_listings[share].treasury) + inPool;
        uint256 supply = s.totalSupply();
        return supply > held ? supply - held : 0;
    }

    /// @notice NAV per whole share in quote units: the treasury's holdings at the reporter's prices
    ///         plus the quote side of the market's pool position.
    function navPerShare(address share) public view returns (uint256) {
        uint256 out = outstandingShares(share);
        if (out == 0) return 0;
        (uint256 inPool,) = poolPositionAmounts(share);
        return (settlement.navOf(_listings[share].treasury) + inPool) * 1e18 / out;
    }

    // ---------------------------------------------------------------- delisting and redemption

    /// @notice Delist an agent: halt its share pool and its trading for good. After the auction,
    ///         the guardian may call it any time; anyone may call it once the share pool is open and
    ///         NAV per share, at fresh prices, is below the charter's floor.
    function delist(address share) external {
        Listing storage l = _listing(share);
        if (l.delisted) revert AlreadyDelisted(share);
        burnUnsold(share);
        CharterSettlement.Charter memory c = settlement.charterOf(l.treasury);
        uint256 nav = navPerShare(share);
        uint8 reason;
        if (msg.sender == c.guardian && c.guardian != address(0)) {
            reason = REASON_GUARDIAN;
        } else {
            if (_positions[share].length == 0) revert NotMigrated(share);
            if (nav >= c.navFloorPerShare || outstandingShares(share) == 0) {
                revert AboveNavFloor(nav, c.navFloorPerShare);
            }
            _requireFreshPrices(l.treasury, c);
            reason = REASON_NAV_FLOOR;
        }
        l.delisted = true;
        l.delistReason = reason;
        DelistingHook(delistingHook).halt(l.sharePool);
        settlement.markDelisted(l.treasury);
        emit Delisted(l.node, reason, nav);
    }

    /// @notice Once LBPStrategy has migrated the IPO and every charter asset is liquidated (down to
    ///         dust), move the treasury's quote balance into this contract and fix the payout. Anyone
    ///         may call it.
    function openRedemption(address share) external {
        Listing storage l = _listing(share);
        if (!l.delisted) revert NotDelisted(share);
        if (l.redemptionOpen) revert AlreadySet();
        if (ILBPStrategy(lbpStrategy).registeredPoolIds(PoolId.unwrap(l.sharePool.toId())) != address(0)) {
            revert NotMigrated(share);
        }
        address[] memory assets = settlement.charterOf(l.treasury).assets;
        for (uint256 i; i < assets.length; ++i) {
            address a = assets[i];
            uint256 value =
                IERC20(a).balanceOf(l.treasury) * settlement.feed().priceOf(a).price / settlement.assetUnit(a);
            if (value >= REDEMPTION_DUST_QUOTE) revert NotLiquidated(a);
        }
        uint256 before = IERC20(quote).balanceOf(address(this));
        _closePositions(share, l.sharePool);
        AgentShare(share).burn(IERC20(share).balanceOf(address(this)));
        settlement.sweepToRedemption(l.treasury);
        uint256 pot = IERC20(quote).balanceOf(address(this)) - before;
        uint256 out = IERC20(share).totalSupply() - IERC20(share).balanceOf(l.treasury);
        if (out == 0) revert NothingToRedeem(share);
        l.redemptionOpen = true;
        l.payoutPerShare = pot * 1e18 / out;
        l.potLeft = pot;
        l.sharesLeft = out;
        emit RedemptionOpened(l.node, pot, out, l.payoutPerShare);
    }

    /// @notice Burn `amount` shares for their pro-rata part of the pot fixed when redemption opened.
    ///         Each listing pays only from its own pot, and only for the shares counted then.
    function redeem(address share, uint256 amount) external returns (uint256 payout) {
        Listing storage l = _listing(share);
        if (!l.redemptionOpen) revert RedemptionNotOpen(share);
        if (msg.sender == l.treasury) revert TreasuryCannotRedeem();
        if (amount == 0) revert ZeroShares();
        if (amount > l.sharesLeft) revert ExceedsOutstanding(amount, l.sharesLeft);
        IERC20(share).safeTransferFrom(msg.sender, address(this), amount);
        AgentShare(share).burn(amount);
        payout = amount * l.potLeft / l.sharesLeft;
        l.potLeft -= payout;
        l.sharesLeft -= amount;
        IERC20(quote).safeTransfer(msg.sender, payout);
        emit Redeemed(l.node, msg.sender, amount, payout);
    }

    /// @dev A NAV-floor delisting counts the treasury's holdings at the feed's prices, so each one
    ///      worth more than dust must be priced inside the charter's age limit and not marked stale.
    function _requireFreshPrices(address treasury, CharterSettlement.Charter memory c) internal view {
        VouchPriceFeed feed = settlement.feed();
        for (uint256 i; i < c.assets.length; ++i) {
            address a = c.assets[i];
            VouchPriceFeed.Price memory q = feed.priceOf(a);
            uint256 value = IERC20(a).balanceOf(treasury) * q.price / settlement.assetUnit(a);
            if (value < REDEMPTION_DUST_QUOTE) continue;
            if (q.stale || q.updatedAt + c.maxPriceAge < block.timestamp) revert PriceStale(a);
        }
    }

    /// @dev Burn every registered pool position; its quote and shares come to this market.
    function _closePositions(address share, PoolKey memory key) internal {
        uint256[] storage ids = _positions[share];
        for (uint256 i; i < ids.length; ++i) {
            bytes memory actions = abi.encodePacked(uint8(Actions.BURN_POSITION), uint8(Actions.TAKE_PAIR));
            bytes[] memory params = new bytes[](2);
            params[0] = abi.encode(ids[i], uint128(0), uint128(0), bytes(""));
            params[1] = abi.encode(key.currency0, key.currency1, address(this));
            positionManager.modifyLiquidities(abi.encode(actions, params), block.timestamp);
        }
        delete _positions[share];
    }

    function _listing(address share) internal view returns (Listing storage l) {
        l = _listings[share];
        if (l.treasury == address(0)) revert UnknownShare(share);
    }

    function listingOf(address share) external view returns (Listing memory) {
        return _listings[share];
    }

    function sharesCount() external view returns (uint256) {
        return shares.length;
    }

    /// @notice The v4 pool LBPStrategy opens for `share` against the quote token.
    function sharePoolKey(address share, uint24 fee, int24 tickSpacing) public view returns (PoolKey memory key) {
        (address c0, address c1) = quote < share ? (quote, share) : (share, quote);
        key = PoolKey({
            currency0: Currency.wrap(c0),
            currency1: Currency.wrap(c1),
            fee: fee,
            tickSpacing: tickSpacing,
            hooks: IHooks(delistingHook)
        });
    }

    function _migratorParams(ListingParams calldata p, address share)
        internal
        view
        returns (MigratorParameters memory mp)
    {
        LiquidityAllocationBracket[] memory brackets = new LiquidityAllocationBracket[](1);
        brackets[0] = LiquidityAllocationBracket({lowerThreshold: 0, rate: p.lpRateMps});
        mp = MigratorParameters({
            token: share,
            currency: quote,
            migrationBlock: p.migrationBlock,
            reservedTokenAmountForLP: p.reservedForLP,
            recipient: p.treasury,
            positionRecipient: address(this),
            poolParameters: PoolParameters({fee: p.poolFee, tickSpacing: p.poolTickSpacing, hook: delistingHook}),
            positionDefinitions: abi.encode(new PositionDefinition[](0)),
            lpAllocationSchedule: abi.encode(brackets)
        });
    }

    function _auctionParams(ListingParams calldata p) internal view returns (AuctionParameters memory) {
        return AuctionParameters({
            currency: quote,
            tokensRecipient: address(this),
            fundsRecipient: lbpStrategy,
            startBlock: p.startBlock,
            endBlock: p.endBlock,
            claimBlock: p.migrationBlock,
            tickSpacing: p.auctionTickSpacing,
            validationHook: address(0),
            floorPrice: p.floorPrice,
            requiredCurrencyRaised: p.requiredCurrencyRaised,
            auctionStepsData: p.auctionSteps
        });
    }
}
