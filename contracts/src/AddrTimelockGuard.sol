// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IAddressSetter} from "./interfaces/IENSv2.sol";

/// @title AddrTimelockGuard
/// @notice Holds the address-setting role on an ENSv2 PermissionedResolver so that changing where a
///         name gets paid takes two keys and a delay.
///
///         The owner proposes a new address. It can be executed by anyone once `delay` has passed,
///         unless the sentinel vetoes it first. The owner cannot shorten the delay and cannot set
///         an address directly; the sentinel can only veto. Neither key alone can redirect payments.
///
///         For this to hold, the guard must be the only holder of ROLE_SET_ADDRESS (and its admin
///         bit) on the resolver. Any other authority over the name (registry roles that can swap
///         the resolver, resolver upgrade rights) sits outside this contract and must be removed
///         or documented separately.
contract AddrTimelockGuard {
    enum Status {
        None,
        Pending,
        Vetoed,
        Cancelled,
        Executed
    }

    struct Rotation {
        bytes dnsName;
        uint256 coinType;
        address newAddr;
        uint64 executeAfter;
        Status status;
    }

    IAddressSetter public immutable resolver;
    address public immutable owner;
    address public immutable sentinel;
    uint64 public immutable delay;

    uint256 public rotationCount;
    mapping(bytes32 rotationId => Rotation) internal _rotations;
    /// @notice Last time an address change was executed through this guard, keyed by keccak256(dnsName).
    mapping(bytes32 nameHash => uint64) public lastExecutedAt;

    event AddrRotationProposed(
        bytes32 indexed rotationId, bytes dnsName, uint256 coinType, address indexed newAddr, uint64 executeAfter
    );
    event AddrRotationVetoed(bytes32 indexed rotationId, address indexed sentinel);
    event AddrRotationCancelled(bytes32 indexed rotationId);
    event AddrRotationExecuted(bytes32 indexed rotationId, bytes dnsName, uint256 coinType, address indexed newAddr);

    error OnlyOwner();
    error OnlySentinel();
    error RotationNotFound(bytes32 rotationId);
    error RotationAlreadyFinalized(bytes32 rotationId, Status status);
    error TimelockNotExpired(bytes32 rotationId, uint64 executeAfter);
    error ZeroAddress();
    error SameKeyForOwnerAndSentinel();

    constructor(IAddressSetter _resolver, address _owner, address _sentinel, uint64 _delay) {
        if (address(_resolver) == address(0) || _owner == address(0) || _sentinel == address(0)) revert ZeroAddress();
        if (_owner == _sentinel) revert SameKeyForOwnerAndSentinel();
        resolver = _resolver;
        owner = _owner;
        sentinel = _sentinel;
        delay = _delay;
    }

    /// @notice Queue an address change for `dnsName` (DNS-encoded) on `coinType`.
    function proposeAddrRotation(bytes calldata dnsName, uint256 coinType, address newAddr)
        external
        returns (bytes32 rotationId)
    {
        if (msg.sender != owner) revert OnlyOwner();
        if (newAddr == address(0)) revert ZeroAddress();
        rotationId = keccak256(abi.encode(address(this), ++rotationCount, dnsName, coinType, newAddr));
        uint64 executeAfter = uint64(block.timestamp) + delay;
        _rotations[rotationId] = Rotation({
            dnsName: dnsName,
            coinType: coinType,
            newAddr: newAddr,
            executeAfter: executeAfter,
            status: Status.Pending
        });
        emit AddrRotationProposed(rotationId, dnsName, coinType, newAddr, executeAfter);
    }

    /// @notice Block a pending rotation. Only the sentinel; works until the rotation executes.
    function vetoRotation(bytes32 rotationId) external {
        if (msg.sender != sentinel) revert OnlySentinel();
        Rotation storage r = _pending(rotationId);
        r.status = Status.Vetoed;
        emit AddrRotationVetoed(rotationId, msg.sender);
    }

    /// @notice Withdraw a pending rotation. Only the owner.
    function cancelRotation(bytes32 rotationId) external {
        if (msg.sender != owner) revert OnlyOwner();
        Rotation storage r = _pending(rotationId);
        r.status = Status.Cancelled;
        emit AddrRotationCancelled(rotationId);
    }

    /// @notice Apply a rotation whose delay has passed without a veto. Anyone may call.
    function executeAddrRotation(bytes32 rotationId) external {
        Rotation storage r = _pending(rotationId);
        if (block.timestamp < r.executeAfter) revert TimelockNotExpired(rotationId, r.executeAfter);
        r.status = Status.Executed;
        lastExecutedAt[keccak256(r.dnsName)] = uint64(block.timestamp);
        resolver.setAddress(r.dnsName, r.coinType, abi.encodePacked(r.newAddr));
        emit AddrRotationExecuted(rotationId, r.dnsName, r.coinType, r.newAddr);
    }

    function getRotation(bytes32 rotationId) external view returns (Rotation memory) {
        return _rotations[rotationId];
    }

    function _pending(bytes32 rotationId) internal view returns (Rotation storage r) {
        r = _rotations[rotationId];
        if (r.status == Status.None) revert RotationNotFound(rotationId);
        if (r.status != Status.Pending) revert RotationAlreadyFinalized(rotationId, r.status);
    }
}
