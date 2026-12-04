// The agent's own record writes: nav, holdings and last-trade on its resolver, sent from the agent's
// key under the setter roles wire-agents.ts delegated. One multicall per update.

import { encodeFunctionData, type Account, type Address, type Hex, type PublicClient, type WalletClient } from "viem";
import { permissionedResolverAbi } from "@agentic-markets/abis";
import { dnsEncode } from "./names.ts";

export type AgentSelfRecords = { nav?: string; holdings?: string; "last-trade"?: string };

export async function writeAgentRecords(
  pc: PublicClient,
  wc: WalletClient,
  agent: Account,
  resolver: Address,
  name: string,
  records: AgentSelfRecords,
): Promise<Hex> {
  const calls = Object.entries(records)
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) =>
      encodeFunctionData({ abi: permissionedResolverAbi, functionName: "setText", args: [dnsEncode(name), k, v as string] }),
    );
  if (!calls.length) throw new Error("no records to write");
  const hash = await wc.writeContract({
    account: agent,
    chain: wc.chain,
    address: resolver,
    abi: permissionedResolverAbi,
    functionName: "multicall",
    args: [calls],
  });
  const r = await pc.waitForTransactionReceipt({ hash });
  if (r.status !== "success") throw new Error(`record write reverted: ${hash}`);
  return hash;
}
