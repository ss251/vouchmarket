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
///         `list` mints the agent's fixed share supply and hands it to Uniswap's LiquidityLauncher
///         with the LBPStrategy: the shares are sold in a Continuous Clearing Auction (CCA) in the
///         quote token, and when it clears, LBPStrategy opens the agent's v4 share pool at the
///         clearing price with this market's DelistingHook. `lpRateMps` of the raise seeds that
///         pool, and this market holds the pool position for the shareholders until delisting; the
///         rest of the raise goes to the agent's governed treasury. Shares the auction did not sell
///         come back to this market and are burned (`burnUnsold`, open to anyone after the auction).
///
///         NAV per share counts the treasury's holdings and the quote side of the market's pool
///         position, over the shares outside the treasury and that position.
///
///         When an agent fails, `delist` halts its share pool and its trading: anyone may call it
///         once NAV per share falls below the charter's floor, and the guardian may call it at any
///         time. The guardian liquidates the holdings through CharterSettlement (review before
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
        PoolKey sharePool;
    }

    uint8 public constant REASON_NAV_FLOOR = 1;
    uint8 public constant REASON_GUARDIAN = 2;

    ILiquidityLauncher public immutable launcher;
    address public immutable lbpStrategy;
    address public immutable quote;
    CharterSettlement public immutable settlement;
    IPositionManager public immutable positionManager;
    uint256 public constant MAX_POSITIONS = 4;
    /// @notice Wires the delisting hook once.
    address public immutable deployer;

    address public delistingHook;
    mapping(address share => Listing) internal _listings;
    mapping(bytes32 node => address share) public shareOfNode;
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
    error UnknownShare(address share);
    error AlreadyDelisted(address share);
    error NotDelisted(address share);
    error AboveNavFloor(uint256 navPerShare, uint256 floor);
    error NotLiquidated(address asset);
    error RedemptionNotOpen(address share);
    error TreasuryCannotRedeem();
    error ZeroShares();
    error InvalidPosition(uint256 tokenId);
    error AuctionNotOver(uint64 endBlock);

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

    /// @notice List an agent: mint its shares and open its IPO on the Liquidity Launchpad.
    function list(ListingParams calldata p) external returns (address share, address auction) {
        if (delistingHook == address(0)) revert HookNotSet();
        if (p.treasury == address(0) || p.lpRateMps == 0 || p.lpRateMps > 1e7) revert InvalidListing();
        if (p.node == bytes32(0) || shareOfNode[p.node] != address(0)) revert NodeTaken(p.node);

        share = address(new AgentShare(p.name, p.symbol, p.totalSupply, address(this), p.treasury));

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
            sharePool: key
        });
        shareOfNode[p.node] = share;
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

    // ---------------------------------------------------------------- pool position

    /// @notice Record a share-pool position LBPStrategy minted to this market at migration.
    ///         Anyone may call it; the position must be this market's and in the agent's share pool.
    function registerPosition(address share, uint256 tokenId) external {
        Listing storage l = _listing(share);
        if (positionShare[tokenId] != address(0) || _positions[share].length >= MAX_POSITIONS) {
            revert InvalidPosition(tokenId);
        }
        if (IERC721(address(positionManager)).ownerOf(tokenId) != address(this)) revert InvalidPosition(tokenId);
        (PoolKey memory key,) = positionManager.getPoolAndPositionInfo(tokenId);
        if (PoolId.unwrap(key.toId()) != PoolId.unwrap(l.sharePool.toId())) revert InvalidPosition(tokenId);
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

    /// @notice Delist an agent: halt its share pool and its trading for good. Anyone may call it
    ///         when NAV per share is below the charter's floor; the guardian may call it any time.
    function delist(address share) external {
        Listing storage l = _listing(share);
        if (l.delisted) revert AlreadyDelisted(share);
        burnUnsold(share);
        CharterSettlement.Charter memory c = settlement.charterOf(l.treasury);
        uint256 nav = navPerShare(share);
        uint8 reason;
        if (msg.sender == c.guardian && c.guardian != address(0)) {
            reason = REASON_GUARDIAN;
        } else if (nav < c.navFloorPerShare) {
            reason = REASON_NAV_FLOOR;
        } else {
            revert AboveNavFloor(nav, c.navFloorPerShare);
        }
        l.delisted = true;
        l.delistReason = reason;
        DelistingHook(delistingHook).halt(l.sharePool);
        settlement.markDelisted(l.treasury);
        emit Delisted(l.node, reason, nav);
    }

    /// @notice Once every charter asset is liquidated, move the treasury's quote balance into this
    ///         contract and fix the payout per share. Anyone may call it.
    function openRedemption(address share) external {
        Listing storage l = _listing(share);
        if (!l.delisted) revert NotDelisted(share);
        if (l.redemptionOpen) revert AlreadySet();
        address[] memory assets = settlement.charterOf(l.treasury).assets;
        for (uint256 i; i < assets.length; ++i) {
            if (IERC20(assets[i]).balanceOf(l.treasury) != 0) revert NotLiquidated(assets[i]);
        }
        uint256 before = IERC20(quote).balanceOf(address(this));
        _closePositions(share, l.sharePool);
        AgentShare(share).burn(IERC20(share).balanceOf(address(this)));
        settlement.sweepToRedemption(l.treasury);
        uint256 pot = IERC20(quote).balanceOf(address(this)) - before;
        uint256 out = IERC20(share).totalSupply() - IERC20(share).balanceOf(l.treasury);
        l.redemptionOpen = true;
        l.payoutPerShare = out == 0 ? 0 : pot * 1e18 / out;
        emit RedemptionOpened(l.node, pot, out, l.payoutPerShare);
    }

    /// @notice Burn `amount` shares for their payout at the NAV fixed when redemption opened.
    function redeem(address share, uint256 amount) external returns (uint256 payout) {
        Listing storage l = _listing(share);
        if (!l.redemptionOpen) revert RedemptionNotOpen(share);
        if (msg.sender == l.treasury) revert TreasuryCannotRedeem();
        if (amount == 0) revert ZeroShares();
        IERC20(share).safeTransferFrom(msg.sender, address(this), amount);
        AgentShare(share).burn(amount);
        payout = amount * l.payoutPerShare / 1e18;
        IERC20(quote).safeTransfer(msg.sender, payout);
        emit Redeemed(l.node, msg.sender, amount, payout);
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
