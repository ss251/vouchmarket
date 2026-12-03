// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {ModifyLiquidityParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {VouchPoolSeeder} from "../src/VouchPoolSeeder.sol";
import {VouchFixture} from "./utils/VouchFixture.t.sol";

contract VouchPoolSeederTest is VouchFixture {
    using StateLibrary for *;

    VouchPoolSeeder seeder;
    address owner = makeAddr("lpOwner");

    function setUp() public {
        setUpVouch();
        seeder = new VouchPoolSeeder(manager, owner);
        buyerToken.mint(owner, 100 ether);
        sellerToken.mint(owner, 100 ether);
        vm.startPrank(owner);
        buyerToken.approve(address(seeder), type(uint256).max);
        sellerToken.approve(address(seeder), type(uint256).max);
        vm.stopPrank();
    }

    function _params(int256 delta) internal pure returns (ModifyLiquidityParams memory) {
        return ModifyLiquidityParams({tickLower: -600, tickUpper: 600, liquidityDelta: delta, salt: 0});
    }

    function test_ownerAddsAndRemoves() public {
        uint128 before = manager.getLiquidity(hookPool.toId());
        vm.prank(owner);
        seeder.modifyLiquidity(hookPool, _params(1e18));
        assertEq(manager.getLiquidity(hookPool.toId()), before + 1e18);
        uint256 b0 = buyerToken.balanceOf(owner);
        vm.prank(owner);
        seeder.modifyLiquidity(hookPool, _params(-1e18));
        assertEq(manager.getLiquidity(hookPool.toId()), before);
        assertGt(buyerToken.balanceOf(owner), b0, "tokens come back to the owner");
        assertEq(buyerToken.balanceOf(address(seeder)), 0);
    }

    /// Nobody else can remove the seeded position (the shared test router allows exactly that).
    function test_othersCannotTouchThePosition() public {
        vm.prank(owner);
        seeder.modifyLiquidity(hookPool, _params(1e18));
        vm.prank(makeAddr("attacker"));
        vm.expectRevert(VouchPoolSeeder.OnlyOwner.selector);
        seeder.modifyLiquidity(hookPool, _params(-1e18));
    }

    function test_onlyPoolManagerCallsBack() public {
        vm.expectRevert(VouchPoolSeeder.OnlyPoolManager.selector);
        seeder.unlockCallback("");
    }
}
