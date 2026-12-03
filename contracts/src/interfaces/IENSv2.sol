// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

/// @notice The read entry point of ENSv2: UniversalResolverV2 behind
///         UpgradableUniversalResolverProxy (Sepolia 0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe).
interface IUniversalResolverV2 {
    /// @param name DNS-encoded name.
    /// @return resolver The resolver responsible for `name`, or zero.
    /// @return node The namehash of `name`.
    /// @return offset Byte offset in `name` of the label where the resolver was found.
    function findResolver(bytes calldata name) external view returns (address resolver, bytes32 node, uint256 offset);
}

/// @notice ENSIP-10 wildcard entry point, implemented by ENSv2 PermissionedResolver.
interface IExtendedResolver {
    function resolve(bytes calldata name, bytes calldata data) external view returns (bytes memory);
}

interface IMulticallable {
    function multicall(bytes[] calldata data) external returns (bytes[] memory results);
}

/// @notice ENSIP-1 `addr(node)`.
interface IAddrResolver {
    function addr(bytes32 node) external view returns (address payable);
}

/// @notice ENSIP-24 arbitrary data records.
interface IDataResolver {
    function data(bytes32 node, string calldata key) external view returns (bytes memory);
}

/// @notice The ENSv2 PermissionedResolver address setter. `name` is DNS-encoded.
interface IAddressSetter {
    function setAddress(bytes calldata name, uint256 coinType, bytes calldata addressBytes) external;
}
