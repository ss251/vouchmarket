// Fork check: the agent key writes its own records, and cannot write its address or context.
//   RPC_URL=http://127.0.0.1:8611 DEPLOYMENTS_FILE=... bun packages/ens/scripts/check-agent-writes.ts ai-bull
import { getAddress, type Address } from "viem";
import { permissionedResolverAbi } from "@agentic-markets/abis";
import { writeAgentRecords } from "../src/agentRecords.ts";
import { readDeployments } from "../src/deployments.ts";
import { isLocal, loadAccount, publicClient, walletClient } from "../src/env.ts";
import { dnsEncode } from "../src/names.ts";
import { readRecords } from "../src/read.ts";

const label = process.argv[2] ?? "ai-bull";
const name = `${label}.vouchmarket.eth`;
const pc = publicClient();
const ens = (await readDeployments()).ens as { contracts: Record<string, { address: Address }> };
const resolver = getAddress(ens.contracts[`AgentResolver:${label}`]!.address);
const agent = await loadAccount(`agent-${label}`);
if (isLocal()) await pc.request({ method: "anvil_setBalance" as never, params: [agent.address, "0x2386F26FC10000"] as never });
const wc = walletClient(agent);
const stamp = new Date().toISOString();
const hash = await writeAgentRecords(pc, wc, agent, resolver, name, { nav: JSON.stringify({ navPerShareUsd: "1.000000", time: stamp }), "last-trade": `check ${stamp}` });
console.log(`agent wrote its own records: ${hash}`);
const r = await readRecords(pc, name, { texts: ["nav", "last-trade"] });
console.log(`  nav = ${r.texts.nav}\n  last-trade = ${r.texts["last-trade"]}`);
for (const [what, fn, args] of [
  ["addr", "setAddress", [dnsEncode(name), 60n, agent.address]],
  ["agent-context", "setText", [dnsEncode(name), "agent-context", "changed"]],
] as const) {
  try {
    await pc.simulateContract({ account: agent, address: resolver, abi: permissionedResolverAbi, functionName: fn as never, args: args as never });
    throw new Error(`agent could write ${what}`);
  } catch (e) {
    if ((e as Error).message.startsWith("agent could")) throw e;
    console.log(`  agent cannot write ${what}: refused`);
  }
}
