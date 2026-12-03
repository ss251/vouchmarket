import { parseAbi } from "viem";

// AddrTimelockGuard surface from C1's contracts/src/AddrTimelockGuard.sol (branch fm/am-c1 at
// 4dc1682). The guard is the only writer of a seller's addr(60); a seller enrols its name once.
export const addrTimelockGuardAbi = parseAbi([
  "function enroll(bytes dnsName) returns (bytes32 node)",
  "function enrolled(bytes32 node) view returns (bool)",
  "function requestAddressChange(bytes dnsName, address newAddr) returns (bytes32 changeId)",
  "function vetoAddressChange(bytes32 changeId)",
  "function cancelAddressChange(bytes32 changeId)",
  "function executeAddressChange(bytes32 changeId)",
  "function hasPendingChange(bytes32 node) view returns (bool)",
  "function lastExecutedAt(bytes32 node) view returns (uint64)",
  "event Enrolled(bytes32 indexed node, address indexed by)",
  "event AddressChangeRequested(bytes32 indexed changeId, bytes32 indexed node, address indexed newAddr, address requester, uint64 executeAfter)",
  "event AddressChangeVetoed(bytes32 indexed changeId, address indexed sentinel)",
  "event AddressChangeCancelled(bytes32 indexed changeId)",
  "event AddressChangeExecuted(bytes32 indexed changeId, bytes32 indexed node, address indexed newAddr)",
  "error NotNameOrOrg(address caller, address nameAddr)",
  "error OnlySentinel()",
  "error OnlyRequesterOrOrg()",
  "error ChangeNotFound(bytes32 changeId)",
  "error TimelockNotExpired(bytes32 changeId, uint64 executeAfter)",
  "error NameNotResolvable(bytes dnsName)",
  "error NotEnrolled(bytes32 node)",
  "error ChangeAlreadyPending(bytes32 node)",
]);
