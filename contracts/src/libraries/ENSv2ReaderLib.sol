// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {
    IUniversalResolverV2,
    IExtendedResolver,
    IMulticallable,
    IAddrResolver,
    IDataResolver
} from "../interfaces/IENSv2.sol";

/// @title ENSv2ReaderLib
/// @notice Reads what a payer needs to know about an ENSv2 name in one resolver round trip:
///         its ETH address, its ENSIP-31 `payment-preference` and its `vouch-status`.
/// @dev Path: `UniversalResolverV2.findResolver(name)` then
///      `IExtendedResolver(resolver).resolve(name, multicall([addr, data, data]))`.
///      Calling `addr(node)` directly on an ENSv2 PermissionedResolver proxy returns empty bytes,
///      so every read goes through `resolve`.
///
///      PermissionedResolver answers a multicall with `abi.encode(bytes[])` where each element is
///      either the ABI-encoded return value or the raw revert data of that call. The two look the
///      same from outside, so every element is shape-checked here and anything unexpected is
///      reported as `ResolverFailed` instead of being decoded blindly.
///
///      Nothing in this library reverts on resolver output: callers get a status and decide.
library ENSv2ReaderLib {
    string internal constant PAYMENT_PREFERENCE_KEY = "payment-preference";
    string internal constant STATUS_KEY = "vouch-status";

    enum ReadStatus {
        Ok,
        /// `findResolver` reverted or returned no resolver.
        NoResolver,
        /// The resolver reverted, used offchain lookup, or answered in an unexpected shape.
        ResolverFailed
    }

    struct Payee {
        bytes32 node;
        address resolver;
        /// ENSIP-1 address (coin type 60). Zero when unset.
        address addr;
        /// Raw ENSIP-31 record; parse with ENSIP31ParserLib.
        bytes paymentPreference;
        /// False only when `vouch-status` holds something other than nothing or 0x01.
        bool active;
    }

    /// @notice Resolve `dnsName` live. Never reverts on resolver behaviour.
    function readPayee(IUniversalResolverV2 universalResolver, bytes memory dnsName)
        internal
        view
        returns (ReadStatus status, Payee memory p)
    {
        try universalResolver.findResolver(dnsName) returns (address resolver, bytes32 node, uint256) {
            p.resolver = resolver;
            p.node = node;
        } catch {
            return (ReadStatus.NoResolver, p);
        }
        if (p.resolver == address(0)) return (ReadStatus.NoResolver, p);

        bytes[] memory calls = new bytes[](3);
        calls[0] = abi.encodeCall(IAddrResolver.addr, (p.node));
        calls[1] = abi.encodeCall(IDataResolver.data, (p.node, PAYMENT_PREFERENCE_KEY));
        calls[2] = abi.encodeCall(IDataResolver.data, (p.node, STATUS_KEY));

        // Low-level call: a resolver with no code, or one that returns malformed data, must give
        // ResolverFailed rather than a revert while decoding the return value.
        (bool success, bytes memory ret) = p.resolver
            .staticcall(
                abi.encodeCall(IExtendedResolver.resolve, (dnsName, abi.encodeCall(IMulticallable.multicall, (calls))))
            );
        if (!success || p.resolver.code.length == 0) return (ReadStatus.ResolverFailed, p);
        // `resolve` returns `bytes`, so `ret` is abi.encode(bytes raw); raw is abi.encode(bytes[]).
        (bool ok, bytes memory raw) = _decodeBytesPadded(ret);
        if (!ok) return (ReadStatus.ResolverFailed, p);

        bytes[] memory out;
        (ok, out) = _decodeBytesArray(raw, 3);
        if (!ok) return (ReadStatus.ResolverFailed, p);

        // addr(node) -> abi.encode(address): exactly one clean word.
        if (out[0].length != 32) return (ReadStatus.ResolverFailed, p);
        uint256 word = _word(out[0], 0);
        if (word >> 160 != 0) return (ReadStatus.ResolverFailed, p);
        p.addr = address(uint160(word));

        bytes memory statusRecord;
        (ok, p.paymentPreference) = _decodeBytes(out[1]);
        if (!ok) return (ReadStatus.ResolverFailed, p);
        (ok, statusRecord) = _decodeBytes(out[2]);
        if (!ok) return (ReadStatus.ResolverFailed, p);

        p.active = statusRecord.length == 0 || (statusRecord.length == 1 && statusRecord[0] == 0x01);
        return (ReadStatus.Ok, p);
    }

    /// @notice DNS-encode a dotted name, e.g. "alice.eth" -> 0x05616c69636503657468 00.
    /// @dev Does not normalize. Returns ok = false for an empty label or a label over 255 bytes.
    function dnsEncode(string memory name) internal pure returns (bool ok, bytes memory out) {
        bytes memory s = bytes(name);
        if (s.length == 0) return (true, hex"00");
        out = new bytes(s.length + 2);
        uint256 labelStart;
        uint256 o;
        for (uint256 i; i <= s.length; ++i) {
            if (i == s.length || s[i] == ".") {
                uint256 l = i - labelStart;
                if (l == 0 || l > 255) return (false, "");
                out[o] = bytes1(uint8(l));
                for (uint256 k; k < l; ++k) {
                    out[o + 1 + k] = s[labelStart + k];
                }
                o += l + 1;
                labelStart = i + 1;
            }
        }
        // out[o] is already zero: the root label.
        return (true, out);
    }

    // ------------------------------------------------------------------
    // Bounds-checked ABI decoding of untrusted resolver output
    // ------------------------------------------------------------------

    function _word(bytes memory b, uint256 offset) private pure returns (uint256 w) {
        assembly ("memory-safe") {
            w := mload(add(add(b, 32), offset))
        }
    }

    /// @dev Copy `len` bytes of `src` starting at `start` (bounds already checked) with MCOPY.
    function _copy(bytes memory src, uint256 start, uint256 len) private pure returns (bytes memory out) {
        out = new bytes(len);
        assembly ("memory-safe") {
            mcopy(add(out, 32), add(add(src, 32), start), len)
        }
    }

    /// @dev Decode `abi.encode(bytes)` where the payload may be followed by padding.
    function _decodeBytesPadded(bytes memory enc) private pure returns (bool ok, bytes memory out) {
        if (enc.length < 64) return (false, out);
        if (_word(enc, 0) != 32) return (false, out);
        uint256 len = _word(enc, 32);
        if (len > enc.length - 64) return (false, out);
        return (true, _copy(enc, 64, len));
    }

    /// @dev Decode `abi.encode(bytes)`; false unless the layout is exactly that.
    function _decodeBytes(bytes memory enc) private pure returns (bool ok, bytes memory out) {
        if (enc.length < 64 || enc.length % 32 != 0) return (false, out);
        if (_word(enc, 0) != 32) return (false, out);
        uint256 len = _word(enc, 32);
        if (len > enc.length - 64) return (false, out);
        return (true, _copy(enc, 64, len));
    }

    /// @dev Decode `abi.encode(bytes[])` with exactly `expected` elements.
    function _decodeBytesArray(bytes memory enc, uint256 expected) private pure returns (bool ok, bytes[] memory out) {
        if (enc.length < 64 + 32 * expected) return (false, out);
        if (_word(enc, 0) != 32 || _word(enc, 32) != expected) return (false, out);
        out = new bytes[](expected);
        uint256 base = 64; // element offsets are relative to the start of the array body
        for (uint256 i; i < expected; ++i) {
            uint256 rel = _word(enc, base + 32 * i);
            if (rel > enc.length) return (false, out);
            uint256 pos = base + rel;
            if (pos + 32 > enc.length) return (false, out);
            uint256 len = _word(enc, pos);
            if (len > enc.length - pos - 32) return (false, out);
            out[i] = _copy(enc, pos + 32, len);
        }
        return (true, out);
    }
}
