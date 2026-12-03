// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IUniversalResolverV2, IAddressSetter} from "./interfaces/IENSv2.sol";
import {ENSv2ReaderLib} from "./libraries/ENSv2ReaderLib.sol";

/// @title AddrTimelockGuard
/// @notice Holds the address-setting role on ENSv2 PermissionedResolvers so that changing where an
///         agent's name gets paid takes a request, a delay, and no veto.
///
///         A change can be requested by the name itself (its current ETH address) or by the org key.
///         It applies only after `delay`, and the sentinel can veto it until then. Every reader of
///         the ENS record, not only our settlement, therefore sees an address that survived the
///         veto window. Neither the org key nor the sentinel can redirect payments on its own: the
///         org cannot skip the delay, and the sentinel can only veto.
///
///         The guard serves any number of names; it finds each name's resolver through the Universal
///         Resolver at execution. For the guarantee to hold, the guard must be the only holder of
///         the resolver's address-setting role (and its admin bit). Any other authority over a name
///         (registry roles that can replace the resolver, resolver upgrade rights) sits outside this
///         contract and must be removed or documented.
contract AddrTimelockGuard {
    enum Status {
        None,
        Pending,
        Vetoed,
        Cancelled,
        Executed
    }

    enum DropReason {
        Stale,
        RequesterLostName,
        ResolverChanged
    }

    struct Change {
        bytes dnsName;
        bytes32 node;
        /// Resolver the name used at request time; the change applies only to that resolver.
        address resolver;
        address newAddr;
        address requester;
        uint64 requestedAt;
        /// Number of changes executed for the node when this one was requested.
        uint64 epoch;
        uint64 executeAfter;
        Status status;
    }

    uint256 internal constant COIN_TYPE_ETH = 60;

    IUniversalResolverV2 public immutable universalResolver;
    address public immutable org;
    address public immutable sentinel;
    uint64 public immutable delay;

    uint256 public changeCount;
    mapping(bytes32 changeId => Change) internal _changes;
    mapping(bytes32 node => uint256) public pendingChanges;
    /// @notice Names that put themselves under this guard. Only enrolled names can have changes,
    ///         and the settlement reads the guard only for enrolled names.
    mapping(bytes32 node => bool) public enrolled;
    /// @notice When a change for `node` was last executed (read by the settlement's cooldown).
    mapping(bytes32 node => uint64) public lastExecutedAt;
    /// @notice How many changes have executed for `node`. A change requested before the latest
    ///         execution is stale and can no longer execute.
    mapping(bytes32 node => uint64) public executedChanges;

    event Enrolled(bytes32 indexed node, address indexed by);
    event AddressChangeRequested(
        bytes32 indexed changeId, bytes32 indexed node, address indexed newAddr, address requester, uint64 executeAfter
    );
    event AddressChangeVetoed(bytes32 indexed changeId, address indexed sentinel);
    event AddressChangeCancelled(bytes32 indexed changeId);
    /// @notice A change that could never apply was removed by `executeAddressChange`.
    event AddressChangeDropped(bytes32 indexed changeId, DropReason reason);
    event AddressChangeExecuted(bytes32 indexed changeId, bytes32 indexed node, address indexed newAddr);

    error NotNameOrOrg(address caller, address nameAddr);
    error OnlySentinel();
    error OnlyRequesterOrOrg();
    error ChangeNotFound(bytes32 changeId);
    error ChangeAlreadyFinalized(bytes32 changeId, Status status);
    error TimelockNotExpired(bytes32 changeId, uint64 executeAfter);
    error NameNotResolvable(bytes dnsName);
    error ZeroAddress();
    error SameKeyForOrgAndSentinel();
    error ZeroDelay();
    error NotEnrolled(bytes32 node);
    error ChangeAlreadyPending(bytes32 node);

    constructor(IUniversalResolverV2 _universalResolver, address _org, address _sentinel, uint64 _delay) {
        if (address(_universalResolver) == address(0) || _org == address(0) || _sentinel == address(0)) {
            revert ZeroAddress();
        }
        if (_org == _sentinel) revert SameKeyForOrgAndSentinel();
        if (_delay == 0) revert ZeroDelay();
        universalResolver = _universalResolver;
        org = _org;
        sentinel = _sentinel;
        delay = _delay;
    }

    /// @notice Put a name under this guard, for good. Only the name's current address can enrol it,
    ///         and the resolver must give this guard its address-setting role for the guard to
    ///         execute changes.
    function enroll(bytes calldata dnsName) external returns (bytes32 node) {
        (ENSv2ReaderLib.ReadStatus status, ENSv2ReaderLib.Payee memory p) =
            ENSv2ReaderLib.readPayee(universalResolver, dnsName);
        if (status != ENSv2ReaderLib.ReadStatus.Ok) revert NameNotResolvable(dnsName);
        if (msg.sender != p.addr || p.addr == address(0)) revert NotNameOrOrg(msg.sender, p.addr);
        node = p.node;
        if (!enrolled[node]) {
            enrolled[node] = true;
            emit Enrolled(node, msg.sender);
        }
    }

    /// @notice Queue a change of `dnsName`'s ETH address to `newAddr`.
    /// @dev Callable by the name's current address or the org key, for an enrolled name with no
    ///      other pending change.
    function requestAddressChange(bytes calldata dnsName, address newAddr) external returns (bytes32 changeId) {
        if (newAddr == address(0)) revert ZeroAddress();
        (ENSv2ReaderLib.ReadStatus status, ENSv2ReaderLib.Payee memory p) =
            ENSv2ReaderLib.readPayee(universalResolver, dnsName);
        if (status != ENSv2ReaderLib.ReadStatus.Ok) revert NameNotResolvable(dnsName);
        if (!enrolled[p.node]) revert NotEnrolled(p.node);
        if (msg.sender != org && (msg.sender != p.addr || p.addr == address(0))) {
            revert NotNameOrOrg(msg.sender, p.addr);
        }
        // One pending change per name, for everyone: nobody can flood the sentinel, and two
        // changes never race. The org can cancel a pending change and then request its own.
        if (pendingChanges[p.node] != 0) revert ChangeAlreadyPending(p.node);

        changeId = keccak256(abi.encode(address(this), ++changeCount, p.node, newAddr));
        uint64 executeAfter = uint64(block.timestamp) + delay;
        _changes[changeId] = Change({
            dnsName: dnsName,
            node: p.node,
            resolver: p.resolver,
            newAddr: newAddr,
            requester: msg.sender,
            requestedAt: uint64(block.timestamp),
            epoch: executedChanges[p.node],
            executeAfter: executeAfter,
            status: Status.Pending
        });
        ++pendingChanges[p.node];
        emit AddressChangeRequested(changeId, p.node, newAddr, msg.sender, executeAfter);
    }

    /// @notice Block a pending change. Sentinel only.
    function vetoAddressChange(bytes32 changeId) external {
        if (msg.sender != sentinel) revert OnlySentinel();
        Change storage c = _pending(changeId);
        c.status = Status.Vetoed;
        --pendingChanges[c.node];
        emit AddressChangeVetoed(changeId, msg.sender);
    }

    /// @notice Withdraw a pending change. Its requester or the org key.
    function cancelAddressChange(bytes32 changeId) external {
        Change storage c = _pending(changeId);
        if (msg.sender != c.requester && msg.sender != org) revert OnlyRequesterOrOrg();
        c.status = Status.Cancelled;
        --pendingChanges[c.node];
        emit AddressChangeCancelled(changeId);
    }

    /// @notice Apply a change whose delay has passed without a veto. Anyone may call.
    /// @dev A change that can never apply is dropped instead (status Cancelled), so it stops
    ///      counting as pending: one requested before the name's last executed change, or one
    ///      whose requester (other than the org) no longer holds the name's address. Dropping
    ///      needs no waiting.
    function executeAddressChange(bytes32 changeId) external {
        Change storage c = _pending(changeId);
        if (c.epoch != executedChanges[c.node]) return _drop(changeId, c, DropReason.Stale);
        (ENSv2ReaderLib.ReadStatus status, ENSv2ReaderLib.Payee memory p) =
            ENSv2ReaderLib.readPayee(universalResolver, c.dnsName);
        if (status != ENSv2ReaderLib.ReadStatus.Ok) revert NameNotResolvable(c.dnsName);
        if (p.resolver != c.resolver) return _drop(changeId, c, DropReason.ResolverChanged);
        if (c.requester != org && c.requester != p.addr) return _drop(changeId, c, DropReason.RequesterLostName);
        if (block.timestamp < c.executeAfter) revert TimelockNotExpired(changeId, c.executeAfter);

        c.status = Status.Executed;
        --pendingChanges[c.node];
        lastExecutedAt[c.node] = uint64(block.timestamp);
        ++executedChanges[c.node];
        address resolver = p.resolver;
        IAddressSetter(resolver).setAddress(c.dnsName, COIN_TYPE_ETH, abi.encodePacked(c.newAddr));
        emit AddressChangeExecuted(changeId, c.node, c.newAddr);
    }

    function _drop(bytes32 changeId, Change storage c, DropReason reason) internal {
        c.status = Status.Cancelled;
        --pendingChanges[c.node];
        emit AddressChangeDropped(changeId, reason);
    }

    function hasPendingChange(bytes32 node) external view returns (bool) {
        return pendingChanges[node] != 0;
    }

    function getChange(bytes32 changeId) external view returns (Change memory) {
        return _changes[changeId];
    }

    function _pending(bytes32 changeId) internal view returns (Change storage c) {
        c = _changes[changeId];
        if (c.status == Status.None) revert ChangeNotFound(changeId);
        if (c.status != Status.Pending) revert ChangeAlreadyFinalized(changeId, c.status);
    }
}
