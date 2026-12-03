import { parseAbi } from "viem";

// Resolver profile functions (ENSIP-1, -5, -9, -24) and the extended-resolver entry point
// (ENSIP-10). ENSv2's PermissionedResolver serves these through `resolve(name, data)`; its own
// ABI omits them, so they are declared here for encoding and decoding.
export const profileAbi = parseAbi([
  "function addr(bytes32 node) view returns (address)",
  "function addr(bytes32 node, uint256 coinType) view returns (bytes)",
  "function text(bytes32 node, string key) view returns (string)",
  "function data(bytes32 node, string key) view returns (bytes)",
  "function multicall(bytes[] data) returns (bytes[] results)",
  "function resolve(bytes name, bytes data) view returns (bytes)",
]);

/** SLIP-44 coin type for Ethereum, used by ENSIP-9 address records. */
export const COIN_TYPE_ETH = 60n;
