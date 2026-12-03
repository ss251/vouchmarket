// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {ENSv2ReaderLib} from "../src/libraries/ENSv2ReaderLib.sol";
import {IUniversalResolverV2} from "../src/interfaces/IENSv2.sol";
import {LocalENS} from "./utils/LocalENS.sol";
import {ENSv2ReaderHarness} from "./utils/ENSv2ReaderHarness.sol";

contract ENSv2ReaderLibTest is Test {
    LocalENS ens;
    ENSv2ReaderHarness reader;

    bytes constant ALICE = hex"05616c69636503657468" // alice.eth
        hex"00";
    address constant ALICE_ADDR = address(0xA11CE);

    function setUp() public {
        ens = new LocalENS();
        reader = new ENSv2ReaderHarness(IUniversalResolverV2(address(ens)));
        ens.register(ALICE, ALICE_ADDR);
    }

    function test_readsAddressPreferenceAndStatus() public {
        ens.setData(ALICE, "payment-preference", hex"0001000003aa36a700");
        (ENSv2ReaderLib.ReadStatus s, ENSv2ReaderLib.Payee memory p) = reader.readPayee(ALICE);
        assertEq(uint8(s), uint8(ENSv2ReaderLib.ReadStatus.Ok));
        assertEq(p.addr, ALICE_ADDR);
        assertEq(p.node, ens.namehash(ALICE));
        assertEq(p.resolver, address(ens));
        assertEq(p.paymentPreference, hex"0001000003aa36a700");
        assertTrue(p.active, "empty status is active");
    }

    function test_statusEncoding() public {
        ens.setData(ALICE, "vouch-status", hex"01");
        (, ENSv2ReaderLib.Payee memory p) = reader.readPayee(ALICE);
        assertTrue(p.active);

        ens.setData(ALICE, "vouch-status", hex"00");
        (, p) = reader.readPayee(ALICE);
        assertFalse(p.active, "0x00 pauses");

        // Anything unexpected fails closed.
        ens.setData(ALICE, "vouch-status", abi.encode(uint256(1)));
        (, p) = reader.readPayee(ALICE);
        assertFalse(p.active, "a 32-byte word is not a recognised status");
    }

    function test_unregisteredNameHasNoResolver() public view {
        (ENSv2ReaderLib.ReadStatus s,) = reader.readPayee(hex"03626f6203657468" hex"00");
        assertEq(uint8(s), uint8(ENSv2ReaderLib.ReadStatus.NoResolver));
    }

    function test_findResolverRevertIsNoResolver() public {
        ens.setFlags(true, false, false);
        (ENSv2ReaderLib.ReadStatus s,) = reader.readPayee(ALICE);
        assertEq(uint8(s), uint8(ENSv2ReaderLib.ReadStatus.NoResolver));
    }

    function test_resolverRevertOrJunkIsResolverFailed() public {
        ens.setFlags(false, true, false);
        (ENSv2ReaderLib.ReadStatus s,) = reader.readPayee(ALICE);
        assertEq(uint8(s), uint8(ENSv2ReaderLib.ReadStatus.ResolverFailed));

        ens.setFlags(false, false, true);
        (s,) = reader.readPayee(ALICE);
        assertEq(uint8(s), uint8(ENSv2ReaderLib.ReadStatus.ResolverFailed));
    }

    function test_unsetAddressReadsAsZero() public {
        ens.setAddr(ALICE, address(0));
        (ENSv2ReaderLib.ReadStatus s, ENSv2ReaderLib.Payee memory p) = reader.readPayee(ALICE);
        assertEq(uint8(s), uint8(ENSv2ReaderLib.ReadStatus.Ok));
        assertEq(p.addr, address(0));
    }

    function test_dnsEncode() public view {
        (bool ok, bytes memory out) = reader.dnsEncode("alice.eth");
        assertTrue(ok);
        assertEq(out, ALICE);
        (ok, out) = reader.dnsEncode("seller.fleet.eth");
        assertTrue(ok);
        assertEq(out, hex"0673656c6c657205666c65657403657468" hex"00");
        (ok, out) = reader.dnsEncode("");
        assertTrue(ok);
        assertEq(out, hex"00");
        (ok,) = reader.dnsEncode("alice..eth");
        assertFalse(ok, "empty label");
        (ok,) = reader.dnsEncode(".eth");
        assertFalse(ok, "leading dot");
        (ok,) = reader.dnsEncode("eth.");
        assertFalse(ok, "trailing dot");
    }

    /// dnsEncode output always namehashes the same way as the dotted name.
    function testFuzz_dnsEncodeLabels(uint8 a, uint8 b) public view {
        a = uint8(bound(a, 1, 40));
        b = uint8(bound(b, 1, 40));
        bytes memory la = new bytes(a);
        bytes memory lb = new bytes(b);
        for (uint256 i; i < a; ++i) {
            la[i] = "x";
        }
        for (uint256 i; i < b; ++i) {
            lb[i] = "y";
        }
        (bool ok, bytes memory out) = reader.dnsEncode(string(bytes.concat(la, ".", lb)));
        assertTrue(ok);
        assertEq(out, bytes.concat(bytes1(a), la, bytes1(b), lb, hex"00"));
    }
}
