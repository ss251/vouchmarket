// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Vm} from "forge-std/Vm.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {ISignatureTransfer} from "permit2/src/interfaces/ISignatureTransfer.sol";
import {SignatureVerification} from "permit2/src/libraries/SignatureVerification.sol";

import {PayRunSettlement, IPayoutHook} from "../src/PayRunSettlement.sol";
import {ENSIP31ParserLib} from "../src/libraries/ENSIP31ParserLib.sol";
import {PayRunFixture} from "./utils/PayRunFixture.t.sol";

contract PayRunSettlementTest is PayRunFixture {
    using PoolIdLibrary for PoolKey;

    bytes32 constant REFUSED_SIG = keccak256("PaymentRefused(bytes32,bytes32,uint256,uint8)");

    function setUp() public {
        setUpPayRun();
    }

    function _twoPayees() internal view returns (PayRunSettlement.PayRun memory) {
        PayRunSettlement.Payment[] memory ps = new PayRunSettlement.Payment[](2);
        ps[0] = swapPayment(ALICE, 1e15);
        ps[1] = directPayment(BOB, 2e15);
        return makeRun(ps, bytes32("run-1"));
    }

    function _refusals(Vm.Log[] memory logs) internal pure returns (uint256[] memory idx, uint8[] memory reasons) {
        uint256 n;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].topics[0] == REFUSED_SIG) ++n;
        }
        idx = new uint256[](n);
        reasons = new uint8[](n);
        n = 0;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].topics[0] == REFUSED_SIG) {
                (idx[n], reasons[n]) = abi.decode(logs[i].data, (uint256, uint8));
                ++n;
            }
        }
    }

    // ------------------------------------------------------------------
    // Happy path
    // ------------------------------------------------------------------

    function test_runPaysSwapPayeeAndDirectPayee() public {
        PayRunSettlement.PayRun memory run = _twoPayees();
        uint256 approverBefore = treasuryToken.balanceOf(approver);

        (uint256 spent, uint256 paid) = draftSignExecute(run, 1e16);

        assertEq(paid, 2);
        assertEq(payoutToken.balanceOf(alice), 1e15, "alice paid exactly in her preferred token");
        assertEq(treasuryToken.balanceOf(bob), 2e15, "bob paid directly");
        assertEq(treasuryToken.balanceOf(approver), approverBefore - spent, "approver loses exactly what was spent");
        assertGt(spent, 3e15, "swap cost something on top of the direct payment");
        assertLt(spent, 1e16);
        assertEq(treasuryToken.balanceOf(address(settlement)), 0, "settlement keeps nothing");
        assertEq(payoutToken.balanceOf(address(settlement)), 0);
        (,, bool executed) = settlement.drafts(settlement.hashRun(run));
        assertTrue(executed);
    }

    function test_directOnlyRunSkipsPoolManager() public {
        PayRunSettlement.Payment[] memory ps = new PayRunSettlement.Payment[](1);
        ps[0] = directPayment(BOB, 5e15);
        (uint256 spent, uint256 paid) = draftSignExecute(makeRun(ps, "direct"), 5e15);
        assertEq(paid, 1);
        assertEq(spent, 5e15);
        assertEq(treasuryToken.balanceOf(bob), 5e15);
    }

    // ------------------------------------------------------------------
    // Address cooldown
    // ------------------------------------------------------------------

    function test_refusesAddressChangedAfterDraft() public {
        PayRunSettlement.PayRun memory run = _twoPayees();
        bytes32 runHash = draft(run);
        address attacker = makeAddr("attacker");
        ens.setAddr(dns(BOB), attacker);
        vm.warp(block.timestamp + COOLDOWN * 10);

        vm.recordLogs();
        (, uint256 paid) = execute(run, runHash, 1e16);
        (uint256[] memory idx, uint8[] memory reasons) = _refusals(vm.getRecordedLogs());

        assertEq(paid, 1, "alice still paid");
        assertEq(idx.length, 1);
        assertEq(idx[0], 1);
        assertEq(reasons[0], uint8(PayRunSettlement.Refusal.AddressChangedRecently));
        assertEq(treasuryToken.balanceOf(attacker), 0, "new address gets nothing");
        assertEq(treasuryToken.balanceOf(bob), 0);
        assertEq(payoutToken.balanceOf(alice), 1e15);
        (address seen, uint64 since) = settlement.sightings(ens.namehash(dns(BOB)));
        assertEq(seen, attacker, "clock restarted for the new address");
        assertEq(since, block.timestamp);
    }

    function test_refusesBeforeCooldownElapses() public {
        PayRunSettlement.PayRun memory run = _twoPayees();
        bytes32 runHash = draft(run);
        uint256 approverBefore = treasuryToken.balanceOf(approver);
        (uint256 spent, uint256 paid) = execute(run, runHash, 1e16);
        assertEq(paid, 0);
        assertEq(spent, 0);
        assertEq(treasuryToken.balanceOf(approver), approverBefore, "everything refunded");
    }

    function test_flipBackAndForthIsCaught() public {
        // Attacker's address observed long ago, then put back, then swapped in after the draft.
        address attacker = makeAddr("attacker");
        ens.setAddr(dns(BOB), attacker);
        settlement.observePayee(BOB);
        vm.warp(block.timestamp + 1 days);
        ens.setAddr(dns(BOB), bob);
        PayRunSettlement.PayRun memory run = _twoPayees();
        bytes32 runHash = draft(run);
        vm.warp(block.timestamp + COOLDOWN);
        ens.setAddr(dns(BOB), attacker);
        (, uint256 paid) = execute(run, runHash, 1e16);
        assertEq(paid, 1);
        assertEq(treasuryToken.balanceOf(attacker), 0);
    }

    // ------------------------------------------------------------------
    // ENS-driven refusals
    // ------------------------------------------------------------------

    function _singleDirect(string memory payee) internal view returns (PayRunSettlement.PayRun memory) {
        PayRunSettlement.Payment[] memory ps = new PayRunSettlement.Payment[](1);
        ps[0] = directPayment(payee, 1e15);
        return makeRun(ps, keccak256(bytes(payee)));
    }

    function _expectSingleRefusal(PayRunSettlement.PayRun memory run, PayRunSettlement.Refusal want) internal {
        bytes32 runHash = draft(run);
        vm.warp(block.timestamp + COOLDOWN);
        vm.recordLogs();
        (uint256 spent, uint256 paid) = execute(run, runHash, 1e15);
        (, uint8[] memory reasons) = _refusals(vm.getRecordedLogs());
        assertEq(paid, 0);
        assertEq(spent, 0);
        assertEq(reasons.length, 1);
        assertEq(reasons[0], uint8(want));
        assertEq(treasuryToken.balanceOf(address(settlement)), 0);
    }

    function test_refusesPausedPayee() public {
        ens.setData(dns(BOB), "vouch-status", hex"00");
        _expectSingleRefusal(_singleDirect(BOB), PayRunSettlement.Refusal.PayeePaused);
    }

    function test_refusesUnregisteredName() public {
        _expectSingleRefusal(_singleDirect("nobody.payrun.eth"), PayRunSettlement.Refusal.NoEnsResolver);
    }

    function test_refusesEmptyAddress() public {
        ens.setAddr(dns(BOB), address(0));
        _expectSingleRefusal(_singleDirect(BOB), PayRunSettlement.Refusal.EmptyPayeeAddress);
    }

    function test_refusesAssetTheNameDoesNotAccept() public {
        // Alice only accepts payoutToken; a direct payment in treasuryToken is refused.
        _expectSingleRefusal(_singleDirect(ALICE), PayRunSettlement.Refusal.PaymentPreferenceMismatch);
    }

    function test_refusesMalformedPreference() public {
        ens.setData(dns(BOB), "payment-preference", hex"0001");
        _expectSingleRefusal(_singleDirect(BOB), PayRunSettlement.Refusal.MalformedPaymentPreference);
    }

    function test_refusesBrokenResolver() public {
        PayRunSettlement.PayRun memory run = _singleDirect(BOB);
        bytes32 runHash = draft(run);
        vm.warp(block.timestamp + COOLDOWN);
        ens.setFlags(false, false, true);
        vm.recordLogs();
        (, uint256 paid) = execute(run, runHash, 1e15);
        (, uint8[] memory reasons) = _refusals(vm.getRecordedLogs());
        assertEq(paid, 0);
        assertEq(reasons[0], uint8(PayRunSettlement.Refusal.ResolverReadFailed));
    }

    function test_refusesInvalidName() public {
        _expectSingleRefusal(_singleDirect("bad..name.eth"), PayRunSettlement.Refusal.InvalidName);
    }

    // ------------------------------------------------------------------
    // Authorization, replay and binding
    // ------------------------------------------------------------------

    function test_onlyDrafterNameAddressCanDraft() public {
        PayRunSettlement.PayRun memory run = _twoPayees();
        vm.expectRevert(abi.encodeWithSelector(PayRunSettlement.DrafterNotAuthorized.selector, address(this), drafterAgent));
        settlement.draftRun(run);
    }

    function test_pausedDrafterCannotDraft() public {
        ens.setData(dns(DRAFTER), "vouch-status", hex"00");
        PayRunSettlement.PayRun memory run = _twoPayees();
        vm.prank(drafterAgent);
        vm.expectRevert(abi.encodeWithSelector(PayRunSettlement.DrafterNotAuthorized.selector, drafterAgent, drafterAgent));
        settlement.draftRun(run);
    }

    function test_cannotDraftTwice() public {
        PayRunSettlement.PayRun memory run = _twoPayees();
        bytes32 runHash = draft(run);
        vm.prank(drafterAgent);
        vm.expectRevert(abi.encodeWithSelector(PayRunSettlement.RunAlreadyDrafted.selector, runHash));
        settlement.draftRun(run);
    }

    function test_undraftedRunReverts() public {
        PayRunSettlement.PayRun memory run = _twoPayees();
        bytes32 runHash = settlement.hashRun(run);
        ISignatureTransfer.PermitTransferFrom memory permit = permitFor(1e16);
        bytes memory sig = signRun(permit, runHash, approverKey);
        vm.expectRevert(abi.encodeWithSelector(PayRunSettlement.RunNotDrafted.selector, runHash));
        settlement.executeRun(run, keysFor(run), permit, approver, sig);
    }

    function test_replayReverts() public {
        PayRunSettlement.PayRun memory run = _twoPayees();
        bytes32 runHash = draft(run);
        vm.warp(block.timestamp + COOLDOWN);
        ISignatureTransfer.PermitTransferFrom memory permit = permitFor(1e16);
        bytes memory sig = signRun(permit, runHash, approverKey);
        settlement.executeRun(run, keysFor(run), permit, approver, sig);
        vm.expectRevert(abi.encodeWithSelector(PayRunSettlement.RunAlreadyExecuted.selector, runHash));
        settlement.executeRun(run, keysFor(run), permit, approver, sig);
    }

    function test_signatureForOneRunCannotPayAnother() public {
        PayRunSettlement.PayRun memory signedRun = _twoPayees();
        bytes32 signedHash = draft(signedRun);
        // A second drafted run that pays bob ten times more.
        PayRunSettlement.PayRun memory otherRun = _twoPayees();
        otherRun.payments[1].amountOut = 2e16;
        draft(otherRun);
        vm.warp(block.timestamp + COOLDOWN);

        ISignatureTransfer.PermitTransferFrom memory permit = permitFor(1e17);
        bytes memory sig = signRun(permit, signedHash, approverKey);
        vm.expectRevert(SignatureVerification.InvalidSigner.selector);
        settlement.executeRun(otherRun, keysFor(otherRun), permit, approver, sig);
    }

    function test_wrongSignerReverts() public {
        PayRunSettlement.PayRun memory run = _twoPayees();
        bytes32 runHash = draft(run);
        vm.warp(block.timestamp + COOLDOWN);
        ISignatureTransfer.PermitTransferFrom memory permit = permitFor(1e16);
        bytes memory sig = signRun(permit, runHash, 0xBAD);
        vm.expectRevert(SignatureVerification.InvalidSigner.selector);
        settlement.executeRun(run, keysFor(run), permit, approver, sig);
    }

    // ------------------------------------------------------------------
    // Route checks
    // ------------------------------------------------------------------

    function test_outputBeyondPoolDepthRevertsPartialFill() public {
        PayRunSettlement.Payment[] memory ps = new PayRunSettlement.Payment[](1);
        ps[0] = swapPayment(ALICE, 1e17);
        PayRunSettlement.PayRun memory run = makeRun(ps, "too-deep");
        bytes32 runHash = draft(run);
        vm.warp(block.timestamp + COOLDOWN);
        ISignatureTransfer.PermitTransferFrom memory permit = permitFor(1e18);
        bytes memory sig = signRun(permit, runHash, approverKey);
        vm.expectPartialRevert(PayRunSettlement.PartialFill.selector);
        settlement.executeRun(run, keysFor(run), permit, approver, sig);
    }

    function test_budgetTooSmallReverts() public {
        PayRunSettlement.PayRun memory run = _twoPayees();
        bytes32 runHash = draft(run);
        vm.warp(block.timestamp + COOLDOWN);
        ISignatureTransfer.PermitTransferFrom memory permit = permitFor(1e15);
        bytes memory sig = signRun(permit, runHash, approverKey);
        vm.expectPartialRevert(PayRunSettlement.SlippageExceeded.selector);
        settlement.executeRun(run, keysFor(run), permit, approver, sig);
    }

    function test_hooklessPoolRejected() public {
        (PoolKey memory plain,) = initPoolAndAddLiquidity(currency0, currency1, IHooks(address(0)), 500, SQRT_PRICE_1_1);
        PayRunSettlement.Payment[] memory ps = new PayRunSettlement.Payment[](1);
        ps[0] = swapPayment(ALICE, 1e15);
        ps[0].poolId = PoolId.unwrap(plain.toId());
        PayRunSettlement.PayRun memory run = makeRun(ps, "hookless");
        bytes32 runHash = draft(run);
        vm.warp(block.timestamp + COOLDOWN);
        PoolKey[] memory keys = new PoolKey[](1);
        keys[0] = plain;
        ISignatureTransfer.PermitTransferFrom memory permit = permitFor(1e16);
        bytes memory sig = signRun(permit, runHash, approverKey);
        vm.expectRevert(abi.encodeWithSelector(PayRunSettlement.InvalidHookPool.selector, address(0), address(hook)));
        settlement.executeRun(run, keys, permit, approver, sig);
    }

    function test_poolKeyMustMatchSignedPoolId() public {
        PayRunSettlement.PayRun memory run = _twoPayees();
        bytes32 runHash = draft(run);
        vm.warp(block.timestamp + COOLDOWN);
        PoolKey[] memory keys = keysFor(run);
        keys[0].fee = 500;
        ISignatureTransfer.PermitTransferFrom memory permit = permitFor(1e16);
        bytes memory sig = signRun(permit, runHash, approverKey);
        vm.expectRevert(abi.encodeWithSelector(PayRunSettlement.PoolKeyMismatch.selector, 0));
        settlement.executeRun(run, keys, permit, approver, sig);
    }

    function test_directPaymentMustUseTreasuryToken() public {
        PayRunSettlement.Payment[] memory ps = new PayRunSettlement.Payment[](1);
        ps[0] = directPayment(BOB, 1e15);
        ps[0].tokenOut = address(payoutToken);
        PayRunSettlement.PayRun memory run = makeRun(ps, "wrong-token");
        bytes32 runHash = draft(run);
        ISignatureTransfer.PermitTransferFrom memory permit = permitFor(1e15);
        bytes memory sig = signRun(permit, runHash, approverKey);
        vm.expectRevert(abi.encodeWithSelector(PayRunSettlement.TokenMismatch.selector, 0, address(payoutToken)));
        settlement.executeRun(run, keysFor(run), permit, approver, sig);
    }

    function test_emptyAndOversizedRunsRejected() public {
        PayRunSettlement.Payment[] memory none = new PayRunSettlement.Payment[](0);
        vm.prank(drafterAgent);
        vm.expectRevert(PayRunSettlement.EmptyRun.selector);
        settlement.draftRun(makeRun(none, "empty"));

        PayRunSettlement.Payment[] memory many = new PayRunSettlement.Payment[](33);
        vm.prank(drafterAgent);
        vm.expectRevert(abi.encodeWithSelector(PayRunSettlement.TooManyPayments.selector, 33));
        settlement.draftRun(makeRun(many, "many"));
    }

    function test_hookCanOnlyBeSetOnceByDeployer() public {
        IPayoutHook current = settlement.payoutHook();
        vm.expectRevert(PayRunSettlement.HookAlreadySet.selector);
        settlement.setPayoutHook(current);
        vm.prank(makeAddr("someone"));
        vm.expectRevert(PayRunSettlement.OnlyHookSetter.selector);
        settlement.setPayoutHook(current);
    }

    // ------------------------------------------------------------------
    // Fuzz
    // ------------------------------------------------------------------

    /// Conservation: the approver loses exactly `spent`; direct payees gain exactly their amount;
    /// the settlement ends every run empty.
    function testFuzz_conservation(uint96 swapOut, uint96 directOut, uint96 slack) public {
        // The fixture pool's liquidity sits in ticks [-120, 120], about 6e15 of output depth.
        swapOut = uint96(bound(swapOut, 1e6, 5e15));
        directOut = uint96(bound(directOut, 1, 1e18));
        slack = uint96(bound(slack, 0, 1e18));
        PayRunSettlement.Payment[] memory ps = new PayRunSettlement.Payment[](2);
        ps[0] = swapPayment(ALICE, swapOut);
        ps[1] = directPayment(BOB, directOut);
        // Exact-out at 1:1 with a 0.3% fee costs a little more than swapOut; give room.
        uint256 budget = uint256(directOut) + uint256(swapOut) * 2 + slack;
        uint256 before = treasuryToken.balanceOf(approver);

        (uint256 spent, uint256 paid) = draftSignExecute(makeRun(ps, bytes32(uint256(swapOut))), budget);

        assertEq(paid, 2);
        assertEq(before - treasuryToken.balanceOf(approver), spent);
        assertEq(payoutToken.balanceOf(alice), swapOut);
        assertEq(treasuryToken.balanceOf(bob), directOut);
        assertEq(treasuryToken.balanceOf(address(settlement)), 0);
        assertEq(payoutToken.balanceOf(address(settlement)), 0);
    }

    /// Whatever the payee's ENS state, a run never leaves funds in the settlement and never pays
    /// a name that the rules refuse.
    function testFuzz_refusedPayeeNeverPaid(bool paused, bool changeAddr, bool badPref, bool waitOut) public {
        if (paused) ens.setData(dns(BOB), "vouch-status", hex"00");
        if (badPref) ens.setData(dns(BOB), "payment-preference", ENSIP31ParserLib.encodeEvm(block.chainid, address(payoutToken)));
        PayRunSettlement.PayRun memory run = _singleDirect(BOB);
        bytes32 runHash = draft(run);
        address attacker = makeAddr("attacker");
        if (changeAddr) ens.setAddr(dns(BOB), attacker);
        if (waitOut) vm.warp(block.timestamp + COOLDOWN);
        (, uint256 paid) = execute(run, runHash, 1e15);

        bool shouldPay = !paused && !changeAddr && !badPref && waitOut;
        assertEq(paid, shouldPay ? 1 : 0);
        assertEq(treasuryToken.balanceOf(bob), shouldPay ? 1e15 : 0);
        assertEq(treasuryToken.balanceOf(attacker), 0);
        assertEq(treasuryToken.balanceOf(address(settlement)), 0);
    }
}
