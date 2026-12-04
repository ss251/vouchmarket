// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Script, console2} from "forge-std/Script.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {ModifyLiquidityParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {HookMiner} from "@uniswap/v4-periphery/src/utils/HookMiner.sol";
import {IPositionManager} from "@uniswap/v4-periphery/src/interfaces/IPositionManager.sol";
import {LiquidityAmounts} from "@uniswap/v4-periphery/src/libraries/LiquidityAmounts.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

import {TestStock} from "../src/TestStock.sol";
import {VouchPriceFeed} from "../src/VouchPriceFeed.sol";
import {CharterSettlement} from "../src/CharterSettlement.sol";
import {StockPoolHook} from "../src/StockPoolHook.sol";
import {DelistingHook} from "../src/DelistingHook.sol";
import {VouchMarket} from "../src/VouchMarket.sol";
import {VouchPoolSeeder} from "../src/VouchPoolSeeder.sol";
import {ILiquidityLauncher} from "../src/interfaces/ILiquidityLaunchpad.sol";

/// @notice Deploys the plan-v3 market: test USDC and five test stocks, VouchPriceFeed,
///         CharterSettlement, VouchMarket, StockPoolHook and DelistingHook (both CREATE2-mined for
///         BEFORE_INITIALIZE and BEFORE_SWAP, plus BEFORE_ADD_LIQUIDITY on the delisting hook), one stock pool per stock opened at its starting price
///         and seeded full range, and the keeper's starting inventory. Writes every address and pool
///         key to DEPLOYMENTS_OUT under `market`.
///
///         Runs unchanged against Sepolia or an anvil fork of it.
///         Env: DEPLOYER_PRIVATE_KEY, KEEPER, REPORTER; optional DEPLOYMENTS_OUT (default
///         ../deployments/sepolia.json) and STOCK_PRICES (five quote-unit prices for tNVDA, tANT,
///         tSPCX, tCOIN, tSPY; the keeper moves each pool to the reporter's price after deploy).
///
///         forge script script/DeployMarket.s.sol --rpc-url "$SEPOLIA_RPC_URL" --broadcast
contract DeployMarket is Script {
    using PoolIdLibrary for PoolKey;

    // Sepolia: v4 PoolManager and the Liquidity Launchpad (developers.uniswap.org deployments).
    IPoolManager constant POOL_MANAGER = IPoolManager(0xE03A1074c86CFeDd5C142C4F04F1a1536e203543);
    ILiquidityLauncher constant LAUNCHER = ILiquidityLauncher(0x0000FffFBE8efE702c8703aE3477FF5dE3d319C0);
    address constant LBP_STRATEGY = 0x95434E898Af471945Cab33D5064d2aC1A6Ba2000;
    address constant CREATE2_DEPLOYER = 0x4e59b44847b379578588920cA78FbF26c0B4956C;
    IPositionManager constant POSITION_MANAGER = IPositionManager(0x429ba70129df741B2Ca2a85BC3A2a3328e5c09b4);

    uint24 constant STOCK_POOL_FEE = 500;
    int24 constant STOCK_POOL_SPACING = 10;
    uint256 constant SEED_STOCK = 5_000e18;
    uint256 constant KEEPER_USDC = 2_000_000e6;
    uint256 constant KEEPER_STOCK = 10_000e18;

    struct Deployed {
        address usdc;
        address feed;
        address settlement;
        address market;
        address stockHook;
        address delistingHook;
        address seeder;
        address[5] stocks;
        PoolKey[5] pools;
    }

    struct Config {
        uint256 pk;
        address deployer;
        address keeper;
        address reporter;
    }

    function run() external returns (Deployed memory d) {
        Config memory cfg;
        cfg.pk = vm.envUint("DEPLOYER_PRIVATE_KEY");
        cfg.deployer = vm.addr(cfg.pk);
        cfg.keeper = vm.envAddress("KEEPER");
        cfg.reporter = vm.envAddress("REPORTER");
        uint256[] memory prices = vm.envOr("STOCK_PRICES", ",", _defaultPrices());
        require(prices.length == 5, "STOCK_PRICES needs five prices");
        string[5] memory symbols = ["tNVDA", "tANT", "tSPCX", "tCOIN", "tSPY"];

        vm.startBroadcast(cfg.pk);
        _deployCore(d, cfg);
        _deployStocks(d, cfg, symbols, prices);
        vm.stopBroadcast();

        _record(d, symbols, cfg);
    }

    function _deployCore(Deployed memory d, Config memory cfg) internal {
        TestStock usdc = new TestStock("VouchMarket Test USDC", "tUSDC", 6, cfg.deployer);
        VouchPriceFeed feed = new VouchPriceFeed(cfg.deployer);
        feed.setReporter(cfg.reporter, true);
        CharterSettlement settlement = new CharterSettlement(POOL_MANAGER, feed, IERC20(address(usdc)), cfg.deployer);
        VouchMarket market =
            new VouchMarket(LAUNCHER, LBP_STRATEGY, address(usdc), settlement, POSITION_MANAGER, cfg.deployer);
        d.usdc = address(usdc);
        d.feed = address(feed);
        d.settlement = address(settlement);
        d.market = address(market);

        uint160 flags = uint160(Hooks.BEFORE_INITIALIZE_FLAG | Hooks.BEFORE_SWAP_FLAG);
        bytes memory args = abi.encode(POOL_MANAGER, d.settlement, cfg.keeper, cfg.deployer);
        (, bytes32 salt) = HookMiner.find(CREATE2_DEPLOYER, flags, type(StockPoolHook).creationCode, args);
        d.stockHook = address(new StockPoolHook{salt: salt}(POOL_MANAGER, d.settlement, cfg.keeper, cfg.deployer));
        args = abi.encode(POOL_MANAGER, LBP_STRATEGY, d.market, POSITION_MANAGER);
        (, salt) = HookMiner.find(
            CREATE2_DEPLOYER, flags | Hooks.BEFORE_ADD_LIQUIDITY_FLAG, type(DelistingHook).creationCode, args
        );
        d.delistingHook = address(new DelistingHook{salt: salt}(POOL_MANAGER, LBP_STRATEGY, d.market, POSITION_MANAGER));

        settlement.setStockPoolHook(d.stockHook);
        settlement.setDelister(d.market);
        market.setDelistingHook(d.delistingHook);
    }

    function _deployStocks(Deployed memory d, Config memory cfg, string[5] memory symbols, uint256[] memory prices)
        internal
    {
        string[5] memory names = [
            "VouchMarket Test NVIDIA",
            "VouchMarket Test Anthropic",
            "VouchMarket Test SpaceX",
            "VouchMarket Test Coinbase",
            "VouchMarket Test SPY"
        ];
        TestStock usdc = TestStock(d.usdc);
        VouchPoolSeeder seeder = new VouchPoolSeeder(POOL_MANAGER, cfg.deployer);
        d.seeder = address(seeder);
        uint256 seedQuote;
        for (uint256 i; i < 5; ++i) {
            seedQuote += SEED_STOCK * prices[i] / 1e18;
        }
        usdc.mint(cfg.deployer, seedQuote);
        usdc.mint(cfg.keeper, KEEPER_USDC);
        usdc.approve(address(seeder), type(uint256).max);
        for (uint256 i; i < 5; ++i) {
            TestStock stock = new TestStock(names[i], symbols[i], 18, cfg.deployer);
            PoolKey memory key = _key(d.usdc, address(stock), d.stockHook);
            POOL_MANAGER.initialize(key, _sqrtPriceAt(key, address(stock), prices[i]));
            CharterSettlement(d.settlement).registerStockPool(key);
            stock.mint(cfg.keeper, KEEPER_STOCK);
            stock.mint(cfg.deployer, SEED_STOCK);
            stock.approve(address(seeder), type(uint256).max);
            _seed(seeder, key, address(stock), prices[i]);
            d.stocks[i] = address(stock);
            d.pools[i] = key;
        }
    }

    function _defaultPrices() internal pure returns (uint256[] memory p) {
        p = new uint256[](5);
        (p[0], p[1], p[2], p[3], p[4]) = (150e6, 300e6, 400e6, 250e6, 600e6);
    }

    function _key(address usdc, address stock, address hook) internal pure returns (PoolKey memory) {
        (address c0, address c1) = usdc < stock ? (usdc, stock) : (stock, usdc);
        return PoolKey({
            currency0: Currency.wrap(c0),
            currency1: Currency.wrap(c1),
            fee: STOCK_POOL_FEE,
            tickSpacing: STOCK_POOL_SPACING,
            hooks: IHooks(hook)
        });
    }

    function _sqrtPriceAt(PoolKey memory key, address stock, uint256 price) internal pure returns (uint160) {
        bool stockIs0 = Currency.unwrap(key.currency0) == stock;
        (uint256 a0, uint256 a1) = stockIs0 ? (uint256(1e18), price) : (price, uint256(1e18));
        return uint160(Math.sqrt(FullMath.mulDiv(a1, 2 ** 192, a0)));
    }

    function _seed(VouchPoolSeeder seeder, PoolKey memory key, address stock, uint256 price) internal {
        int24 lower = TickMath.minUsableTick(STOCK_POOL_SPACING);
        int24 upper = TickMath.maxUsableTick(STOCK_POOL_SPACING);
        bool stockIs0 = Currency.unwrap(key.currency0) == stock;
        uint256 quoteAmount = SEED_STOCK * price / 1e18;
        uint128 liquidity = LiquidityAmounts.getLiquidityForAmounts(
            _sqrtPriceAt(key, stock, price),
            TickMath.getSqrtPriceAtTick(lower),
            TickMath.getSqrtPriceAtTick(upper),
            stockIs0 ? SEED_STOCK : quoteAmount,
            stockIs0 ? quoteAmount : SEED_STOCK
        );
        seeder.modifyLiquidity(
            key,
            ModifyLiquidityParams({
                tickLower: lower, tickUpper: upper, liquidityDelta: int256(uint256(liquidity)), salt: 0
            })
        );
    }

    function _record(Deployed memory d, string[5] memory symbols, Config memory cfg) internal {
        string memory o = "market";
        vm.serializeUint(o, "chainId", block.chainid);
        vm.serializeAddress(o, "deployer", cfg.deployer);
        vm.serializeAddress(o, "keeper", cfg.keeper);
        vm.serializeAddress(o, "reporter", cfg.reporter);
        vm.serializeAddress(o, "tUSDC", d.usdc);
        vm.serializeAddress(o, "VouchPriceFeed", d.feed);
        vm.serializeAddress(o, "CharterSettlement", d.settlement);
        vm.serializeAddress(o, "VouchMarket", d.market);
        vm.serializeAddress(o, "StockPoolHook", d.stockHook);
        vm.serializeAddress(o, "DelistingHook", d.delistingHook);
        vm.serializeAddress(o, "VouchPoolSeeder", d.seeder);
        vm.serializeAddress(o, "PoolManager", address(POOL_MANAGER));
        vm.serializeAddress(o, "LiquidityLauncher", address(LAUNCHER));
        vm.serializeAddress(o, "LBPStrategy", LBP_STRATEGY);
        string memory pools = "pools";
        string memory poolsJson;
        for (uint256 i; i < 5; ++i) {
            vm.serializeAddress(o, symbols[i], d.stocks[i]);
            string memory p = symbols[i];
            PoolKey memory k = d.pools[i];
            vm.serializeAddress(p, "currency0", Currency.unwrap(k.currency0));
            vm.serializeAddress(p, "currency1", Currency.unwrap(k.currency1));
            vm.serializeUint(p, "fee", k.fee);
            vm.serializeInt(p, "tickSpacing", k.tickSpacing);
            vm.serializeAddress(p, "hooks", address(k.hooks));
            string memory pj = vm.serializeBytes32(p, "poolId", PoolId.unwrap(k.toId()));
            poolsJson = vm.serializeString(pools, symbols[i], pj);
        }
        string memory json = vm.serializeString(o, "stockPools", poolsJson);

        string memory path = vm.envOr("DEPLOYMENTS_OUT", string("../deployments/sepolia.json"));
        if (vm.isFile(path) && vm.keyExistsJson(vm.readFile(path), ".market")) {
            vm.writeJson(json, path, ".market");
        } else if (vm.isFile(path)) {
            string memory root = vm.readFile(path);
            vm.writeJson(_insertKey(root, json), path);
        } else {
            vm.writeJson(vm.serializeString("root", "market", json), path);
        }
        console2.log("VouchMarket", d.market);
        console2.log("CharterSettlement", d.settlement);
        console2.log("written to", path);
    }

    /// @dev Adds `"market": json` to an existing top-level JSON object.
    function _insertKey(string memory root, string memory json) internal pure returns (string memory) {
        bytes memory r = bytes(root);
        uint256 end = r.length;
        while (end > 0 && r[end - 1] != "}") --end;
        require(end > 0, "deployments file is not a JSON object");
        bytes memory head = new bytes(end - 1);
        for (uint256 i; i < end - 1; ++i) {
            head[i] = r[i];
        }
        return string.concat(string(head), ',\n  "market": ', json, "\n}\n");
    }
}
