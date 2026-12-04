// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {CharterSettlement} from "../src/CharterSettlement.sol";
import {CharterFixture} from "./utils/CharterFixture.t.sol";
import {ContractAccount} from "./utils/ContractAccount.t.sol";

contract CharterSettlementTest is CharterFixture {
    // ---------------------------------------------------------------- wiring

    function test_onlyRegistrarRegistersPools() public {
        vm.expectRevert(abi.encodeWithSelector(CharterSettlement.OnlyRegistrar.selector, address(this)));
        settlement.registerStockPool(stockPoolKey(address(spy)));
    }

    function test_poolRegisteredOncePerAsset() public {
        vm.expectRevert(CharterSettlement.AlreadySet.selector);
        vm.prank(deployer);
        settlement.registerStockPool(nvdaPool);
    }

    function test_poolMustUseTheStockHook() public {
        PoolKey memory key = stockPoolKey(address(spy));
        key.hooks = IHooks(address(0));
        vm.expectRevert(CharterSettlement.InvalidPool.selector);
        vm.prank(deployer);
        settlement.registerStockPool(key);
    }

    function test_hookAndDelisterSetOnce() public {
        vm.startPrank(deployer);
        vm.expectRevert(CharterSettlement.AlreadySet.selector);
        settlement.setStockPoolHook(address(1));
        vm.expectRevert(CharterSettlement.AlreadySet.selector);
        settlement.setDelister(address(1));
        vm.stopPrank();
    }

    // ---------------------------------------------------------------- charter

    function test_adoptsCharterOnceAndRecordsItsHash() public {
        CharterSettlement.Charter memory c = defaultCharter();
        bytes32 hash = adopt(c);
        assertEq(hash, keccak256(abi.encode(c)));
        assertEq(settlement.charterHash(address(treasury)), hash);
        assertTrue(settlement.allowedAsset(address(treasury), address(nvda)));
        assertFalse(settlement.allowedAsset(address(treasury), address(spy)));

        c.maxTradeQuote = 1_000_000e6;
        vm.expectRevert(abi.encodeWithSelector(CharterSettlement.CharterAlreadyAdopted.selector, address(treasury)));
        adopt(c);
    }

    function test_onlyApprovedTreasuriesAdoptCharters() public {
        ContractAccount other = new ContractAccount(agent);
        CharterSettlement.Charter memory c = defaultCharter();
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(CharterSettlement.TreasuryNotApproved.selector, address(other)));
        other.execute(address(settlement), abi.encodeCall(CharterSettlement.adoptCharter, (c)));

        vm.expectRevert(abi.encodeWithSelector(CharterSettlement.OnlyRegistrar.selector, address(this)));
        settlement.approveTreasury(address(other));

        vm.prank(delister);
        settlement.approveTreasury(address(other));
        vm.prank(agent);
        other.execute(address(settlement), abi.encodeCall(CharterSettlement.adoptCharter, (c)));
        assertEq(settlement.charterHash(address(other)), keccak256(abi.encode(c)));
    }

    function test_refusesInvalidCharters() public {
        CharterSettlement.Charter memory c = defaultCharter();
        c.guardian = address(0);
        _expectInvalid(c);

        c = defaultCharter();
        c.guardian = address(treasury);
        _expectInvalid(c);

        c = defaultCharter();
        c.expiry = uint64(block.timestamp);
        _expectInvalid(c);

        c = defaultCharter();
        c.dailyLimitQuote = c.maxTradeQuote - 1;
        _expectInvalid(c);

        c = defaultCharter();
        c.bandBpsClosed = 2_001;
        _expectInvalid(c);

        c = defaultCharter();
        c.maxWeightBps = 10_001;
        _expectInvalid(c);

        c = defaultCharter();
        c.assets[1] = address(spy);
        _expectInvalid(c);

        c = defaultCharter();
        c.assets[1] = address(nvda);
        _expectInvalid(c);
    }

    function _expectInvalid(CharterSettlement.Charter memory c) internal {
        vm.expectRevert(CharterSettlement.InvalidCharter.selector);
        adopt(c);
    }

    // ---------------------------------------------------------------- path a

    function test_buysAndSellsAtTheReporterPrice() public {
        adopt(defaultCharter());
        postPrices(true);
        uint256 got = trade(address(nvda), true, 900e6);
        assertApproxEqRel(900e6 * 1e18 / got, NVDA_PRICE, 0.01e18);
        uint256 back = trade(address(nvda), false, got);
        assertApproxEqRel(back, 900e6, 0.01e18);
    }

    function test_refusesWithoutCharter() public {
        postPrices(true);
        vm.expectRevert(abi.encodeWithSelector(CharterSettlement.NoCharter.selector, address(treasury)));
        trade(address(nvda), true, 100e6);
    }

    function test_refusesOverTradeLimitAndOutsideAsset() public {
        adopt(defaultCharter());
        postPrices(true);
        vm.expectRevert(abi.encodeWithSelector(CharterSettlement.OverTradeLimit.selector, 1_001e6, 1_000e6));
        trade(address(nvda), true, 1_001e6);
        vm.expectRevert(abi.encodeWithSelector(CharterSettlement.AssetNotInCharter.selector, address(spy)));
        trade(address(spy), true, 100e6);
    }

    function test_sellLimitCountsAtTheReporterPrice() public {
        adopt(defaultCharter());
        postPrices(true);
        vm.prank(deployer);
        nvda.mint(address(treasury), 10e18);
        vm.expectRevert(abi.encodeWithSelector(CharterSettlement.OverTradeLimit.selector, 1_500e6, 1_000e6));
        trade(address(nvda), false, 10e18);
    }

    function test_refusesOverDailyLimit() public {
        adopt(defaultCharter());
        postPrices(true);
        trade(address(nvda), true, 1_000e6);
        trade(address(coin), true, 1_000e6);
        trade(address(nvda), true, 900e6);
        vm.expectRevert(abi.encodeWithSelector(CharterSettlement.OverDailyLimit.selector, 3_000e6 + 1, 3_000e6));
        trade(address(coin), true, 100e6 + 1);
    }

    function test_dailyLimitResetsNextDay() public {
        adopt(defaultCharter());
        postPrices(true);
        trade(address(nvda), true, 1_000e6);
        trade(address(coin), true, 1_000e6);
        trade(address(nvda), true, 1_000e6);
        vm.warp(block.timestamp + 1 days);
        postPrices(true);
        assertGt(trade(address(coin), true, 100e6), 0);
    }

    function test_refusesOverWeight() public {
        CharterSettlement.Charter memory c = defaultCharter();
        c.maxWeightBps = 1_500;
        adopt(c);
        postPrices(true);
        trade(address(nvda), true, 1_000e6);
        vm.expectPartialRevert(CharterSettlement.OverWeight.selector);
        trade(address(nvda), true, 1_000e6);
    }

    function test_refusesStaleAndAgedPrices() public {
        adopt(defaultCharter());
        vm.expectRevert(abi.encodeWithSelector(CharterSettlement.PriceStale.selector, address(nvda)));
        trade(address(nvda), true, 100e6);

        postPrices(true);
        vm.prank(reporter);
        feed.markStale(_one(address(nvda)));
        vm.expectRevert(abi.encodeWithSelector(CharterSettlement.PriceStale.selector, address(nvda)));
        trade(address(nvda), true, 100e6);

        postPrices(true);
        vm.warp(block.timestamp + 15 minutes + 1);
        vm.expectRevert(abi.encodeWithSelector(CharterSettlement.PriceStale.selector, address(nvda)));
        trade(address(nvda), true, 100e6);
    }

    function test_bandIsTighterWhileMarketIsOpen() public {
        adopt(defaultCharter());
        address[] memory assets = new address[](1);
        uint256[] memory prices = new uint256[](1);
        assets[0] = address(nvda);
        prices[0] = NVDA_PRICE * 98 / 100;

        vm.prank(reporter);
        feed.post(assets, prices, uint64(block.timestamp), true);
        vm.expectPartialRevert(CharterSettlement.PriceOutOfBand.selector);
        trade(address(nvda), true, 100e6);

        vm.prank(reporter);
        feed.post(assets, prices, uint64(block.timestamp), false);
        assertGt(trade(address(nvda), true, 100e6), 0, "3% closed-market band admits a 2% gap");
    }

    function test_refusesExpiredCharter() public {
        CharterSettlement.Charter memory c = defaultCharter();
        adopt(c);
        vm.warp(c.expiry);
        postPrices(true);
        vm.expectRevert(abi.encodeWithSelector(CharterSettlement.CharterExpired.selector, address(treasury), c.expiry));
        trade(address(nvda), true, 100e6);
    }

    // ---------------------------------------------------------------- path b

    function test_heldTradeCanBeCancelled() public {
        adopt(defaultCharter());
        postPrices(true);
        vm.prank(agent);
        uint256 id = abi.decode(
            treasury.execute(
                address(settlement), abi.encodeCall(CharterSettlement.requestTrade, (address(nvda), true, 2_000e6, 0))
            ),
            (uint256)
        );
        vm.expectRevert(abi.encodeWithSelector(CharterSettlement.OnlyTreasuryOrGuardian.selector, address(this)));
        settlement.cancelTrade(id);
        vm.prank(guardian);
        settlement.cancelTrade(id);
        vm.expectRevert(abi.encodeWithSelector(CharterSettlement.HeldTradeClosed.selector, id));
        vm.prank(guardian);
        settlement.approveTrade(id);
    }

    function test_heldTradeRechecksAtApproval() public {
        adopt(defaultCharter());
        postPrices(true);
        vm.prank(agent);
        uint256 id = abi.decode(
            treasury.execute(
                address(settlement), abi.encodeCall(CharterSettlement.requestTrade, (address(nvda), true, 2_000e6, 0))
            ),
            (uint256)
        );
        vm.warp(block.timestamp + 1 hours);
        vm.expectRevert(abi.encodeWithSelector(CharterSettlement.PriceStale.selector, address(nvda)));
        vm.prank(guardian);
        settlement.approveTrade(id);
    }

    // ---------------------------------------------------------------- halt and delisting

    function test_guardianHaltsAndResumes() public {
        adopt(defaultCharter());
        postPrices(true);
        vm.expectRevert(abi.encodeWithSelector(CharterSettlement.OnlyGuardian.selector, agent));
        vm.prank(agent);
        settlement.halt(address(treasury));

        vm.prank(guardian);
        settlement.halt(address(treasury));
        vm.expectRevert(abi.encodeWithSelector(CharterSettlement.TreasuryHalted.selector, address(treasury)));
        trade(address(nvda), true, 100e6);

        vm.prank(guardian);
        settlement.resume(address(treasury));
        assertGt(trade(address(nvda), true, 100e6), 0);
    }

    function test_guardianLiquidatesInParts() public {
        adopt(defaultCharter());
        postPrices(true);
        uint256 held = trade(address(nvda), true, 900e6);
        vm.prank(delister);
        settlement.markDelisted(address(treasury));

        vm.expectRevert(abi.encodeWithSelector(CharterSettlement.OnlyGuardian.selector, address(this)));
        settlement.liquidatePart(address(treasury), address(nvda), held / 2, 0);

        vm.startPrank(guardian);
        vm.expectRevert(CharterSettlement.ZeroAmount.selector);
        settlement.liquidatePart(address(treasury), address(nvda), 0, 0);
        uint256 first = settlement.liquidatePart(address(treasury), address(nvda), held / 2, 0);
        assertEq(nvda.balanceOf(address(treasury)), held - held / 2, "half sold");
        uint256 second = settlement.liquidate(address(treasury), address(nvda), 0);
        vm.stopPrank();
        assertEq(nvda.balanceOf(address(treasury)), 0, "the rest sold");
        assertApproxEqRel(first + second, 900e6, 0.01e18, "both parts sold near the reporter's price");
    }

    function test_delistingHaltsForGood() public {
        adopt(defaultCharter());
        vm.expectRevert(abi.encodeWithSelector(CharterSettlement.OnlyDelister.selector, address(this)));
        settlement.markDelisted(address(treasury));

        vm.prank(delister);
        settlement.markDelisted(address(treasury));
        vm.expectRevert(abi.encodeWithSelector(CharterSettlement.TreasuryHalted.selector, address(treasury)));
        vm.prank(guardian);
        settlement.resume(address(treasury));
    }

    function test_onlyTheTreasuryReceivesTradeOutput() public {
        adopt(defaultCharter());
        postPrices(true);
        uint256 before = IERC20(address(usdc)).balanceOf(address(treasury));
        uint256 got = trade(address(nvda), true, 500e6);
        assertEq(nvda.balanceOf(address(treasury)), got);
        assertEq(IERC20(address(usdc)).balanceOf(address(treasury)), before - 500e6);
        assertEq(nvda.balanceOf(address(settlement)), 0);
        assertEq(usdc.balanceOf(address(settlement)), 0);
    }

    function test_navCountsQuoteAndCharterAssets() public {
        adopt(defaultCharter());
        postPrices(true);
        vm.prank(deployer);
        nvda.mint(address(treasury), 2e18);
        assertEq(settlement.navOf(address(treasury)), 10_000e6 + 300e6);
    }
}
