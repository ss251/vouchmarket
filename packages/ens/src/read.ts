import {
  decodeFunctionResult,
  encodeFunctionData,
  getAddress,
  hexToBytes,
  zeroAddress,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import { universalResolverAbi, universalResolverAddress } from "@agentic-markets/abis";
import { dnsEncode } from "./names.ts";
import { COIN_TYPE_ETH, profileAbi } from "./profiles.ts";
import { decodePaymentPreference, type PaymentAsset } from "./erc7930.ts";

export type RecordQuery = {
  coinTypes?: bigint[];
  texts?: string[];
  datas?: string[];
};

export type NameRecords = {
  name: string;
  node: Hex;
  resolver: Address;
  addresses: Record<string, Hex>;
  texts: Record<string, string>;
  datas: Record<string, Hex>;
};

/**
 * Reads records the way the settlement contract does: `findResolver` on the ENSv2 Universal
 * Resolver, then one `resolve(name, multicall(...))` on the name's own resolver. Calling profile
 * functions directly on an ENSv2 resolver proxy returns empty bytes, so everything goes through
 * `resolve`.
 */
/** An address's primary name on Ethereum through the Universal Resolver, which checks it resolves forward to the address; null when there is none. */
export async function primaryName(client: PublicClient, addr: Address, universalResolver: Address = universalResolverAddress): Promise<string | null> {
  try {
    const [name] = await client.readContract({ address: universalResolver, abi: universalResolverAbi, functionName: "reverse", args: [addr, 60n] });
    return name || null;
  } catch {
    return null;
  }
}

export async function readRecords(
  client: PublicClient,
  name: string,
  query: RecordQuery,
  universalResolver: Address = universalResolverAddress,
): Promise<NameRecords> {
  const dnsName = dnsEncode(name);
  const [resolver, node] = await client.readContract({
    address: universalResolver,
    abi: universalResolverAbi,
    functionName: "findResolver",
    args: [dnsName],
  });
  const empty: NameRecords = { name, node, resolver, addresses: {}, texts: {}, datas: {} };
  if (resolver === zeroAddress) return empty;

  const coinTypes = query.coinTypes ?? [];
  const texts = query.texts ?? [];
  const datas = query.datas ?? [];
  const calls: Hex[] = [
    ...coinTypes.map((c) =>
      encodeFunctionData({ abi: profileAbi, functionName: "addr", args: [node, c] }),
    ),
    ...texts.map((k) => encodeFunctionData({ abi: profileAbi, functionName: "text", args: [node, k] })),
    ...datas.map((k) => encodeFunctionData({ abi: profileAbi, functionName: "data", args: [node, k] })),
  ];
  if (calls.length === 0) return empty;

  const raw = await client.readContract({
    address: resolver,
    abi: profileAbi,
    functionName: "resolve",
    args: [dnsName, encodeFunctionData({ abi: profileAbi, functionName: "multicall", args: [calls] })],
  });
  const results = decodeFunctionResult({ abi: profileAbi, functionName: "multicall", data: raw });

  let i = 0;
  for (const c of coinTypes) {
    empty.addresses[c.toString()] = decodeFunctionResult({
      abi: profileAbi,
      functionName: "addr",
      args: [node, c],
      data: results[i++]!,
    }) as Hex;
  }
  for (const k of texts) {
    empty.texts[k] = decodeFunctionResult({ abi: profileAbi, functionName: "text", data: results[i++]! });
  }
  for (const k of datas) {
    empty.datas[k] = decodeFunctionResult({ abi: profileAbi, functionName: "data", data: results[i++]! });
  }
  return empty;
}

/** The ENSIP-9 Ethereum address of a name, or `null` if it has none. */
export function ethAddressOf(records: NameRecords): Address | null {
  const raw = records.addresses[COIN_TYPE_ETH.toString()];
  if (!raw || raw === "0x") return null;
  const bytes = hexToBytes(raw);
  if (bytes.length !== 20) throw new Error(`${records.name}: address record is ${bytes.length} bytes`);
  return getAddress(raw);
}

export type Payee = {
  name: string;
  node: Hex;
  resolver: Address;
  address: Address | null;
  preference: PaymentAsset[];
  /** Set when the record exists but cannot be parsed; ENSIP-31 says to ignore it then. */
  preferenceError?: string;
};

/** Resolves a payee's payout address and ENSIP-31 preference in one resolver call. */
export async function readPayee(client: PublicClient, name: string): Promise<Payee> {
  const r = await readRecords(client, name, {
    coinTypes: [COIN_TYPE_ETH],
    datas: ["payment-preference"],
  });
  const payee: Payee = {
    name,
    node: r.node,
    resolver: r.resolver,
    address: r.resolver === zeroAddress ? null : ethAddressOf(r),
    preference: [],
  };
  const pref = r.datas["payment-preference"];
  if (pref && pref !== "0x") {
    try {
      payee.preference = decodePaymentPreference(pref);
    } catch (e) {
      payee.preferenceError = (e as Error).message;
    }
  }
  return payee;
}
