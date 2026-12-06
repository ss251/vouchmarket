// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {CustomRevert} from "@uniswap/v4-core/src/libraries/CustomRevert.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {ModifyLiquidityParams, SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {PoolModifyLiquidityTest} from "@uniswap/v4-core/src/test/PoolModifyLiquidityTest.sol";
import {IERC165} from "@openzeppelin/contracts/utils/introspection/IERC165.sol";

import {AgentShare} from "../src/AgentShare.sol";
import {TestStock} from "../src/TestStock.sol";
import {VouchPriceFeed} from "../src/VouchPriceFeed.sol";
import {StockPoolHook} from "../src/StockPoolHook.sol";
import {DelistingHook} from "../src/DelistingHook.sol";
import {IInitializerHook} from "../src/interfaces/ILiquidityLaunchpad.sol";
import {CharterFixture} from "./utils/CharterFixture.t.sol";

contract MarketPiecesTest is CharterFixture {
    using PoolIdLibrary for PoolKey;

    address strategy = makeAddr("lbp-strategy");
    address market = makeAddr("market");
    DelistingHook delistingHook;

    function setUp() public override {
        super.setUp();
        address a = address(
            uint160(Hooks.BEFORE_INITIALIZE_FLAG | Hooks.BEFORE_ADD_LIQUIDITY_FLAG | Hooks.BEFORE_SWAP_FLAG)
                | (uint160(0xDE11) << 144)
        );
        deployCodeTo("DelistingHook.sol:DelistingHook", abi.encode(pm, strategy, market, address(0)), a);
        delistingHook = DelistingHook(a);
    }

    // ---------------------------------------------------------------- feed

    function test_onlyReporterPostsAndMarksStale() public {
        vm.expectRevert(abi.encodeWithSelector(VouchPriceFeed.OnlyReporter.selector, address(this)));
        feed.post(_one(address(nvda)), _uints(1), uint64(block.timestamp), true);
        vm.expectRevert(abi.encodeWithSelector(VouchPriceFeed.OnlyReporter.selector, address(this)));
        feed.markStale(_one(address(nvda)));
        vm.expectRevert(abi.encodeWithSelector(VouchPriceFeed.OnlyOwner.selector, address(this)));
        feed.setReporter(address(this), true);
    }

    function test_postClearsStaleAndLatestReadsBack() public {
        vm.warp(1_000_000);
        vm.startPrank(reporter);
        feed.markStale(_one(address(nvda)));
        feed.post(_one(address(nvda)), _uints(150_250_000), uint64(block.timestamp - 30), false);
        vm.stopPrank();
        (uint256 price, uint64 updatedAt, bool stale, bool open) = feed.latest(address(nvda));
        assertEq(price, 150_250_000);
        assertEq(updatedAt, block.timestamp - 30);
        assertFalse(stale);
        assertFalse(open);
    }

    function test_olderPriceIsIgnored() public {
        vm.warp(1_000_000);
        vm.startPrank(reporter);
        feed.post(_one(address(nvda)), _uints(150e6), uint64(block.timestamp), true);
        vm.expectEmit(true, false, false, true, address(feed));
        emit VouchPriceFeed.OlderPriceIgnored(address(nvda), uint64(block.timestamp - 60), uint64(block.timestamp));
        feed.post(_one(address(nvda)), _uints(90e6), uint64(block.timestamp - 60), true);
        assertEq(feed.priceOf(address(nvda)).price, 150e6, "a late post does not roll the price back");
        assertEq(feed.priceOf(address(nvda)).updatedAt, uint64(block.timestamp));

        feed.post(_one(address(nvda)), _uints(151e6), uint64(block.timestamp), true);
        assertEq(feed.priceOf(address(nvda)).price, 151e6, "a post observed at the same time replaces it");
        vm.stopPrank();
    }

    function test_refusesBadPosts() public {
        vm.startPrank(reporter);
        vm.expectRevert(abi.encodeWithSelector(VouchPriceFeed.InvalidPrice.selector, address(nvda), 0));
        feed.post(_one(address(nvda)), _uints(0), uint64(block.timestamp), true);
        vm.expectRevert(abi.encodeWithSelector(VouchPriceFeed.ObservedInFuture.selector, uint64(block.timestamp + 1)));
        feed.post(_one(address(nvda)), _uints(1), uint64(block.timestamp + 1), true);
        vm.expectRevert(VouchPriceFeed.LengthMismatch.selector);
        feed.post(_one(address(nvda)), new uint256[](2), uint64(block.timestamp), true);
        vm.stopPrank();
    }

    /// The reporter appends what it read after a call's arguments (packages/abis feedReadings.ts); the feed
    /// decodes only its arguments, so a post or a stale mark behaves exactly as without them.
    function test_readingsAfterTheArgumentsChangeNothing() public {
        vm.warp(1_000_000);
        bytes memory readings = bytes('VMR1[{"robinhood":null,"hyperliquid":{"priceUsd":"150.240000","time":"2026-12-06T10:00:00.000Z"},"divergenceBps":null}]');
        bytes memory stale = abi.encodePacked(abi.encodeCall(feed.markStale, (_one(address(nvda)))), readings);
        bytes memory post = abi.encodePacked(abi.encodeCall(feed.post, (_one(address(nvda)), _uints(150_250_000), uint64(block.timestamp), true)), readings);

        (bool ok,) = address(feed).call(post);
        assertFalse(ok, "readings do not get a stranger past the reporter check");

        vm.startPrank(reporter);
        (ok,) = address(feed).call(stale);
        assertTrue(ok, "markStale with readings after its arguments");
        assertTrue(feed.priceOf(address(nvda)).stale);
        (ok,) = address(feed).call(post);
        assertTrue(ok, "post with readings after its arguments");
        vm.stopPrank();

        (uint256 price, uint64 updatedAt, bool isStale, bool open) = feed.latest(address(nvda));
        assertEq(price, 150_250_000);
        assertEq(updatedAt, block.timestamp);
        assertFalse(isStale);
        assertTrue(open);
    }

    // ---------------------------------------------------------------- tokens

    function test_onlyIssuerMintsTestStock() public {
        vm.expectRevert(abi.encodeWithSelector(TestStock.OnlyIssuer.selector, address(this)));
        nvda.mint(address(this), 1);
        assertEq(usdc.decimals(), 6);
        assertEq(nvda.decimals(), 18);
    }

    function test_agentShareMintsOnceAndBurns() public {
        AgentShare s =
            new AgentShare("ai-bull shares", "BULL", 1_000e18, address(this), address(treasury), address(0xBEEF));
        assertEq(s.totalSupply(), 1_000e18);
        assertEq(s.treasury(), address(treasury));
        s.burn(400e18);
        assertEq(s.totalSupply(), 600e18);
    }

    // ---------------------------------------------------------------- stock pool hook

    function test_stockPoolCreationIsGated() public {
        PoolKey memory key = stockPoolKey(address(spy));
        vm.expectRevert(
            abi.encodeWithSelector(
                CustomRevert.WrappedError.selector,
                address(stockHook),
                IHooks.beforeInitialize.selector,
                abi.encodeWithSelector(StockPoolHook.UnauthorizedPoolCreator.selector, address(this)),
                abi.encodeWithSelector(Hooks.HookCallFailed.selector)
            )
        );
        pm.initialize(key, TickMath.getSqrtPriceAtTick(0));

        key.fee = 10_001;
        vm.expectRevert(
            abi.encodeWithSelector(
                CustomRevert.WrappedError.selector,
                address(stockHook),
                IHooks.beforeInitialize.selector,
                abi.encodeWithSelector(StockPoolHook.PoolFeeTooHigh.selector, uint24(10_001)),
                abi.encodeWithSelector(Hooks.HookCallFailed.selector)
            )
        );
        vm.prank(deployer);
        pm.initialize(key, TickMath.getSqrtPriceAtTick(0));
    }

    function test_onlyKeeperUsesKeeperSwap() public {
        SwapParams memory params =
            SwapParams({zeroForOne: true, amountSpecified: -1e6, sqrtPriceLimitX96: TickMath.MIN_SQRT_PRICE + 1});
        vm.expectRevert(abi.encodeWithSelector(StockPoolHook.OnlyKeeper.selector, address(this)));
        stockHook.keeperSwap(nvdaPool, params);

        PoolKey memory foreign = stockPoolKey(address(nvda));
        foreign.hooks = IHooks(address(0));
        vm.expectRevert(StockPoolHook.ForeignPool.selector);
        vm.prank(keeper);
        stockHook.keeperSwap(foreign, params);
    }

    function test_keeperSwapMovesThePoolFromKeeperInventory() public {
        uint256 before = nvda.balanceOf(keeper);
        bool usdcIs0 = Currency.unwrap(nvdaPool.currency0) == address(usdc);
        vm.prank(keeper);
        stockHook.keeperSwap(
            nvdaPool,
            SwapParams({
                zeroForOne: usdcIs0,
                amountSpecified: -int256(1_500e6),
                sqrtPriceLimitX96: usdcIs0 ? TickMath.MIN_SQRT_PRICE + 1 : TickMath.MAX_SQRT_PRICE - 1
            })
        );
        assertApproxEqRel(nvda.balanceOf(keeper) - before, 10e18, 0.01e18);
    }

    // ---------------------------------------------------------------- delisting hook

    function test_delistingHookIsALaunchpadInitializerHook() public view {
        assertEq(delistingHook.authorized(), strategy);
        assertTrue(delistingHook.supportsInterface(type(IInitializerHook).interfaceId));
        assertTrue(delistingHook.supportsInterface(type(IERC165).interfaceId));
        assertFalse(delistingHook.supportsInterface(0xffffffff));
    }

    function test_onlyTheStrategyOpensSharePools() public {
        PoolKey memory key = _sharePool();
        vm.expectRevert(
            abi.encodeWithSelector(
                CustomRevert.WrappedError.selector,
                address(delistingHook),
                IHooks.beforeInitialize.selector,
                abi.encodeWithSelector(DelistingHook.InvalidInitializer.selector, address(this), strategy),
                abi.encodeWithSelector(Hooks.HookCallFailed.selector)
            )
        );
        pm.initialize(key, TickMath.getSqrtPriceAtTick(0));
        vm.prank(strategy);
        pm.initialize(key, TickMath.getSqrtPriceAtTick(0));
    }

    function test_onlyTheMarketHaltsAndHaltIsPermanent() public {
        PoolKey memory key = _sharePool();
        vm.expectRevert(abi.encodeWithSelector(DelistingHook.OnlyDelister.selector, address(this)));
        delistingHook.halt(key);

        PoolKey memory foreign = _sharePool();
        foreign.hooks = IHooks(address(stockHook));
        vm.expectRevert(DelistingHook.ForeignPool.selector);
        vm.prank(market);
        delistingHook.halt(foreign);

        vm.prank(strategy);
        pm.initialize(key, TickMath.getSqrtPriceAtTick(0));
        vm.prank(market);
        delistingHook.halt(key);
        assertTrue(delistingHook.halted(key.toId()));

        PoolModifyLiquidityTest router = new PoolModifyLiquidityTest(pm);
        vm.expectRevert(
            abi.encodeWithSelector(
                CustomRevert.WrappedError.selector,
                address(delistingHook),
                IHooks.beforeAddLiquidity.selector,
                abi.encodeWithSelector(DelistingHook.PoolIsHalted.selector, key.toId()),
                abi.encodeWithSelector(Hooks.HookCallFailed.selector)
            )
        );
        router.modifyLiquidity(
            key, ModifyLiquidityParams({tickLower: -60, tickUpper: 60, liquidityDelta: 1e18, salt: 0}), ""
        );
    }

    function _sharePool() internal view returns (PoolKey memory) {
        (address c0, address c1) =
            address(usdc) < address(spy) ? (address(usdc), address(spy)) : (address(spy), address(usdc));
        return PoolKey({
            currency0: Currency.wrap(c0),
            currency1: Currency.wrap(c1),
            fee: 3_000,
            tickSpacing: 60,
            hooks: IHooks(address(delistingHook))
        });
    }

    function _uints(uint256 v) internal pure returns (uint256[] memory list) {
        list = new uint256[](1);
        list[0] = v;
    }
}
