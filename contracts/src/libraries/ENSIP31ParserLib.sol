// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

/// @title ENSIP31ParserLib
/// @notice Reads an ENSIP-31 `payment-preference` data record and answers one question:
///         does this name accept `token` on chain `chainId`?
/// @dev The record is a concatenation of ERC-7930 v1 interoperable addresses with no separators:
///
///      | field        | size          | notes                                  |
///      | ------------ | ------------- | -------------------------------------- |
///      | version      | 2 bytes       | must be 0x0001                         |
///      | chainType    | 2 bytes       | 0x0000 = EVM (eip155)                  |
///      | chainRefLen  | 1 byte        |                                        |
///      | chainRef     | chainRefLen   | big-endian chain id for EVM            |
///      | addressLen   | 1 byte        | 20 for a token, 0 for the native asset |
///      | address      | addressLen    |                                        |
///
///      Parsing is strict: a truncated entry, an unknown version, or an EVM entry whose address
///      is neither 0 nor 20 bytes makes the whole record malformed. Entries for other chain types
///      are length-checked and skipped.
library ENSIP31ParserLib {
    enum Verdict {
        /// The record is empty: the name states no preference, so any asset is acceptable.
        NoPreference,
        /// The record lists `token` on `chainId`.
        Accepted,
        /// The record is well formed but does not list `token` on `chainId`.
        NotListed,
        /// The record cannot be parsed.
        Malformed
    }

    uint16 internal constant ERC7930_VERSION = 0x0001;
    uint16 internal constant CHAIN_TYPE_EVM = 0x0000;

    /// @notice Check `pref` against an asset on a chain. Never reverts.
    /// @param pref The raw `payment-preference` record.
    /// @param chainId The EVM chain id the payment happens on.
    /// @param token The ERC-20 paid out, or `address(0)` for the chain's native asset.
    function check(bytes memory pref, uint256 chainId, address token) internal pure returns (Verdict) {
        uint256 len = pref.length;
        if (len == 0) return Verdict.NoPreference;

        bool found;
        uint256 i;
        while (i < len) {
            // version (2) + chainType (2) + chainRefLen (1) + addressLen (1) is the smallest entry.
            if (len - i < 6) return Verdict.Malformed;
            uint256 version = (uint256(uint8(pref[i])) << 8) | uint8(pref[i + 1]);
            if (version != ERC7930_VERSION) return Verdict.Malformed;
            uint256 chainType = (uint256(uint8(pref[i + 2])) << 8) | uint8(pref[i + 3]);
            uint256 refLen = uint8(pref[i + 4]);
            i += 5;
            if (len - i < refLen + 1) return Verdict.Malformed;
            uint256 refStart = i;
            i += refLen;
            uint256 addrLen = uint8(pref[i]);
            i += 1;
            if (len - i < addrLen) return Verdict.Malformed;
            uint256 addrStart = i;
            i += addrLen;

            if (chainType != CHAIN_TYPE_EVM) continue;
            if (addrLen != 0 && addrLen != 20) return Verdict.Malformed;
            if (found || refLen == 0 || refLen > 32) continue;
            if (_readUint(pref, refStart, refLen) != chainId) continue;
            if (addrLen == 0) {
                if (token == address(0)) found = true;
            } else if (address(uint160(_readUint(pref, addrStart, 20))) == token) {
                found = true;
            }
        }
        return found ? Verdict.Accepted : Verdict.NotListed;
    }

    /// @notice True when a payment of `token` on `chainId` satisfies the record.
    /// @dev An empty record accepts everything. A malformed record accepts nothing.
    function accepts(bytes memory pref, uint256 chainId, address token) internal pure returns (bool) {
        Verdict v = check(pref, chainId, token);
        return v == Verdict.NoPreference || v == Verdict.Accepted;
    }

    /// @notice Encode one EVM entry, with the chain id in its shortest big-endian form.
    function encodeEvm(uint256 chainId, address token) internal pure returns (bytes memory) {
        bytes memory ref = _minimalBigEndian(chainId);
        if (token == address(0)) {
            return abi.encodePacked(ERC7930_VERSION, CHAIN_TYPE_EVM, uint8(ref.length), ref, uint8(0));
        }
        return abi.encodePacked(ERC7930_VERSION, CHAIN_TYPE_EVM, uint8(ref.length), ref, uint8(20), token);
    }

    function _readUint(bytes memory data, uint256 start, uint256 n) private pure returns (uint256 v) {
        for (uint256 k; k < n; ++k) {
            v = (v << 8) | uint8(data[start + k]);
        }
    }

    function _minimalBigEndian(uint256 v) private pure returns (bytes memory out) {
        uint256 n;
        for (uint256 t = v; t != 0; t >>= 8) {
            ++n;
        }
        if (n == 0) n = 1;
        out = new bytes(n);
        for (uint256 k = n; k > 0; --k) {
            out[k - 1] = bytes1(uint8(v));
            v >>= 8;
        }
    }
}
