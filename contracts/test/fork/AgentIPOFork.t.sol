// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";
import {CustomRevert} from "@uniswap/v4-core/src/libraries/CustomRevert.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {ModifyLiquidityParams, SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {PoolSwapTest} from "@uniswap/v4-core/src/test/PoolSwapTest.sol";
import {LiquidityAmounts} from "@uniswap/v4-periphery/src/libraries/LiquidityAmounts.sol";
import {IAllowanceTransfer} from "permit2/src/interfaces/IAllowanceTransfer.sol";
import {IPositionManager} from "@uniswap/v4-periphery/src/interfaces/IPositionManager.sol";
import {Actions} from "@uniswap/v4-periphery/src/libraries/Actions.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

import {AgentShare} from "../../src/AgentShare.sol";
import {TestStock} from "../../src/TestStock.sol";
import {VouchPriceFeed} from "../../src/VouchPriceFeed.sol";
import {CharterSettlement} from "../../src/CharterSettlement.sol";
import {StockPoolHook} from "../../src/StockPoolHook.sol";
import {DelistingHook} from "../../src/DelistingHook.sol";
import {VouchMarket} from "../../src/VouchMarket.sol";
import {VouchPoolSeeder} from "../../src/VouchPoolSeeder.sol";
import {
    IContinuousClearingAuction,
    ILBPStrategy,
    ILiquidityLauncher,
    MigratorParameters
} from "../../src/interfaces/ILiquidityLaunchpad.sol";
import {ContractAccount} from "../utils/ContractAccount.t.sol";

/// @notice Gate 1 on a Sepolia fork, against Uniswap's deployed Liquidity Launchpad, v4 PoolManager
///         and Permit2: an agent IPO clears through the CCA and LBPStrategy, opens the agent's share
///         pool and pays the raise to its treasury; the agent buys a test stock at the reporter's
///         price under its charter, and the charter's refusals hold.
///         Env: SEPOLIA_RPC_URL (must serve historical state), SEPOLIA_FORK_BLOCK.
contract AgentIPOForkTest is Test {
    using PoolIdLibrary for PoolKey;
    using StateLibrary for IPoolManager;

    IPoolManager constant PM = IPoolManager(0xE03A1074c86CFeDd5C142C4F04F1a1536e203543);
    ILiquidityLauncher constant LAUNCHER = ILiquidityLauncher(0x0000FffFBE8efE702c8703aE3477FF5dE3d319C0);
    address constant LBP_STRATEGY = 0x95434E898Af471945Cab33D5064d2aC1A6Ba2000;
    IAllowanceTransfer constant PERMIT2 = IAllowanceTransfer(0x000000000022D473030F116dDEE9F6B43aC78BA3);
    IPositionManager constant POSITION_MANAGER = IPositionManager(0x429ba70129df741B2Ca2a85BC3A2a3328e5c09b4);
    uint256 constant DEFAULT_FORK_BLOCK = 12_267_700;

    uint256 constant Q96 = 2 ** 96;
    uint128 constant SUPPLY = 10_000e18;
    uint128 constant RESERVED_FOR_LP = 2_000e18;
    uint24 constant SHARE_POOL_FEE = 3_000;
    int24 constant SHARE_POOL_SPACING = 60;
    uint24 constant STOCK_POOL_FEE = 500;
    int24 constant STOCK_POOL_SPACING = 10;
    uint128 constant NVDA_PRICE = 150e6;
    uint128 constant COIN_PRICE = 250e6;
    bytes32 constant AI_BULL_NODE = keccak256("ai-bull.vouchmarket.eth");
    uint256 navFloor = 0.5e6;

    address deployer = makeAddr("deployer");
    address keeper = makeAddr("keeper");
    address reporter = makeAddr("reporter");
    address guardian = makeAddr("guardian");
    address agent = makeAddr("agent");
    address sponsor = makeAddr("sponsor");
    address outsider = makeAddr("outsider");
    address[3] bidders = [makeAddr("bidder-a"), makeAddr("bidder-b"), makeAddr("bidder-c")];

    TestStock usdc;
    TestStock nvda;
    TestStock coin;
    VouchPriceFeed feed;
    CharterSettlement settlement;
    StockPoolHook stockHook;
    DelistingHook delistingHook;
    VouchMarket market;
    VouchPoolSeeder seeder;
    ContractAccount treasury;
    PoolKey nvdaPool;
    PoolKey coinPool;

    function setUp() public {
        vm.createSelectFork(
            vm.envOr("SEPOLIA_RPC_URL", string("https://sepolia.gateway.tenderly.co")),
            vm.envOr("SEPOLIA_FORK_BLOCK", DEFAULT_FORK_BLOCK)
        );

        vm.startPrank(deployer);
        usdc = new TestStock("VouchMarket Test USDC", "tUSDC", 6, deployer);
        nvda = new TestStock("VouchMarket Test NVIDIA", "tNVDA", 18, deployer);
        coin = new TestStock("VouchMarket Test Coinbase", "tCOIN", 18, deployer);
        feed = new VouchPriceFeed(deployer);
        feed.setReporter(reporter, true);
        settlement = new CharterSettlement(PM, feed, IERC20(address(usdc)), deployer);
        market = new VouchMarket(LAUNCHER, LBP_STRATEGY, address(usdc), settlement, POSITION_MANAGER, deployer);
        vm.stopPrank();

        address stockHookAddr =
            address(uint160(Hooks.BEFORE_INITIALIZE_FLAG | Hooks.BEFORE_SWAP_FLAG) | (uint160(0x5701) << 144));
        deployCodeTo(
            "StockPoolHook.sol:StockPoolHook", abi.encode(PM, address(settlement), keeper, deployer), stockHookAddr
        );
        stockHook = StockPoolHook(stockHookAddr);
        address delistAddr = address(
            uint160(Hooks.BEFORE_INITIALIZE_FLAG | Hooks.BEFORE_ADD_LIQUIDITY_FLAG | Hooks.BEFORE_SWAP_FLAG)
                | (uint160(0xDE11) << 144)
        );
        deployCodeTo(
            "DelistingHook.sol:DelistingHook",
            abi.encode(PM, LBP_STRATEGY, address(market), POSITION_MANAGER),
            delistAddr
        );
        delistingHook = DelistingHook(delistAddr);

        vm.startPrank(deployer);
        settlement.setStockPoolHook(stockHookAddr);
        settlement.setDelister(address(market));
        market.setDelistingHook(delistAddr);
        nvdaPool = _stockPool(address(nvda));
        coinPool = _stockPool(address(coin));
        PM.initialize(nvdaPool, _sqrtPriceAt(nvdaPool, address(nvda), NVDA_PRICE));
        PM.initialize(coinPool, _sqrtPriceAt(coinPool, address(coin), COIN_PRICE));
        settlement.registerStockPool(nvdaPool);
        settlement.registerStockPool(coinPool);
        usdc.mint(keeper, 10_000_000e6);
        nvda.mint(keeper, 50_000e18);
        coin.mint(keeper, 50_000e18);
        vm.stopPrank();

        seeder = new VouchPoolSeeder(PM, keeper);
        vm.startPrank(keeper);
        usdc.approve(address(seeder), type(uint256).max);
        nvda.approve(address(seeder), type(uint256).max);
        coin.approve(address(seeder), type(uint256).max);
        usdc.approve(address(stockHook), type(uint256).max);
        nvda.approve(address(stockHook), type(uint256).max);
        _seed(nvdaPool, 10_000e18, 1_500_000e6, address(nvda));
        _seed(coinPool, 6_000e18, 1_500_000e6, address(coin));
        vm.stopPrank();

        treasury = new ContractAccount(agent);
        vm.prank(deployer);
        market.approveListing(AI_BULL_NODE, address(treasury), sponsor);
    }

    // ---------------------------------------------------------------- Gate 1

    /// @notice The IPO clears through the Launchpad, the share pool opens with the DelistingHook,
    ///         the raise lands in the treasury, and bidders hold shares.
    function test_ipoClearsThroughLaunchpadAndFundsTreasury() public {
        (address share, IContinuousClearingAuction auction) = _runIpo();

        PoolKey memory sharePool = market.sharePoolKey(share, SHARE_POOL_FEE, SHARE_POOL_SPACING);
        (uint160 sqrtPriceX96,,,) = PM.getSlot0(sharePool.toId());
        assertGt(sqrtPriceX96, 0, "share pool opened");
        assertEq(address(sharePool.hooks), address(delistingHook), "share pool carries the delisting hook");
        assertGt(auction.clearingPrice(), _floorPrice(), "price discovered above the floor");

        uint256 raised = auction.currencyRaised();
        assertGt(raised, 0, "auction raised");
        uint256 toTreasury = usdc.balanceOf(address(treasury));
        emit log_named_decimal_uint("clearing price, USDC per share", auction.clearingPrice() * 1e18 / Q96, 6);
        emit log_named_decimal_uint("raised, USDC", raised, 6);
        emit log_named_decimal_uint("to treasury, USDC", toTreasury, 6);
        uint256 supplyBefore = IERC20(share).totalSupply();
        market.burnUnsold(share);
        emit log_named_decimal_uint("unsold shares burned", supplyBefore - IERC20(share).totalSupply(), 18);
        assertEq(IERC20(share).balanceOf(address(market)), 0, "unsold shares burned, none left in the market");
        assertGt(toTreasury, raised / 3, "about half the raise reached the treasury");
        assertLt(toTreasury, raised, "the rest seeded the pool");

        for (uint256 i; i < bidders.length; ++i) {
            assertGt(IERC20(share).balanceOf(bidders[i]), 0, "bidder holds shares");
        }

        uint256[] memory positions = market.positionsOf(share);
        assertEq(positions.length, 1, "the hook recorded the one position the strategy minted");
        assertEq(IERC721(address(POSITION_MANAGER)).ownerOf(positions[0]), address(market));
        vm.expectRevert(abi.encodeWithSelector(VouchMarket.OnlyHook.selector, address(this)));
        market.recordPosition(sharePool, positions[0]);
        (uint256 lpQuote, uint256 lpShares) = market.poolPositionAmounts(share);
        assertGt(lpQuote, 0, "pool position holds quote");
        assertGt(lpShares, 0, "pool position holds shares");
        emit log_named_decimal_uint("NAV per share after IPO, USDC", market.navPerShare(share), 6);

        uint256 before = IERC20(share).balanceOf(outsider);
        _buyShares(sharePool, share, 100e6);
        assertGt(IERC20(share).balanceOf(outsider), before, "share pool trades after the IPO");

        uint256 foreign = _mintPositionTo(sharePool, share, address(market));
        assertEq(IERC721(address(POSITION_MANAGER)).ownerOf(foreign), address(market));
        assertEq(market.positionsOf(share).length, 1, "a position anyone else mints to the market does not count");
    }

    /// @notice Listing needs the registrar's approval for the node, the treasury and the sponsor, and
    ///         a treasury backs one listing only.
    function test_listingNeedsTheRegistrarsApproval() public {
        VouchMarket.ListingParams memory p = _listingParams(AI_BULL_NODE);
        vm.expectRevert(abi.encodeWithSelector(VouchMarket.NotApproved.selector, AI_BULL_NODE));
        vm.prank(outsider);
        market.list(p);

        bytes32 other = keccak256("ai-bear.vouchmarket.eth");
        vm.expectRevert(abi.encodeWithSelector(VouchMarket.OnlyDeployer.selector, outsider));
        vm.prank(outsider);
        market.approveListing(other, outsider, outsider);

        vm.prank(sponsor);
        (address share,) = market.list(p);
        assertEq(market.shareOfTreasury(address(treasury)), share);

        vm.expectRevert(abi.encodeWithSelector(VouchMarket.TreasuryTaken.selector, address(treasury)));
        vm.prank(deployer);
        market.approveListing(other, address(treasury), outsider);
    }

    /// @notice Before migration the raise is outside the treasury, so nobody can delist on NAV. The
    ///         guardian still can; the migration then fails safe, sends the raise to the treasury, and
    ///         redemption pays it back to the holders.
    function test_guardianDelistingBeforeMigrationReturnsTheRaise() public {
        _adoptCharter();
        (address share, IContinuousClearingAuction auction, uint256[3] memory bidIds) = _listAndBid();
        assertEq(market.navPerShare(share), 0, "NAV reads zero before migration");

        vm.expectRevert(abi.encodeWithSelector(VouchMarket.NotMigrated.selector, share));
        vm.prank(outsider);
        market.delist(share);

        vm.prank(guardian);
        market.delist(share);
        vm.expectRevert(abi.encodeWithSelector(VouchMarket.NotMigrated.selector, share));
        market.openRedemption(share);

        market.migrate(share);
        assertEq(market.positionsOf(share).length, 0, "no share pool position");
        uint256 raised = auction.currencyRaised();
        assertEq(usdc.balanceOf(address(treasury)), raised, "the failed migration paid the raise to the treasury");
        _claim(auction, bidIds);

        market.openRedemption(share);
        assertEq(usdc.balanceOf(address(market)), raised, "the whole raise is the pot");
        address holder = bidders[0];
        uint256 held = IERC20(share).balanceOf(holder);
        vm.startPrank(holder);
        IERC20(share).approve(address(market), held);
        uint256 payout = market.redeem(share, held);
        vm.stopPrank();
        uint256 out = IERC20(share).totalSupply() + held - IERC20(share).balanceOf(address(treasury));
        assertEq(payout, held * raised / out, "holders share the whole raise pro rata");
        emit log_named_decimal_uint("payout per share after a failed migration, USDC", payout * 1e18 / held, 6);
    }

    /// @notice The live ai-bull IPO on Sepolia: migrate ran with a gas limit from estimateGas,
    ///         PoolManager.modifyLiquidity ran out of gas inside LBPStrategy's try, and the catch paid
    ///         the whole raise to the treasury and opened no share pool. Foundry prices storage far
    ///         below Sepolia, so the test makes modifyLiquidity fail the same way (empty revert data).
    ///         A direct migrate must not be able to take that branch; the IPO stays pending.
    function test_migrationThatFailsInsideCannotSkipTheSharePool() public {
        (address share, IContinuousClearingAuction auction,) = _listAndBid();
        bytes32 poolId = PoolId.unwrap(market.sharePoolKey(share, SHARE_POOL_FEE, SHARE_POOL_SPACING).toId());

        vm.mockCallRevert(address(PM), abi.encodeWithSelector(IPoolManager.modifyLiquidity.selector), "");
        (bool ok,) = LBP_STRATEGY.call(abi.encodeCall(ILBPStrategy.migrate, (address(auction))));
        vm.clearMockedCalls();

        assertFalse(ok, "the failure branch does not complete");
        assertEq(ILBPStrategy(LBP_STRATEGY).registeredPoolIds(poolId), address(auction), "migration still pending");
        assertEq(usdc.balanceOf(address(treasury)), 0, "no raise reached the treasury");
    }

    /// @notice Migration runs through VouchMarket, which refuses a call without the gas a migration
    ///         needs on Sepolia. A direct call to LBPStrategy is refused whatever its gas.
    function test_migrationRunsThroughTheMarketWithEnoughGas() public {
        (address share, IContinuousClearingAuction auction,) = _listAndBid();
        uint256 floor = market.MIN_MIGRATION_GAS();

        vm.expectRevert();
        ILBPStrategy(LBP_STRATEGY).migrate(address(auction));

        (bool ok, bytes memory err) = address(market).call{gas: floor - 1}(abi.encodeCall(VouchMarket.migrate, (share)));
        assertFalse(ok, "too little gas is refused");
        assertEq(bytes4(err), VouchMarket.MigrationGasTooLow.selector);

        market.migrate(share);
        assertEq(market.positionsOf(share).length, 1, "the share pool position is recorded");
        assertGt(usdc.balanceOf(address(treasury)), 0, "the treasury got its part of the raise");
        assertLt(usdc.balanceOf(address(treasury)), auction.currencyRaised(), "and the pool got the rest");
        assertEq(market.migratingShare(), address(0), "the migration flag is cleared");
    }

    /// @notice The agent buys tNVDA at the reporter's price under its charter, and the charter
    ///         refuses an over-limit trade and an asset outside it.
    function test_agentTradesUnderCharterAndRefusalsHold() public {
        _runIpo();
        _adoptCharter();
        _postPrices(false);

        uint256 navBefore = settlement.navOf(address(treasury));
        uint256 got = _trade(address(nvda), true, 800e6);
        assertGt(got, 0, "bought tNVDA");
        uint256 execPrice = 800e6 * 1e18 / got;
        assertApproxEqRel(execPrice, NVDA_PRICE, 0.01e18, "filled within 1% of the reporter's price");
        assertApproxEqRel(settlement.navOf(address(treasury)), navBefore, 0.01e18, "NAV unchanged by a fair trade");

        vm.expectRevert(abi.encodeWithSelector(CharterSettlement.OverTradeLimit.selector, 1_500e6, 1_000e6));
        _trade(address(nvda), true, 1_500e6);

        vm.expectRevert(abi.encodeWithSelector(CharterSettlement.AssetNotInCharter.selector, address(coin)));
        _trade(address(coin), true, 100e6);
    }

    /// @notice A trade over the automatic limit is held, and settles only when the guardian approves.
    function test_heldTradeSettlesOnGuardianApproval() public {
        _runIpo();
        _adoptCharter();
        _postPrices(false);

        vm.prank(agent);
        bytes memory ret = treasury.execute(
            address(settlement), abi.encodeCall(CharterSettlement.requestTrade, (address(nvda), true, 1_500e6, 0))
        );
        uint256 id = abi.decode(ret, (uint256));
        assertEq(nvda.balanceOf(address(treasury)), 0, "nothing settles before approval");

        vm.expectRevert(abi.encodeWithSelector(CharterSettlement.OnlyGuardian.selector, agent));
        vm.prank(agent);
        settlement.approveTrade(id);

        vm.prank(guardian);
        uint256 got = settlement.approveTrade(id);
        assertEq(nvda.balanceOf(address(treasury)), got, "guardian-approved trade settled into the treasury");
    }

    /// @notice A stale price, a price pushed outside the band, and a swap by anyone but the
    ///         settlement are all refused.
    function test_staleOffBandAndOutsideSwapsRefused() public {
        _runIpo();
        _adoptCharter();
        _postPrices(true);

        vm.prank(reporter);
        feed.markStale(_one(address(nvda)));
        vm.expectRevert(abi.encodeWithSelector(CharterSettlement.PriceStale.selector, address(nvda)));
        _trade(address(nvda), true, 100e6);

        _postPrices(true);
        vm.warp(block.timestamp + 16 minutes);
        vm.expectRevert(abi.encodeWithSelector(CharterSettlement.PriceStale.selector, address(nvda)));
        _trade(address(nvda), true, 100e6);

        _postPrices(true);
        bool usdcIs0 = Currency.unwrap(nvdaPool.currency0) == address(usdc);
        vm.prank(keeper);
        stockHook.keeperSwap(
            nvdaPool,
            SwapParams({
                zeroForOne: usdcIs0,
                amountSpecified: -int256(60_000e6),
                sqrtPriceLimitX96: usdcIs0 ? TickMath.MIN_SQRT_PRICE + 1 : TickMath.MAX_SQRT_PRICE - 1
            })
        );
        vm.expectPartialRevert(CharterSettlement.PriceOutOfBand.selector);
        _trade(address(nvda), true, 100e6);

        PoolSwapTest router = new PoolSwapTest(PM);
        vm.startPrank(deployer);
        usdc.mint(outsider, 1_000e6);
        vm.stopPrank();
        vm.startPrank(outsider);
        usdc.approve(address(router), type(uint256).max);
        vm.expectRevert(
            abi.encodeWithSelector(
                CustomRevert.WrappedError.selector,
                address(stockHook),
                IHooks.beforeSwap.selector,
                abi.encodeWithSelector(StockPoolHook.SwapNotAllowed.selector, address(router)),
                abi.encodeWithSelector(Hooks.HookCallFailed.selector)
            )
        );
        router.swap(
            nvdaPool,
            SwapParams({
                zeroForOne: usdcIs0,
                amountSpecified: -int256(100e6),
                sqrtPriceLimitX96: usdcIs0 ? TickMath.MIN_SQRT_PRICE + 1 : TickMath.MAX_SQRT_PRICE - 1
            }),
            PoolSwapTest.TestSettings({takeClaims: false, settleUsingBurn: false}),
            ""
        );
        vm.stopPrank();
    }

    // ---------------------------------------------------------------- Gate 2

    /// @notice The agent breaks its NAV floor, anyone delists it, its share pool halts, the guardian
    ///         liquidates, and holders redeem at NAV.
    function test_delistingHaltsPoolAndRedemptionPaysAtNav() public {
        (address share,) = _runIpo();
        navFloor = market.navPerShare(share) * 97 / 100;
        _adoptCharter();
        _postPrices(false);
        _trade(address(nvda), true, 1_000e6);

        vm.expectPartialRevert(VouchMarket.AboveNavFloor.selector);
        vm.prank(outsider);
        market.delist(share);

        _crashNvda();
        uint256 navAtDelist = market.navPerShare(share);
        assertLt(navAtDelist, navFloor, "NAV per share broke the charter floor");

        vm.expectEmit(true, false, false, true, address(market));
        emit VouchMarket.Delisted(AI_BULL_NODE, market.REASON_NAV_FLOOR(), navAtDelist);
        vm.prank(outsider);
        market.delist(share);

        PoolKey memory sharePool = market.sharePoolKey(share, SHARE_POOL_FEE, SHARE_POOL_SPACING);
        assertTrue(delistingHook.halted(sharePool.toId()), "share pool halted");
        PoolSwapTest router = new PoolSwapTest(PM);
        vm.prank(deployer);
        usdc.mint(outsider, 100e6);
        bool usdcIs0 = Currency.unwrap(sharePool.currency0) == address(usdc);
        vm.startPrank(outsider);
        usdc.approve(address(router), type(uint256).max);
        vm.expectRevert(
            abi.encodeWithSelector(
                CustomRevert.WrappedError.selector,
                address(delistingHook),
                IHooks.beforeSwap.selector,
                abi.encodeWithSelector(DelistingHook.PoolIsHalted.selector, sharePool.toId()),
                abi.encodeWithSelector(Hooks.HookCallFailed.selector)
            )
        );
        router.swap(
            sharePool,
            SwapParams({
                zeroForOne: usdcIs0,
                amountSpecified: -int256(100e6),
                sqrtPriceLimitX96: usdcIs0 ? TickMath.MIN_SQRT_PRICE + 1 : TickMath.MAX_SQRT_PRICE - 1
            }),
            PoolSwapTest.TestSettings({takeClaims: false, settleUsingBurn: false}),
            ""
        );
        vm.stopPrank();

        vm.expectRevert(abi.encodeWithSelector(CharterSettlement.TreasuryHalted.selector, address(treasury)));
        _trade(address(nvda), true, 100e6);

        vm.expectRevert(abi.encodeWithSelector(VouchMarket.NotLiquidated.selector, address(nvda)));
        market.openRedemption(share);

        vm.prank(guardian);
        settlement.liquidate(address(treasury), address(nvda), 0);
        assertEq(nvda.balanceOf(address(treasury)), 0, "holdings liquidated");
        vm.prank(deployer);
        nvda.mint(address(treasury), 1e15);

        (uint256 lpQuote,) = market.poolPositionAmounts(share);
        assertGt(lpQuote, 0, "the market's pool position holds part of the raise");
        uint256 expectedPot = usdc.balanceOf(address(treasury)) + lpQuote;
        vm.prank(outsider);
        market.openRedemption(share);
        uint256 pot = usdc.balanceOf(address(market));
        assertApproxEqAbs(pot, expectedPot, 2, "treasury's quote and the pool position's quote form the pot");
        assertEq(usdc.balanceOf(address(treasury)), 0);
        (uint256 leftQuote, uint256 leftShares) = market.poolPositionAmounts(share);
        assertEq(leftQuote + leftShares, 0, "pool position closed");
        uint256 outstanding = IERC20(share).totalSupply() - IERC20(share).balanceOf(address(treasury));

        address holder = bidders[0];
        uint256 held = IERC20(share).balanceOf(holder);
        vm.startPrank(holder);
        IERC20(share).approve(address(market), held);
        uint256 payout = market.redeem(share, held);
        vm.stopPrank();
        assertEq(payout, held * pot / outstanding, "paid pro rata from the pot fixed at redemption");
        assertApproxEqRel(payout * 1e18 / held, navAtDelist, 0.02e18, "payout per share is the NAV at delisting");
        assertEq(IERC20(share).balanceOf(holder), 0, "shares burned");
        emit log_named_decimal_uint("NAV per share at delisting, USDC", navAtDelist, 6);
        emit log_named_decimal_uint("holder payout, USDC", payout, 6);
    }

    /// @notice Anyone's NAV-floor delisting counts the holdings at fresh prices only: a price the
    ///         reporter marked stale, or one older than the charter accepts, refuses it.
    function test_navDelistingNeedsFreshPrices() public {
        (address share,) = _runIpo();
        navFloor = market.navPerShare(share) * 97 / 100;
        _adoptCharter();
        _postPrices(false);
        _trade(address(nvda), true, 1_000e6);
        _crashNvda();
        assertLt(market.navPerShare(share), navFloor, "NAV per share broke the floor");

        vm.prank(reporter);
        feed.markStale(_one(address(nvda)));
        vm.expectRevert(abi.encodeWithSelector(VouchMarket.PriceStale.selector, address(nvda)));
        vm.prank(outsider);
        market.delist(share);

        uint256 price = feed.priceOf(address(nvda)).price;
        address[] memory assets = _one(address(nvda));
        uint256[] memory prices = new uint256[](1);
        prices[0] = price;
        vm.prank(reporter);
        feed.post(assets, prices, uint64(block.timestamp), false);
        vm.warp(block.timestamp + 15 minutes + 1);
        vm.expectRevert(abi.encodeWithSelector(VouchMarket.PriceStale.selector, address(nvda)));
        vm.prank(outsider);
        market.delist(share);

        vm.prank(reporter);
        feed.post(assets, prices, uint64(block.timestamp), false);
        vm.prank(outsider);
        market.delist(share);
        assertTrue(market.listingOf(share).delisted, "delisted once the price is fresh");
    }

    /// @dev The keeper moves the tNVDA pool to about half its price and the reporter posts the new price.
    function _crashNvda() internal {
        bool nvdaIs0 = Currency.unwrap(nvdaPool.currency0) == address(nvda);
        vm.prank(keeper);
        stockHook.keeperSwap(
            nvdaPool,
            SwapParams({
                zeroForOne: nvdaIs0,
                amountSpecified: -int256(4_142e18),
                sqrtPriceLimitX96: nvdaIs0 ? TickMath.MIN_SQRT_PRICE + 1 : TickMath.MAX_SQRT_PRICE - 1
            })
        );
        (uint160 sqrtP,,,) = PM.getSlot0(nvdaPool.toId());
        uint256 priceX192 = uint256(sqrtP) * uint256(sqrtP);
        uint256 price =
            nvdaIs0 ? FullMath.mulDiv(priceX192, 1e18, 2 ** 192) : FullMath.mulDiv(2 ** 192, 1e18, priceX192);
        address[] memory assets = new address[](1);
        uint256[] memory prices = new uint256[](1);
        (assets[0], prices[0]) = (address(nvda), price);
        vm.prank(reporter);
        feed.post(assets, prices, uint64(block.timestamp), false);
    }

    // ---------------------------------------------------------------- IPO

    function _runIpo() internal returns (address share, IContinuousClearingAuction auction) {
        uint256[3] memory bidIds;
        (share, auction, bidIds) = _listAndBid();
        market.migrate(share);
        _claim(auction, bidIds);
    }

    function _listingParams(bytes32 node) internal view returns (VouchMarket.ListingParams memory) {
        uint64 start = uint64(block.number + 1);
        uint64 end = start + 21;
        uint256 floor = _floorPrice();
        return VouchMarket.ListingParams({
            node: node,
            ensName: "ai-bull.vouchmarket.eth",
            name: "ai-bull shares",
            symbol: "BULL",
            treasury: address(treasury),
            totalSupply: SUPPLY,
            reservedForLP: RESERVED_FOR_LP,
            startBlock: start,
            endBlock: end,
            migrationBlock: end + 1,
            floorPrice: floor,
            auctionTickSpacing: floor / 100,
            requiredCurrencyRaised: 0,
            auctionSteps: abi.encodePacked(uint64((uint64(350_000) << 40) | 20), uint64((uint64(3_000_000) << 40) | 1)),
            lpRateMps: 5_000_000,
            poolFee: SHARE_POOL_FEE,
            poolTickSpacing: SHARE_POOL_SPACING,
            salt: keccak256("ai-bull")
        });
    }

    function _maxPrices() internal pure returns (uint256[3] memory) {
        uint256 floor = _floorPrice();
        return [floor * 150 / 100, floor * 140 / 100, floor * 130 / 100];
    }

    /// @dev Lists ai-bull, places three bids and rolls to the migration block without migrating.
    function _listAndBid()
        internal
        returns (address share, IContinuousClearingAuction auction, uint256[3] memory bidIds)
    {
        VouchMarket.ListingParams memory p = _listingParams(AI_BULL_NODE);
        vm.prank(sponsor);
        address auctionAddr;
        (share, auctionAddr) = market.list(p);
        auction = IContinuousClearingAuction(auctionAddr);

        MigratorParameters memory mp = ILBPStrategy(LBP_STRATEGY).initializers(auctionAddr);
        assertEq(mp.recipient, address(treasury), "raise recipient is the treasury");
        assertEq(mp.poolParameters.hook, address(delistingHook), "pool hook registered");

        vm.roll(p.startBlock);
        uint256[3] memory maxPrices = _maxPrices();
        uint128[3] memory amounts = [uint128(4_000e6), uint128(3_000e6), uint128(2_000e6)];
        for (uint256 i; i < 3; ++i) {
            bidIds[i] = _bid(auction, bidders[i], maxPrices[i], amounts[i]);
            vm.roll(block.number + 2);
        }
        vm.roll(p.migrationBlock);
    }

    function _claim(IContinuousClearingAuction auction, uint256[3] memory bidIds) internal {
        uint256[3] memory maxPrices = _maxPrices();
        for (uint256 i; i < 3; ++i) {
            if (maxPrices[i] > auction.clearingPrice()) {
                auction.exitBid(bidIds[i]);
                auction.claimTokens(bidIds[i]);
            }
        }
    }

    /// @dev The outsider mints a small full-range position in `key` through the PositionManager,
    ///      owned by `owner`.
    function _mintPositionTo(PoolKey memory key, address share, address owner) internal returns (uint256 id) {
        vm.prank(deployer);
        usdc.mint(outsider, 10e6);
        vm.startPrank(outsider);
        usdc.approve(address(PERMIT2), type(uint256).max);
        IERC20(share).approve(address(PERMIT2), type(uint256).max);
        PERMIT2.approve(address(usdc), address(POSITION_MANAGER), type(uint160).max, type(uint48).max);
        PERMIT2.approve(share, address(POSITION_MANAGER), type(uint160).max, type(uint48).max);
        bytes memory actions = abi.encodePacked(uint8(Actions.MINT_POSITION), uint8(Actions.SETTLE_PAIR));
        bytes[] memory params = new bytes[](2);
        params[0] = abi.encode(
            key,
            TickMath.minUsableTick(SHARE_POOL_SPACING),
            TickMath.maxUsableTick(SHARE_POOL_SPACING),
            uint256(1e9),
            type(uint128).max,
            type(uint128).max,
            owner,
            bytes("")
        );
        params[1] = abi.encode(key.currency0, key.currency1);
        id = POSITION_MANAGER.nextTokenId();
        POSITION_MANAGER.modifyLiquidities(abi.encode(actions, params), block.timestamp);
        vm.stopPrank();
    }

    function _bid(IContinuousClearingAuction auction, address bidder, uint256 maxPrice, uint128 amount)
        internal
        returns (uint256 id)
    {
        vm.prank(deployer);
        usdc.mint(bidder, amount);
        vm.startPrank(bidder);
        usdc.approve(address(PERMIT2), type(uint256).max);
        PERMIT2.approve(address(usdc), address(auction), type(uint160).max, type(uint48).max);
        id = auction.submitBid(maxPrice, amount, bidder, "");
        vm.stopPrank();
    }

    /// @dev $1 per share: Q96 price of one 6-decimal quote unit per 18-decimal share unit, snapped
    ///      to a 1% tick grid.
    function _floorPrice() internal pure returns (uint256) {
        uint256 tick = Q96 / 1e12 / 100;
        return tick * 100;
    }

    function _buyShares(PoolKey memory key, address share, uint256 usdcIn) internal {
        PoolSwapTest router = new PoolSwapTest(PM);
        vm.prank(deployer);
        usdc.mint(outsider, usdcIn);
        bool usdcIs0 = Currency.unwrap(key.currency0) == address(usdc);
        vm.startPrank(outsider);
        usdc.approve(address(router), type(uint256).max);
        router.swap(
            key,
            SwapParams({
                zeroForOne: usdcIs0,
                amountSpecified: -int256(usdcIn),
                sqrtPriceLimitX96: usdcIs0 ? TickMath.MIN_SQRT_PRICE + 1 : TickMath.MAX_SQRT_PRICE - 1
            }),
            PoolSwapTest.TestSettings({takeClaims: false, settleUsingBurn: false}),
            ""
        );
        vm.stopPrank();
        share;
    }

    // ---------------------------------------------------------------- charter

    function _adoptCharter() internal {
        address[] memory assets = new address[](1);
        assets[0] = address(nvda);
        CharterSettlement.Charter memory c = CharterSettlement.Charter({
            guardian: guardian,
            expiry: uint64(block.timestamp + 30 days),
            maxTradeQuote: 1_000e6,
            dailyLimitQuote: 5_000e6,
            maxWeightBps: 6_000,
            bandBpsOpen: 100,
            bandBpsClosed: 300,
            maxPriceAge: 15 minutes,
            navFloorPerShare: uint128(navFloor),
            assets: assets
        });
        vm.startPrank(agent);
        treasury.execute(address(settlement), abi.encodeCall(CharterSettlement.adoptCharter, (c)));
        treasury.execute(address(usdc), abi.encodeCall(IERC20.approve, (address(settlement), type(uint256).max)));
        treasury.execute(address(nvda), abi.encodeCall(IERC20.approve, (address(settlement), type(uint256).max)));
        vm.stopPrank();
    }

    function _postPrices(bool marketOpen) internal {
        address[] memory assets = new address[](2);
        uint256[] memory prices = new uint256[](2);
        (assets[0], assets[1]) = (address(nvda), address(coin));
        (prices[0], prices[1]) = (NVDA_PRICE, COIN_PRICE);
        vm.prank(reporter);
        feed.post(assets, prices, uint64(block.timestamp), marketOpen);
    }

    function _one(address a) internal pure returns (address[] memory list) {
        list = new address[](1);
        list[0] = a;
    }

    function _trade(address asset, bool buy, uint256 amountIn) internal returns (uint256 got) {
        vm.prank(agent);
        bytes memory ret =
            treasury.execute(address(settlement), abi.encodeCall(CharterSettlement.trade, (asset, buy, amountIn, 0)));
        if (ret.length == 32) got = abi.decode(ret, (uint256));
    }

    // ---------------------------------------------------------------- stock pools

    function _stockPool(address asset) internal view returns (PoolKey memory) {
        (address c0, address c1) = address(usdc) < asset ? (address(usdc), asset) : (asset, address(usdc));
        return PoolKey({
            currency0: Currency.wrap(c0),
            currency1: Currency.wrap(c1),
            fee: STOCK_POOL_FEE,
            tickSpacing: STOCK_POOL_SPACING,
            hooks: IHooks(address(stockHook))
        });
    }

    /// @dev sqrt(amount1 / amount0) in Q96 for `price` quote units per whole asset.
    function _sqrtPriceAt(PoolKey memory key, address asset, uint256 price) internal pure returns (uint160) {
        bool assetIs0 = Currency.unwrap(key.currency0) == asset;
        (uint256 a0, uint256 a1) = assetIs0 ? (uint256(1e18), price) : (price, uint256(1e18));
        return uint160(Math.sqrt(FullMath.mulDiv(a1, 2 ** 192, a0)));
    }

    function _seed(PoolKey memory key, uint256 assetAmount, uint256 quoteAmount, address asset) internal {
        (uint160 sqrtPriceX96,,,) = PM.getSlot0(key.toId());
        int24 lower = TickMath.minUsableTick(key.tickSpacing);
        int24 upper = TickMath.maxUsableTick(key.tickSpacing);
        bool assetIs0 = Currency.unwrap(key.currency0) == asset;
        uint128 liquidity = LiquidityAmounts.getLiquidityForAmounts(
            sqrtPriceX96,
            TickMath.getSqrtPriceAtTick(lower),
            TickMath.getSqrtPriceAtTick(upper),
            assetIs0 ? assetAmount : quoteAmount,
            assetIs0 ? quoteAmount : assetAmount
        );
        seeder.modifyLiquidity(
            key,
            ModifyLiquidityParams({
                tickLower: lower, tickUpper: upper, liquidityDelta: int256(uint256(liquidity)), salt: 0
            })
        );
    }
}
