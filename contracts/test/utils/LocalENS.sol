// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IAddrResolver, IDataResolver, IMulticallable} from "../../src/interfaces/IENSv2.sol";

/// @notice In-memory stand-in for UniversalResolverV2 plus one PermissionedResolver, for local
///         unit tests. It reproduces the observable behaviour the contracts depend on:
///         `findResolver` returns (resolver, namehash, 0); `resolve(name, multicall(...))` returns
///         `abi.encode(bytes[])` with each element either a return value or raw revert data.
///         The Sepolia fork tests run the same code paths against the real ENSv2 deployment.
contract LocalENS {
    error UnsupportedResolverProfile(bytes4 selector);
    error NotAuthorized(address caller);

    mapping(bytes32 => address) public addrOf;
    mapping(bytes32 => mapping(string => bytes)) public dataOf;
    mapping(bytes32 => bool) public registered;
    mapping(address => bool) public addressSetter;

    bool public findReverts;
    bool public resolveReverts;
    bool public resolveReturnsJunk;
    /// When set, findResolver reports this address as every registered name's resolver.
    address public resolverOverride;

    function namehash(bytes memory dnsName) public pure returns (bytes32 node) {
        return _namehash(dnsName, 0);
    }

    function _namehash(bytes memory name, uint256 offset) internal pure returns (bytes32) {
        uint256 len = uint8(name[offset]);
        if (len == 0) return bytes32(0);
        bytes32 parent = _namehash(name, offset + 1 + len);
        bytes memory label = new bytes(len);
        for (uint256 i; i < len; ++i) {
            label[i] = name[offset + 1 + i];
        }
        return keccak256(abi.encodePacked(parent, keccak256(label)));
    }

    // ---- test controls ----

    function register(bytes memory dnsName, address a) external returns (bytes32 node) {
        node = namehash(dnsName);
        registered[node] = true;
        addrOf[node] = a;
    }

    function unregister(bytes memory dnsName) external {
        registered[namehash(dnsName)] = false;
    }

    function setAddr(bytes memory dnsName, address a) external {
        addrOf[namehash(dnsName)] = a;
    }

    function setData(bytes memory dnsName, string memory key, bytes memory value) external {
        dataOf[namehash(dnsName)][key] = value;
    }

    function setFlags(bool findReverts_, bool resolveReverts_, bool resolveReturnsJunk_) external {
        findReverts = findReverts_;
        resolveReverts = resolveReverts_;
        resolveReturnsJunk = resolveReturnsJunk_;
    }

    function setResolverOverride(address r) external {
        resolverOverride = r;
    }

    function allowAddressSetter(address who, bool allowed) external {
        addressSetter[who] = allowed;
    }

    // ---- IAddressSetter (PermissionedResolver shape) ----

    function setAddress(bytes calldata dnsName, uint256 coinType, bytes calldata addressBytes) external {
        if (!addressSetter[msg.sender]) revert NotAuthorized(msg.sender);
        require(coinType == 60 && addressBytes.length == 20, "coin");
        addrOf[namehash(dnsName)] = address(bytes20(addressBytes));
    }

    // ---- UniversalResolverV2 ----

    function findResolver(bytes calldata dnsName) external view returns (address, bytes32, uint256) {
        require(!findReverts, "find");
        bytes32 node = namehash(dnsName);
        if (!registered[node]) return (address(0), node, 0);
        return (resolverOverride != address(0) ? resolverOverride : address(this), node, 0);
    }

    // ---- IExtendedResolver ----

    function resolve(bytes calldata dnsName, bytes calldata data) external view returns (bytes memory) {
        require(!resolveReverts, "resolve");
        if (resolveReturnsJunk) return hex"deadbeef";
        bytes4 selector = bytes4(data);
        if (selector == IMulticallable.multicall.selector) {
            bytes[] memory m = abi.decode(data[4:], (bytes[]));
            for (uint256 i; i < m.length; ++i) {
                try this.resolve(dnsName, m[i]) returns (bytes memory v) {
                    m[i] = v;
                } catch (bytes memory v) {
                    m[i] = v;
                }
            }
            return abi.encode(m);
        }
        bytes32 node = namehash(dnsName);
        if (selector == IAddrResolver.addr.selector) {
            return abi.encode(addrOf[node]);
        } else if (selector == IDataResolver.data.selector) {
            (, string memory key) = abi.decode(data[4:], (bytes32, string));
            return abi.encode(dataOf[node][key]);
        }
        revert UnsupportedResolverProfile(selector);
    }
}
