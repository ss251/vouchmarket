// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {PoolManager} from "@uniswap/v4-core/src/PoolManager.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {ModifyLiquidityParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {LiquidityAmounts} from "@uniswap/v4-periphery/src/libraries/LiquidityAmounts.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

import {TestStock} from "../../src/TestStock.sol";
import {VouchPriceFeed} from "../../src/VouchPriceFeed.sol";
import {CharterSettlement} from "../../src/CharterSettlement.sol";
import {StockPoolHook} from "../../src/StockPoolHook.sol";
import {VouchPoolSeeder} from "../../src/VouchPoolSeeder.sol";
import {ContractAccount} from "./ContractAccount.t.sol";

/// @notice A local PoolManager with tNVDA and tCOIN stock pools held at the reporter's price, a
///         CharterSettlement wired to them, and a contract-account treasury.
abstract contract CharterFixture is Test {
    using PoolIdLibrary for PoolKey;
    using StateLibrary for IPoolManager;

    uint24 constant STOCK_POOL_FEE = 500;
    int24 constant STOCK_POOL_SPACING = 10;
    uint128 constant NVDA_PRICE = 150e6;
    uint128 constant COIN_PRICE = 250e6;

    address deployer = makeAddr("deployer");
    address keeper = makeAddr("keeper");
    address reporter = makeAddr("reporter");
    address guardian = makeAddr("guardian");
    address agent = makeAddr("agent");
    address delister = makeAddr("delister");

    IPoolManager pm;
    TestStock usdc;
    TestStock nvda;
    TestStock coin;
    TestStock spy;
    VouchPriceFeed feed;
    CharterSettlement settlement;
    StockPoolHook stockHook;
    VouchPoolSeeder seeder;
    ContractAccount treasury;
    PoolKey nvdaPool;
    PoolKey coinPool;

    function setUp() public virtual {
        pm = new PoolManager(address(this));
        vm.startPrank(deployer);
        usdc = new TestStock("VouchMarket Test USDC", "tUSDC", 6, deployer);
        nvda = new TestStock("VouchMarket Test NVIDIA", "tNVDA", 18, deployer);
        coin = new TestStock("VouchMarket Test Coinbase", "tCOIN", 18, deployer);
        spy = new TestStock("VouchMarket Test SPY", "tSPY", 18, deployer);
        feed = new VouchPriceFeed(deployer);
        feed.setReporter(reporter, true);
        settlement = new CharterSettlement(pm, feed, IERC20(address(usdc)), deployer);
        vm.stopPrank();

        address hookAddr =
            address(uint160(Hooks.BEFORE_INITIALIZE_FLAG | Hooks.BEFORE_SWAP_FLAG) | (uint160(0x5701) << 144));
        deployCodeTo("StockPoolHook.sol:StockPoolHook", abi.encode(pm, address(settlement), keeper, deployer), hookAddr);
        stockHook = StockPoolHook(hookAddr);

        vm.startPrank(deployer);
        settlement.setStockPoolHook(hookAddr);
        settlement.setDelister(delister);
        nvdaPool = stockPoolKey(address(nvda));
        coinPool = stockPoolKey(address(coin));
        pm.initialize(nvdaPool, sqrtPriceAt(nvdaPool, address(nvda), NVDA_PRICE));
        pm.initialize(coinPool, sqrtPriceAt(coinPool, address(coin), COIN_PRICE));
        settlement.registerStockPool(nvdaPool);
        settlement.registerStockPool(coinPool);
        usdc.mint(keeper, 10_000_000e6);
        nvda.mint(keeper, 50_000e18);
        coin.mint(keeper, 50_000e18);
        vm.stopPrank();

        seeder = new VouchPoolSeeder(pm, keeper);
        vm.startPrank(keeper);
        usdc.approve(address(seeder), type(uint256).max);
        nvda.approve(address(seeder), type(uint256).max);
        coin.approve(address(seeder), type(uint256).max);
        usdc.approve(address(stockHook), type(uint256).max);
        nvda.approve(address(stockHook), type(uint256).max);
        seed(nvdaPool, 10_000e18, 1_500_000e6, address(nvda));
        seed(coinPool, 6_000e18, 1_500_000e6, address(coin));
        vm.stopPrank();

        treasury = new ContractAccount(agent);
        vm.startPrank(deployer);
        settlement.approveTreasury(address(treasury));
        usdc.mint(address(treasury), 10_000e6);
        vm.stopPrank();
        vm.startPrank(agent);
        treasury.execute(address(usdc), abi.encodeCall(IERC20.approve, (address(settlement), type(uint256).max)));
        treasury.execute(address(nvda), abi.encodeCall(IERC20.approve, (address(settlement), type(uint256).max)));
        treasury.execute(address(coin), abi.encodeCall(IERC20.approve, (address(settlement), type(uint256).max)));
        vm.stopPrank();
    }

    function defaultCharter() internal view returns (CharterSettlement.Charter memory c) {
        address[] memory assets = new address[](2);
        (assets[0], assets[1]) = (address(nvda), address(coin));
        c = CharterSettlement.Charter({
            guardian: guardian,
            expiry: uint64(block.timestamp + 30 days),
            maxTradeQuote: 1_000e6,
            dailyLimitQuote: 3_000e6,
            maxWeightBps: 4_000,
            bandBpsOpen: 100,
            bandBpsClosed: 300,
            maxPriceAge: 15 minutes,
            navFloorPerShare: 0.5e6,
            assets: assets
        });
    }

    function adopt(CharterSettlement.Charter memory c) internal returns (bytes32) {
        vm.prank(agent);
        bytes memory ret = treasury.execute(address(settlement), abi.encodeCall(CharterSettlement.adoptCharter, (c)));
        if (ret.length == 32) return abi.decode(ret, (bytes32));
    }

    function postPrices(bool marketOpen) internal {
        address[] memory assets = new address[](2);
        uint256[] memory prices = new uint256[](2);
        (assets[0], assets[1]) = (address(nvda), address(coin));
        (prices[0], prices[1]) = (NVDA_PRICE, COIN_PRICE);
        vm.prank(reporter);
        feed.post(assets, prices, uint64(block.timestamp), marketOpen);
    }

    function trade(address asset, bool buy, uint256 amountIn) internal returns (uint256 got) {
        vm.prank(agent);
        bytes memory ret =
            treasury.execute(address(settlement), abi.encodeCall(CharterSettlement.trade, (asset, buy, amountIn, 0)));
        if (ret.length == 32) got = abi.decode(ret, (uint256));
    }

    function _one(address a) internal pure returns (address[] memory list) {
        list = new address[](1);
        list[0] = a;
    }

    function stockPoolKey(address asset) internal view returns (PoolKey memory) {
        (address c0, address c1) = address(usdc) < asset ? (address(usdc), asset) : (asset, address(usdc));
        return PoolKey({
            currency0: Currency.wrap(c0),
            currency1: Currency.wrap(c1),
            fee: STOCK_POOL_FEE,
            tickSpacing: STOCK_POOL_SPACING,
            hooks: IHooks(address(stockHook))
        });
    }

    /// @dev sqrt(amount1 / amount0) in Q96 for `price` quote units per whole 18-decimal asset.
    function sqrtPriceAt(PoolKey memory key, address asset, uint256 price) internal pure returns (uint160) {
        bool assetIs0 = Currency.unwrap(key.currency0) == asset;
        (uint256 a0, uint256 a1) = assetIs0 ? (uint256(1e18), price) : (price, uint256(1e18));
        return uint160(Math.sqrt(FullMath.mulDiv(a1, 2 ** 192, a0)));
    }

    function seed(PoolKey memory key, uint256 assetAmount, uint256 quoteAmount, address asset) internal {
        (uint160 sqrtPriceX96,,,) = pm.getSlot0(key.toId());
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
