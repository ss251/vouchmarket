// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {ENSIP31ParserLib} from "../src/libraries/ENSIP31ParserLib.sol";

contract ENSIP31ParserHarness {
    function check(bytes memory pref, uint256 chainId, address token) external pure returns (ENSIP31ParserLib.Verdict) {
        return ENSIP31ParserLib.check(pref, chainId, token);
    }

    function encodeEvm(uint256 chainId, address token) external pure returns (bytes memory) {
        return ENSIP31ParserLib.encodeEvm(chainId, token);
    }
}

contract ENSIP31ParserLibTest is Test {
    ENSIP31ParserHarness h;

    address constant MAINNET_USDC = 0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48;
    address constant BASE_USDC = 0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913;
    address constant SEPOLIA_TEST_USDC = 0x240b0316Df57887DBBE58b586508b19e633a14aa;
    address constant SEPOLIA_TEST_DAI = 0xF6faC8A58a0BE13b9197f27C41B73162Fe32572b;

    // Vectors from the ENSIP-31 text.
    bytes constant V_MAINNET_USDC = hex"00010000010114a0b86991c6218b36c1d19d4a2e9eb0ce3606eb48";
    bytes constant V_BASE_USDC = hex"0001000002210514833589fcd6edb6e08f4c7c32d4f71b54bda02913";
    bytes constant V_MAINNET_ETH = hex"00010000010100";
    // Sepolia (chain id 0xaa36a7) vectors.
    bytes constant V_SEPOLIA_USDC = hex"0001000003aa36a714240b0316df57887dbbe58b586508b19e633a14aa";
    bytes constant V_SEPOLIA_DAI = hex"0001000003aa36a714f6fac8a58a0be13b9197f27c41b73162fe32572b";
    bytes constant V_SEPOLIA_ETH = hex"0001000003aa36a700";

    function setUp() public {
        h = new ENSIP31ParserHarness();
    }

    function _eq(ENSIP31ParserLib.Verdict a, ENSIP31ParserLib.Verdict b) internal pure {
        assertEq(uint8(a), uint8(b));
    }

    function test_emptyRecordIsNoPreference() public view {
        _eq(h.check("", 1, MAINNET_USDC), ENSIP31ParserLib.Verdict.NoPreference);
    }

    function test_specVectors() public view {
        _eq(h.check(V_MAINNET_USDC, 1, MAINNET_USDC), ENSIP31ParserLib.Verdict.Accepted);
        _eq(h.check(V_BASE_USDC, 8453, BASE_USDC), ENSIP31ParserLib.Verdict.Accepted);
        _eq(h.check(V_MAINNET_ETH, 1, address(0)), ENSIP31ParserLib.Verdict.Accepted);
        // Right token, wrong chain.
        _eq(h.check(V_MAINNET_USDC, 8453, MAINNET_USDC), ENSIP31ParserLib.Verdict.NotListed);
        // Native entry does not accept a token.
        _eq(h.check(V_MAINNET_ETH, 1, MAINNET_USDC), ENSIP31ParserLib.Verdict.NotListed);
    }

    function test_sepoliaVectors() public view {
        _eq(h.check(V_SEPOLIA_USDC, 11155111, SEPOLIA_TEST_USDC), ENSIP31ParserLib.Verdict.Accepted);
        _eq(h.check(V_SEPOLIA_DAI, 11155111, SEPOLIA_TEST_DAI), ENSIP31ParserLib.Verdict.Accepted);
        _eq(h.check(V_SEPOLIA_ETH, 11155111, address(0)), ENSIP31ParserLib.Verdict.Accepted);
        _eq(h.check(V_SEPOLIA_USDC, 11155111, SEPOLIA_TEST_DAI), ENSIP31ParserLib.Verdict.NotListed);
    }

    function test_concatenatedEntries() public view {
        bytes memory pref = bytes.concat(V_MAINNET_USDC, V_SEPOLIA_DAI, V_SEPOLIA_USDC);
        _eq(h.check(pref, 11155111, SEPOLIA_TEST_USDC), ENSIP31ParserLib.Verdict.Accepted);
        _eq(h.check(pref, 11155111, SEPOLIA_TEST_DAI), ENSIP31ParserLib.Verdict.Accepted);
        _eq(h.check(pref, 1, MAINNET_USDC), ENSIP31ParserLib.Verdict.Accepted);
        _eq(h.check(pref, 11155111, address(0)), ENSIP31ParserLib.Verdict.NotListed);
    }

    function test_encodeMatchesVectors() public view {
        assertEq(h.encodeEvm(1, MAINNET_USDC), V_MAINNET_USDC);
        assertEq(h.encodeEvm(8453, BASE_USDC), V_BASE_USDC);
        assertEq(h.encodeEvm(1, address(0)), V_MAINNET_ETH);
        assertEq(h.encodeEvm(11155111, SEPOLIA_TEST_USDC), V_SEPOLIA_USDC);
        assertEq(h.encodeEvm(11155111, address(0)), V_SEPOLIA_ETH);
    }

    function test_malformed() public view {
        // Truncated address.
        _eq(h.check(hex"00010000010114a0b86991", 1, MAINNET_USDC), ENSIP31ParserLib.Verdict.Malformed);
        // Unknown version.
        _eq(h.check(hex"00020000010100", 1, address(0)), ENSIP31ParserLib.Verdict.Malformed);
        // EVM address of the wrong width.
        _eq(h.check(hex"000100000101021234", 1, address(0)), ENSIP31ParserLib.Verdict.Malformed);
        // Too short for a header.
        _eq(h.check(hex"0001", 1, address(0)), ENSIP31ParserLib.Verdict.Malformed);
        // A valid entry followed by trailing junk makes the whole record malformed.
        _eq(
            h.check(bytes.concat(V_SEPOLIA_USDC, hex"00"), 11155111, SEPOLIA_TEST_USDC),
            ENSIP31ParserLib.Verdict.Malformed
        );
    }

    function test_nonEvmEntriesAreSkipped() public view {
        // chainType 0x0002 (some other namespace) with a 4-byte reference and a 3-byte address.
        bytes memory other = hex"0001000204deadbeef03abcdef";
        _eq(
            h.check(bytes.concat(other, V_SEPOLIA_USDC), 11155111, SEPOLIA_TEST_USDC), ENSIP31ParserLib.Verdict.Accepted
        );
        _eq(h.check(other, 11155111, SEPOLIA_TEST_USDC), ENSIP31ParserLib.Verdict.NotListed);
    }

    /// Round trip: whatever we encode, we accept, and nothing else on that chain.
    function testFuzz_roundTrip(uint64 chainId, address token, address other) public view {
        vm.assume(token != other);
        bytes memory pref = h.encodeEvm(chainId, token);
        _eq(h.check(pref, chainId, token), ENSIP31ParserLib.Verdict.Accepted);
        _eq(h.check(pref, chainId, other), ENSIP31ParserLib.Verdict.NotListed);
    }

    /// The parser must never revert, whatever bytes a resolver hands it.
    function testFuzz_neverReverts(bytes memory junk, uint256 chainId, address token) public view {
        h.check(junk, chainId, token);
    }

    /// A list of encoded entries accepts each of its members.
    function testFuzz_listAcceptsMembers(address a, address b, address c, uint32 chainId) public view {
        bytes memory pref = bytes.concat(h.encodeEvm(chainId, a), h.encodeEvm(chainId, b), h.encodeEvm(chainId, c));
        _eq(h.check(pref, chainId, a), ENSIP31ParserLib.Verdict.Accepted);
        _eq(h.check(pref, chainId, b), ENSIP31ParserLib.Verdict.Accepted);
        _eq(h.check(pref, chainId, c), ENSIP31ParserLib.Verdict.Accepted);
    }
}
