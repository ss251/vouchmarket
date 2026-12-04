import { bytesToHex, createPublicClient, decodeFunctionResult, encodeFunctionData, http, parseAbi, stringToBytes, zeroAddress, type Address, type Hex } from "viem";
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
  const client = createPublicClient({ chain: sepolia, transport: http(rpc || undefined) });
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

export type Verdict = "match" | "differs" | "unset";

export function compare(api: string | null | undefined, chain: string | null | undefined): Verdict {
  if (!chain || chain === "0x") return "unset";
  return (api ?? "").toLowerCase() === chain.toLowerCase() ? "match" : "differs";
}
