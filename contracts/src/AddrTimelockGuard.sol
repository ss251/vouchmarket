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

    struct Change {
        bytes dnsName;
        bytes32 node;
        address newAddr;
        address requester;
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

    event AddressChangeRequested(
        bytes32 indexed changeId, bytes32 indexed node, address indexed newAddr, address requester, uint64 executeAfter
    );
    event AddressChangeVetoed(bytes32 indexed changeId, address indexed sentinel);
    event AddressChangeCancelled(bytes32 indexed changeId);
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

    constructor(IUniversalResolverV2 _universalResolver, address _org, address _sentinel, uint64 _delay) {
        if (address(_universalResolver) == address(0) || _org == address(0) || _sentinel == address(0)) {
            revert ZeroAddress();
        }
        if (_org == _sentinel) revert SameKeyForOrgAndSentinel();
        universalResolver = _universalResolver;
        org = _org;
        sentinel = _sentinel;
        delay = _delay;
    }

    /// @notice Queue a change of `dnsName`'s ETH address to `newAddr`.
    /// @dev Callable by the name's current address or the org key.
    function requestAddressChange(bytes calldata dnsName, address newAddr) external returns (bytes32 changeId) {
        if (newAddr == address(0)) revert ZeroAddress();
        (ENSv2ReaderLib.ReadStatus status, ENSv2ReaderLib.Payee memory p) =
            ENSv2ReaderLib.readPayee(universalResolver, dnsName);
        if (status != ENSv2ReaderLib.ReadStatus.Ok) revert NameNotResolvable(dnsName);
        if (msg.sender != org && (msg.sender != p.addr || p.addr == address(0))) revert NotNameOrOrg(msg.sender, p.addr);

        changeId = keccak256(abi.encode(address(this), ++changeCount, p.node, newAddr));
        uint64 executeAfter = uint64(block.timestamp) + delay;
        _changes[changeId] = Change({
            dnsName: dnsName,
            node: p.node,
            newAddr: newAddr,
            requester: msg.sender,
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
    function executeAddressChange(bytes32 changeId) external {
        Change storage c = _pending(changeId);
        if (block.timestamp < c.executeAfter) revert TimelockNotExpired(changeId, c.executeAfter);
        c.status = Status.Executed;
        --pendingChanges[c.node];
        (address resolver,,) = universalResolver.findResolver(c.dnsName);
        if (resolver == address(0)) revert NameNotResolvable(c.dnsName);
        IAddressSetter(resolver).setAddress(c.dnsName, COIN_TYPE_ETH, abi.encodePacked(c.newAddr));
        emit AddressChangeExecuted(changeId, c.node, c.newAddr);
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
