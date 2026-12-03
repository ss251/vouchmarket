// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {CustomRevert} from "@uniswap/v4-core/src/libraries/CustomRevert.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {PoolSwapTest} from "@uniswap/v4-core/src/test/PoolSwapTest.sol";
import {BaseHook} from "@openzeppelin/uniswap-hooks/base/BaseHook.sol";
import {ImmutableState} from "@uniswap/v4-periphery/src/base/ImmutableState.sol";

import {VouchHook} from "../src/VouchHook.sol";
import {PayeeRulesLib} from "../src/libraries/PayeeRulesLib.sol";
import {ENSv2ReaderLib} from "../src/libraries/ENSv2ReaderLib.sol";
import {ENSIP31ParserLib} from "../src/libraries/ENSIP31ParserLib.sol";
import {VouchFixture} from "./utils/VouchFixture.t.sol";

/// @notice Hook rules exercised through a real PoolManager. `routerHook` is a second VouchHook
///         whose trusted settlement is the v4 test swap router, so each rule can be driven by a
///         plain swap and observed as PoolManager's wrapped revert.
contract VouchHookTest is VouchFixture {
    VouchHook routerHook;
    PoolKey routerPool;

    function setUp() public {
        setUpVouch();
        address addr =
            address(uint160(Hooks.BEFORE_INITIALIZE_FLAG | Hooks.BEFORE_SWAP_FLAG) | (uint160(0x5555) << 144));
        deployCodeTo(
            "VouchHook.sol:VouchHook", abi.encode(manager, ens, address(swapRouter), quoter, address(this)), addr
        );
        routerHook = VouchHook(addr);
        (routerPool,) = initPoolAndAddLiquidity(currency0, currency1, IHooks(addr), 3000, SQRT_PRICE_1_1);
    }

    function _exactOut(bool zeroForOne, uint256 amountOut) internal pure returns (SwapParams memory) {
        return SwapParams({
            zeroForOne: zeroForOne,
            amountSpecified: int256(amountOut),
            sqrtPriceLimitX96: zeroForOne ? TickMath.MIN_SQRT_PRICE + 1 : TickMath.MAX_SQRT_PRICE - 1
        });
    }

    function _swap(PoolKey memory k, SwapParams memory params, bytes memory hookData) internal {
        swapRouter.swap(k, params, PoolSwapTest.TestSettings({takeClaims: false, settleUsingBurn: false}), hookData);
    }

    function _expectWrapped(address hookAddr, bytes memory inner) internal {
        vm.expectRevert(
            abi.encodeWithSelector(
                CustomRevert.WrappedError.selector,
                hookAddr,
                IHooks.beforeSwap.selector,
                inner,
                abi.encodeWithSelector(Hooks.HookCallFailed.selector)
            )
        );
    }

    // zeroForOne = true pays out currency1 (sellerToken), which seller accepts.
    function _sellerData() internal view returns (bytes memory) {
        return abi.encode(dns(SELLER), bytes32("k1"));
    }

    function test_permissionsAndAddressBits() public view {
        Hooks.Permissions memory p = hook.getHookPermissions();
        assertTrue(p.beforeSwap);
        assertTrue(p.beforeInitialize);
        assertFalse(p.beforeSwapReturnDelta);
        assertFalse(p.afterSwap);
        assertFalse(p.beforeAddLiquidity);
        assertEq(uint160(address(hook)) & Hooks.ALL_HOOK_MASK, Hooks.BEFORE_INITIALIZE_FLAG | Hooks.BEFORE_SWAP_FLAG);
    }

    /// Only the pool creator can create VouchHook pools, so nobody can route payments through a
    /// pool built with an extreme fee or price.
    function test_onlyPoolCreatorInitializes() public {
        PoolKey memory k = PoolKey(currency0, currency1, 500, 10, IHooks(address(hook)));
        vm.prank(makeAddr("attacker"));
        vm.expectRevert(
            abi.encodeWithSelector(
                CustomRevert.WrappedError.selector,
                address(hook),
                IHooks.beforeInitialize.selector,
                abi.encodeWithSelector(VouchHook.UnauthorizedPoolCreator.selector, makeAddr("attacker")),
                abi.encodeWithSelector(Hooks.HookCallFailed.selector)
            )
        );
        manager.initialize(k, SQRT_PRICE_1_1);
    }

    function test_poolFeeCapped() public {
        PoolKey memory k = PoolKey(currency0, currency1, 990_000, 60, IHooks(address(hook)));
        vm.expectRevert(
            abi.encodeWithSelector(
                CustomRevert.WrappedError.selector,
                address(hook),
                IHooks.beforeInitialize.selector,
                abi.encodeWithSelector(VouchHook.PoolFeeTooHigh.selector, uint24(990_000)),
                abi.encodeWithSelector(Hooks.HookCallFailed.selector)
            )
        );
        manager.initialize(k, SQRT_PRICE_1_1);
    }

    function test_swapFromAnyOtherRouterIsRejected() public {
        _expectWrapped(
            address(hook), abi.encodeWithSelector(VouchHook.UnauthorizedSettlement.selector, address(swapRouter))
        );
        _swap(hookPool, _exactOut(true, 1e15), _sellerData());
    }

    function test_exactInputIsRejected() public {
        SwapParams memory params =
            SwapParams({zeroForOne: true, amountSpecified: -1e15, sqrtPriceLimitX96: TickMath.MIN_SQRT_PRICE + 1});
        _expectWrapped(address(routerHook), abi.encodeWithSelector(VouchHook.ExactOutputRequired.selector));
        _swap(routerPool, params, _sellerData());
    }

    /// Transient storage lives for one transaction, so each lock flow runs inside one external
    /// call (forge's isolated gas-report mode makes every top-level call its own transaction).
    function test_authorizedSwapLocksResolvedPayee() public {
        this.lockFlow();
    }

    function lockFlow() external {
        vm.expectEmit(true, true, true, true, address(routerHook));
        emit VouchHook.NameBoundSwapAuthorized(
            ens.namehash(dns(SELLER)), seller, address(sellerToken), 1e15, bytes32("k1")
        );
        _swap(routerPool, _exactOut(true, 1e15), _sellerData());

        // Only the trusted settlement can read the lock, and only with the matching key.
        vm.expectRevert(abi.encodeWithSelector(VouchHook.UnauthorizedSettlement.selector, address(this)));
        routerHook.consumeLockedPayee(bytes32("k1"));

        vm.prank(address(swapRouter));
        vm.expectRevert(abi.encodeWithSelector(VouchHook.LockedPayeeMismatch.selector, bytes32("k2"), bytes32("k1")));
        routerHook.consumeLockedPayee(bytes32("k2"));

        vm.prank(address(swapRouter));
        (address payee, bytes32 node) = routerHook.consumeLockedPayee(bytes32("k1"));
        assertEq(payee, seller);
        assertEq(node, ens.namehash(dns(SELLER)));

        // The lock is single use.
        vm.prank(address(swapRouter));
        vm.expectRevert(abi.encodeWithSelector(VouchHook.LockedPayeeMismatch.selector, bytes32("k1"), bytes32(0)));
        routerHook.consumeLockedPayee(bytes32("k1"));
    }

    function test_unconsumedLockBlocksTheNextSwap() public {
        this.unconsumedFlow();
    }

    function unconsumedFlow() external {
        _swap(routerPool, _exactOut(true, 1e15), _sellerData());
        _expectWrapped(address(routerHook), abi.encodeWithSelector(VouchHook.LockNotConsumed.selector, bytes32("k1")));
        _swap(routerPool, _exactOut(true, 1e15), abi.encode(dns(SELLER), bytes32("k2")));
    }

    function test_rejectsTokenTheNameDoesNotAccept() public {
        // zeroForOne = false pays out currency0 (buyerToken); seller lists only sellerToken.
        _expectWrapped(
            address(routerHook),
            abi.encodeWithSelector(
                VouchHook.PaymentPreferenceMismatch.selector, ens.namehash(dns(SELLER)), address(buyerToken)
            )
        );
        _swap(routerPool, _exactOut(false, 1e15), _sellerData());
    }

    function test_rejectsPausedName() public {
        ens.setData(dns(SELLER), "vouch-status", hex"00");
        _expectWrapped(
            address(routerHook),
            abi.encodeWithSelector(VouchHook.PayeePausedOrRevoked.selector, ens.namehash(dns(SELLER)))
        );
        _swap(routerPool, _exactOut(true, 1e15), _sellerData());
    }

    function test_rejectsUnregisteredName() public {
        bytes memory nobody = dns("nobody.payrun.eth");
        _expectWrapped(address(routerHook), abi.encodeWithSelector(VouchHook.NoEnsResolver.selector, nobody));
        _swap(routerPool, _exactOut(true, 1e15), abi.encode(nobody, bytes32("k")));
    }

    function test_rejectsEmptyAddress() public {
        ens.setAddr(dns(SELLER), address(0));
        _expectWrapped(
            address(routerHook), abi.encodeWithSelector(VouchHook.EmptyPayeeAddress.selector, ens.namehash(dns(SELLER)))
        );
        _swap(routerPool, _exactOut(true, 1e15), _sellerData());
    }

    function test_rejectsMalformedPreference() public {
        ens.setData(dns(SELLER), "payment-preference", hex"00010000");
        _expectWrapped(
            address(routerHook),
            abi.encodeWithSelector(VouchHook.MalformedPaymentPreference.selector, ens.namehash(dns(SELLER)))
        );
        _swap(routerPool, _exactOut(true, 1e15), _sellerData());
    }

    function test_rejectsBrokenResolver() public {
        ens.setFlags(false, true, false);
        _expectWrapped(
            address(routerHook),
            abi.encodeWithSelector(VouchHook.ResolverReadFailed.selector, ens.namehash(dns(SELLER)))
        );
        _swap(routerPool, _exactOut(true, 1e15), _sellerData());
    }

    function test_quoterMayQuoteWithoutLocking() public {
        vm.prank(address(manager));
        (bytes4 sel,,) = hook.beforeSwap(quoter, hookPool, _exactOut(true, 1e15), _sellerData());
        assertEq(sel, BaseHook.beforeSwap.selector);
        // Nothing was locked: the settlement finds no pending payee.
        vm.prank(address(settlement));
        vm.expectRevert(abi.encodeWithSelector(VouchHook.LockedPayeeMismatch.selector, bytes32("k1"), bytes32(0)));
        hook.consumeLockedPayee(bytes32("k1"));
    }

    function test_onlyPoolManagerCanCallHook() public {
        vm.expectRevert(ImmutableState.NotPoolManager.selector);
        hook.beforeSwap(address(settlement), hookPool, _exactOut(true, 1e15), _sellerData());
    }

    function test_previewMatchesRules() public {
        (PayeeRulesLib.Refusal r, ENSv2ReaderLib.Payee memory p) = hook.previewPayee(dns(SELLER), address(sellerToken));
        assertEq(uint8(r), uint8(PayeeRulesLib.Refusal.None));
        assertEq(p.addr, seller);
        (r,) = hook.previewPayee(dns(SELLER), address(buyerToken));
        assertEq(uint8(r), uint8(PayeeRulesLib.Refusal.PaymentPreferenceMismatch));
    }

    /// Fuzz: for any token the hook is asked to pay out, it admits the swap exactly when the
    /// name's preference record accepts that token.
    function testFuzz_admitsOnlyListedTokens(bool listTreasury, bool listPayout, bool zeroForOne) public {
        bytes memory pref;
        if (listTreasury) pref = bytes.concat(pref, ENSIP31ParserLib.encodeEvm(block.chainid, address(buyerToken)));
        if (listPayout) pref = bytes.concat(pref, ENSIP31ParserLib.encodeEvm(block.chainid, address(sellerToken)));
        ens.setData(dns(SELLER), "payment-preference", pref);
        bool accepts = pref.length == 0 || (zeroForOne ? listPayout : listTreasury);
        address out = zeroForOne ? address(sellerToken) : address(buyerToken);
        if (!accepts) {
            _expectWrapped(
                address(routerHook),
                abi.encodeWithSelector(VouchHook.PaymentPreferenceMismatch.selector, ens.namehash(dns(SELLER)), out)
            );
        }
        _swap(routerPool, _exactOut(zeroForOne, 1e15), _sellerData());
    }
}
