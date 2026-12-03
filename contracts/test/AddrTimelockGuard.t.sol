// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {AddrTimelockGuard} from "../src/AddrTimelockGuard.sol";
import {IUniversalResolverV2} from "../src/interfaces/IENSv2.sol";
import {LocalENS} from "./utils/LocalENS.sol";

contract AddrTimelockGuardTest is Test {
    LocalENS ens;
    AddrTimelockGuard guard;
    address org = makeAddr("org");
    address sentinel = makeAddr("sentinel");
    address sellerKey = makeAddr("sellerKey");
    address rogue = makeAddr("rogue");
    uint64 constant DELAY = 60;

    bytes constant SELLER = hex"0673656c6c657205766f75636803657468" // seller.vouch.eth
        hex"00";
    bytes32 node;

    function setUp() public {
        ens = new LocalENS();
        guard = new AddrTimelockGuard(IUniversalResolverV2(address(ens)), org, sentinel, DELAY);
        node = ens.register(SELLER, sellerKey);
        ens.allowAddressSetter(address(guard), true);
    }

    function _request(address caller, address to) internal returns (bytes32 id) {
        vm.prank(caller);
        id = guard.requestAddressChange(SELLER, to);
    }

    function test_nameRequestsItsOwnChangeAndItAppliesAfterDelay() public {
        address next = makeAddr("next");
        bytes32 id = _request(sellerKey, next);
        assertTrue(guard.hasPendingChange(node));
        vm.expectRevert(
            abi.encodeWithSelector(AddrTimelockGuard.TimelockNotExpired.selector, id, uint64(block.timestamp + DELAY))
        );
        guard.executeAddressChange(id);

        vm.warp(block.timestamp + DELAY);
        vm.prank(makeAddr("anyone"));
        guard.executeAddressChange(id);
        assertEq(ens.addrOf(node), next);
        assertFalse(guard.hasPendingChange(node));
        assertEq(uint8(guard.getChange(id).status), uint8(AddrTimelockGuard.Status.Executed));
    }

    function test_orgCanRequest() public {
        bytes32 id = _request(org, makeAddr("next"));
        assertEq(guard.getChange(id).requester, org);
    }

    function test_strangerCannotRequest() public {
        vm.prank(rogue);
        vm.expectRevert(abi.encodeWithSelector(AddrTimelockGuard.NotNameOrOrg.selector, rogue, sellerKey));
        guard.requestAddressChange(SELLER, rogue);
    }

    function test_unresolvableNameCannotBeRequested() public {
        bytes memory nobody = hex"066e6f626f647905766f75636803657468" hex"00";
        vm.prank(org);
        vm.expectRevert(abi.encodeWithSelector(AddrTimelockGuard.NameNotResolvable.selector, nobody));
        guard.requestAddressChange(nobody, rogue);
    }

    function test_sentinelVetoStopsChange() public {
        bytes32 id = _request(sellerKey, rogue);
        vm.prank(sentinel);
        guard.vetoAddressChange(id);
        assertFalse(guard.hasPendingChange(node));
        vm.warp(block.timestamp + DELAY * 100);
        vm.expectRevert(
            abi.encodeWithSelector(
                AddrTimelockGuard.ChangeAlreadyFinalized.selector, id, AddrTimelockGuard.Status.Vetoed
            )
        );
        guard.executeAddressChange(id);
        assertEq(ens.addrOf(node), sellerKey, "address untouched");
    }

    function test_requesterOrOrgCanCancel() public {
        bytes32 a = _request(sellerKey, rogue);
        vm.prank(sellerKey);
        guard.cancelAddressChange(a);
        bytes32 b = _request(sellerKey, rogue);
        vm.prank(org);
        guard.cancelAddressChange(b);
        bytes32 c = _request(org, rogue);
        vm.prank(sellerKey);
        vm.expectRevert(AddrTimelockGuard.OnlyRequesterOrOrg.selector);
        guard.cancelAddressChange(c);
    }

    function test_onlySentinelVetoes() public {
        bytes32 id = _request(sellerKey, rogue);
        vm.prank(org);
        vm.expectRevert(AddrTimelockGuard.OnlySentinel.selector);
        guard.vetoAddressChange(id);
    }

    function test_cannotFinalizeTwice() public {
        bytes32 id = _request(sellerKey, makeAddr("next"));
        vm.warp(block.timestamp + DELAY);
        guard.executeAddressChange(id);
        vm.prank(sentinel);
        vm.expectRevert(
            abi.encodeWithSelector(
                AddrTimelockGuard.ChangeAlreadyFinalized.selector, id, AddrTimelockGuard.Status.Executed
            )
        );
        guard.vetoAddressChange(id);
    }

    function test_unknownChange() public {
        vm.expectRevert(abi.encodeWithSelector(AddrTimelockGuard.ChangeNotFound.selector, bytes32("x")));
        guard.executeAddressChange(bytes32("x"));
    }

    function test_constructorRejectsSharedOrZeroKeys() public {
        vm.expectRevert(AddrTimelockGuard.SameKeyForOrgAndSentinel.selector);
        new AddrTimelockGuard(IUniversalResolverV2(address(ens)), org, org, DELAY);
        vm.expectRevert(AddrTimelockGuard.ZeroAddress.selector);
        new AddrTimelockGuard(IUniversalResolverV2(address(ens)), address(0), sentinel, DELAY);
        vm.prank(org);
        vm.expectRevert(AddrTimelockGuard.ZeroAddress.selector);
        guard.requestAddressChange(SELLER, address(0));
    }

    function test_zeroDelayRejected() public {
        vm.expectRevert(AddrTimelockGuard.ZeroDelay.selector);
        new AddrTimelockGuard(IUniversalResolverV2(address(ens)), org, sentinel, 0);
    }

    /// The name's own key may hold one pending request at a time, so a stolen key cannot flood
    /// the sentinel with requests.
    function test_nameKeyHoldsOnePendingRequest() public {
        _request(sellerKey, rogue);
        vm.prank(sellerKey);
        vm.expectRevert(abi.encodeWithSelector(AddrTimelockGuard.ChangeAlreadyPending.selector, node));
        guard.requestAddressChange(SELLER, makeAddr("other"));
    }

    /// A change queued by an old key cannot execute after the org rotated the name away from it.
    function test_staleChangeFromRotatedKeyCannotExecute() public {
        bytes32 oldReq = _request(sellerKey, sellerKey); // the stolen key queues a no-op change
        address safe = makeAddr("safe");
        bytes32 rotation = _request(org, safe);
        vm.warp(block.timestamp + DELAY);
        guard.executeAddressChange(rotation);
        assertEq(ens.addrOf(node), safe);
        vm.expectRevert(abi.encodeWithSelector(AddrTimelockGuard.StaleChange.selector, oldReq));
        guard.executeAddressChange(oldReq);
        assertEq(ens.addrOf(node), safe);
    }

    function test_requesterMustStillHoldTheName() public {
        bytes32 id = _request(sellerKey, rogue);
        ens.setAddr(SELLER, makeAddr("movedOutsideGuard"));
        vm.warp(block.timestamp + DELAY);
        vm.expectRevert(
            abi.encodeWithSelector(
                AddrTimelockGuard.RequesterLostAuthority.selector, sellerKey, makeAddr("movedOutsideGuard")
            )
        );
        guard.executeAddressChange(id);
    }

    function test_pendingCountTracksMultipleRequests() public {
        bytes32 a = _request(sellerKey, rogue);
        bytes32 b = _request(org, makeAddr("next"));
        assertTrue(a != b);
        assertEq(guard.pendingChanges(node), 2);
        vm.prank(sentinel);
        guard.vetoAddressChange(a);
        assertTrue(guard.hasPendingChange(node));
        vm.prank(org);
        guard.cancelAddressChange(b);
        assertFalse(guard.hasPendingChange(node));
    }

    /// Fuzz: nobody but the name or the org can queue, and nothing applies before the delay.
    function testFuzz_nothingAppliesEarly(address caller, uint64 wait) public {
        vm.assume(caller != org && caller != sellerKey);
        vm.prank(caller);
        vm.expectPartialRevert(AddrTimelockGuard.NotNameOrOrg.selector);
        guard.requestAddressChange(SELLER, rogue);

        bytes32 id = _request(sellerKey, rogue);
        wait = uint64(bound(wait, 0, DELAY - 1));
        vm.warp(block.timestamp + wait);
        vm.expectPartialRevert(AddrTimelockGuard.TimelockNotExpired.selector);
        guard.executeAddressChange(id);
        assertEq(ens.addrOf(node), sellerKey);
    }
}
