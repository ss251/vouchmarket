import { bytesToHex, createPublicClient, decodeFunctionResult, encodeFunctionData, fallback, http, parseAbi, stringToBytes, zeroAddress, type Address, type Hex } from "viem";
import { normalize } from "viem/ens";
import { sepolia } from "viem/chains";

// Reads an agent's ENS records straight from Sepolia, the way docs/api.md section 5 says the API does:
// findResolver on the ENSv2 Universal Resolver, then one resolve(name, multicall(...)) on the name's resolver.
export const UNIVERSAL_RESOLVER: Address = "0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe";

const urAbi = parseAbi(["function findResolver(bytes name) view returns (address resolver, bytes32 node, uint256 offset)"]);
const profileAbi = parseAbi([
  "function addr(bytes32 node, uint256 coinType) view returns (bytes)",
  "function text(bytes32 node, string key) view returns (string)",
  "function data(bytes32 node, string key) view returns (bytes)",
  "function multicall(bytes[] data) returns (bytes[] results)",
  "function resolve(bytes name, bytes data) view returns (bytes)",
]);

// Sepolia endpoints that answer a browser on any page without a key. viem's own default is a single host that turns
// callers away with 429 when it is busy, and the check then failed with "HTTP request failed". A read that is given no
// endpoint walks this list and ends on viem's default, so one host's refusal does not fail it.
export const PUBLIC_SEPOLIA_RPCS = ["https://ethereum-sepolia-rpc.publicnode.com", "https://sepolia.gateway.tenderly.co", "https://eth-sepolia.api.onfinality.io/public"];

const publicSepolia = () => fallback([...PUBLIC_SEPOLIA_RPCS, undefined].map((url) => http(url, { timeout: 6000, retryCount: 0 })), { retryCount: 0 });

export function dnsEncode(name: string): Hex {
  const parts: number[] = [];
  for (const label of normalize(name).split(".")) {
    const b = stringToBytes(label);
    parts.push(b.length, ...b);
  }
  parts.push(0);
  return bytesToHex(Uint8Array.from(parts));
}

export interface LiveRecords {
  block: bigint;
  resolver: Address;
  addr: Address | null;
  text: Record<string, string>;
  data: Record<string, Hex>;
}

export async function readLive(name: string, texts: string[], datas: string[], rpc?: string, universalResolver: Address = UNIVERSAL_RESOLVER): Promise<LiveRecords> {
  const client = createPublicClient({ chain: sepolia, transport: rpc ? http(rpc) : publicSepolia() });
  const dns = dnsEncode(name);
  const block = await client.getBlockNumber();
  const [resolver, node] = await client.readContract({ address: universalResolver, abi: urAbi, functionName: "findResolver", args: [dns], blockNumber: block });
  const out: LiveRecords = { block, resolver, addr: null, text: {}, data: {} };
  if (resolver === zeroAddress) return out;
  const calls: Hex[] = [
    encodeFunctionData({ abi: profileAbi, functionName: "addr", args: [node, 60n] }),
    ...texts.map((k) => encodeFunctionData({ abi: profileAbi, functionName: "text", args: [node, k] })),
    ...datas.map((k) => encodeFunctionData({ abi: profileAbi, functionName: "data", args: [node, k] })),
  ];
  const raw = await client.readContract({ address: resolver, abi: profileAbi, functionName: "resolve", args: [dns, encodeFunctionData({ abi: profileAbi, functionName: "multicall", args: [calls] })], blockNumber: block });
  const results = decodeFunctionResult({ abi: profileAbi, functionName: "multicall", data: raw });
  let i = 0;
  const a = decodeFunctionResult({ abi: profileAbi, functionName: "addr", data: results[i++]! }) as Hex;
  out.addr = a && a.length === 42 ? (a as Address) : null;
  for (const k of texts) out.text[k] = decodeFunctionResult({ abi: profileAbi, functionName: "text", data: results[i++]! }) as string;
  for (const k of datas) out.data[k] = decodeFunctionResult({ abi: profileAbi, functionName: "data", data: results[i++]! }) as Hex;
  return out;
}

const SEPOLIA_ID = 11155111;

// ERC-7930 interoperable address: version 1, EVM chain type, the chain id's bytes, then the 20-byte address.
export function erc7930(chainId: number, address: string): Hex {
  const ref = chainId.toString(16).padStart(Math.ceil(chainId.toString(16).length / 2) * 2, "0");
  return `0x00010000${(ref.length / 2).toString(16).padStart(2, "0")}${ref}14${address.slice(2).toLowerCase()}`;
}

/** The ENSIP-25 text key that links a name to its ERC-8004 entry; its value is "1". */
export const registrationKey = (link: { registry: string; agentId: string }) => `agent-registration[${erc7930(SEPOLIA_ID, link.registry)}][${link.agentId}]`;

export const scanUrl = (agentId: string) => `https://www.8004scan.io/agents/sepolia/${agentId}`;

const names = new Map<string, { name: string | null; at: number }>();

/** Primary names (reverse records whose forward resolution matches, checked by the Universal Resolver), cached for a minute. */
export async function primaryNames(addrs: string[], rpc?: string): Promise<Record<string, string>> {
  const client = createPublicClient({ chain: sepolia, transport: http(rpc || undefined, { timeout: 4000, retryCount: 0 }) });
  const out: Record<string, string> = {};
  await Promise.all([...new Set(addrs.map((a) => a.toLowerCase()))].map(async (a) => {
    const hit = names.get(a);
    let name = hit && Date.now() - hit.at < 60_000 ? hit.name : undefined;
    if (name === undefined) {
      name = await client.getEnsName({ address: a as Address, universalResolverAddress: UNIVERSAL_RESOLVER }).catch(() => hit?.name ?? null);
      names.set(a, { name, at: Date.now() });
    }
    if (name) out[a] = name;
  }));
  return out;
}

export type Verdict = "match" | "differs" | "unset";

export function compare(api: string | null | undefined, chain: string | null | undefined): Verdict {
  if (!chain || chain === "0x") return "unset";
  return (api ?? "").toLowerCase() === chain.toLowerCase() ? "match" : "differs";
}
