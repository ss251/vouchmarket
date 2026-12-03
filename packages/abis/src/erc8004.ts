import { parseAbi } from "viem";

/**
 * ERC-8004 IdentityRegistry on Ethereum Sepolia, from the erc-8004/erc-8004-contracts README
 * (same address on the other testnets it lists). Surface taken from its abis/IdentityRegistry.json.
 */
export const erc8004IdentityRegistryAddress = "0x8004A818BFB912233c491871b3d84c89A494BD9e" as const;

export const erc8004IdentityRegistryAbi = parseAbi([
  "function register(string agentURI) returns (uint256 agentId)",
  "function setAgentURI(uint256 agentId, string newURI)",
  "function tokenURI(uint256 tokenId) view returns (string)",
  "function ownerOf(uint256 tokenId) view returns (address)",
  "function getAgentWallet(uint256 agentId) view returns (address)",
  "function getMetadata(uint256 agentId, string metadataKey) view returns (bytes)",
  "event Registered(uint256 indexed agentId, string agentURI, address indexed owner)",
]);
