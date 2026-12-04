// Registers the market's agents in the ERC-8004 IdentityRegistry and links each registration to its
// ENS name both ways (ENSIP-25):
//   registry -> name: the agent's registration file lists its ENS name, and the web and MCP endpoints
//   its name publishes as agent-endpoint records; its description is the name's description record
//   once set-agent-records.ts has written one;
//   name -> registry: text `agent-registration[<ERC-7930 registry>][<agentId>]` = "1" on the name.
// Each agent key registers itself (so the agent's wallet is its own key); the market key, which
// administers the resolvers, writes the ENSIP-25 record. Safe to re-run. A delisted agent's file
// keeps active: false and its delisting note; a re-run never reactivates it.
//
//   bun packages/ens/scripts/register-agents.ts                     # plan
//   bun packages/ens/scripts/register-agents.ts --yes               # send
//   bun packages/ens/scripts/register-agents.ts --yes momentum-v2   # only the named labels

import { join } from "node:path";
import { getAddress, parseEventLogs, type Address, type Hex } from "viem";
import { erc8004IdentityRegistryAbi, erc8004IdentityRegistryAddress, permissionedResolverAbi } from "@agentic-markets/abis";
import { readDeployments, writeEnsSection } from "../src/deployments.ts";
import { isLocal, loadAccount, publicClient, walletClient } from "../src/env.ts";
import { readRegistrationFile, registrationFile } from "../src/erc8004.ts";
import { encodeEntry } from "../src/erc7930.ts";
import { dnsEncode } from "../src/names.ts";
import { readRecords } from "../src/read.ts";

type AgentState = { agentId: string; owner: Address; registerTx?: Hex; uriTx?: Hex; textTx?: Hex; uri?: string };

const send = process.argv.includes("--yes");
const only = process.argv.slice(2).filter((a) => !a.startsWith("--"));
if (isLocal() && !process.env.DEPLOYMENTS_FILE) throw new Error("Against a local node, set DEPLOYMENTS_FILE.");
const pc = publicClient();
const chainId = await pc.getChainId();
const cfg = await Bun.file(join(import.meta.dir, "..", "config", "market.sepolia.json")).json();
const traders = (await Bun.file(join(import.meta.dir, "..", "config", "agents.sepolia.json")).json()) as {
  agents: { label: string; keyRole: string; agentContext: string }[];
};
const parent = `${cfg.parent}.eth`;
const ens = (await readDeployments()).ens as Record<string, any>;
if (ens?.parent?.name !== parent) throw new Error(`deployments ens tree is not ${parent}`);
ens.agents ??= {};

/** ENSIP-25 wants the registry as an ERC-7930 interoperable address. */
const registry7930 = encodeEntry({ chainId: BigInt(chainId), token: erc8004IdentityRegistryAddress });

const all = [
  {
    role: "buyer",
    name: `${cfg.buyer.label}.${parent}`,
    description: cfg.buyer.agentContext as string,
    resolver: getAddress(ens.contracts.BuyerResolver.address),
  },
  ...cfg.sellers.map((s: { label: string; agentContext: string }) => ({
    role: "seller",
    name: `${s.label}.${parent}`,
    description: s.agentContext,
    resolver: getAddress(ens.contracts[`SellerResolver:${s.label}`].address),
  })),
  ...traders.agents.map((t) => ({
    role: t.keyRole,
    name: `${t.label}.${parent}`,
    description: t.agentContext,
    resolver: getAddress(ens.contracts[`AgentResolver:${t.label}`].address),
  })),
];
const agents = only.length ? all.filter((a) => only.includes(a.name.slice(0, -`.${parent}`.length))) : all;
if (only.length && agents.length !== only.length) throw new Error(`unknown label in ${only.join(", ")}`);

const market = await loadAccount("deployer");
const marketWc = walletClient(market);

async function wait(hash: Hex, label: string) {
  const r = await pc.waitForTransactionReceipt({ hash });
  if (r.status !== "success") throw new Error(`${label} reverted: ${hash}`);
  console.log(`  ok  ${label}  ${hash}  gas ${r.gasUsed}`);
  return r;
}

console.log(`Registry ${erc8004IdentityRegistryAddress} (ERC-7930 ${registry7930})`);
for (const a of agents) {
  const key = await loadAccount(a.role);
  const st = ens.agents[a.name] as AgentState | undefined;
  console.log(`\n${a.name} (agent key ${key.address})`);
  if (!send) {
    console.log(st ? `  registered as agent ${st.agentId}` : "  would register");
    continue;
  }
  const wc = walletClient(key);
  let agentId = st?.agentId;
  if (!agentId) {
    const hash = await wc.writeContract({
      account: key,
      chain: undefined,
      address: erc8004IdentityRegistryAddress,
      abi: erc8004IdentityRegistryAbi,
      functionName: "register",
      args: [""],
    });
    const r = await wait(hash, "register");
    const [ev] = parseEventLogs({ abi: erc8004IdentityRegistryAbi, eventName: "Registered", logs: r.logs });
    if (!ev) throw new Error("no Registered event");
    agentId = ev.args.agentId.toString();
    ens.agents[a.name] = { agentId, owner: key.address, registerTx: hash } satisfies AgentState;
    await writeEnsSection(ens);
  }
  const state = ens.agents[a.name] as AgentState;

  const current = await pc.readContract({ address: erc8004IdentityRegistryAddress, abi: erc8004IdentityRegistryAbi, functionName: "tokenURI", args: [BigInt(agentId)] });
  const before = readRegistrationFile(current);
  if (before?.delisting) {
    console.log(`  skip: delisted ${before.delisting.date} (${before.delisting.tx}); its file stays active: false`);
    continue;
  }
  if (before?.retired) {
    console.log(`  skip: retired ${before.retired.date}; its file stays active: false`);
    continue;
  }
  const rec = await readRecords(pc, a.name, { coinTypes: [], texts: ["description", "agent-endpoint[web]", "agent-endpoint[mcp]"], datas: [] });
  const uri = registrationFile({
    chainId,
    agentId,
    name: a.name,
    description: rec.texts["description"] || a.description,
    web: rec.texts["agent-endpoint[web]"] || undefined,
    mcp: rec.texts["agent-endpoint[mcp]"] || undefined,
  });
  if (current === uri) console.log("  skip registration file: up to date");
  else {
    const hash = await wc.writeContract({
      account: key,
      chain: undefined,
      address: erc8004IdentityRegistryAddress,
      abi: erc8004IdentityRegistryAbi,
      functionName: "setAgentURI",
      args: [BigInt(agentId), uri],
    });
    await wait(hash, "setAgentURI");
    state.uriTx = hash;
    state.uri = uri;
    await writeEnsSection(ens);
  }

  const textKey = `agent-registration[${registry7930}][${agentId}]`;
  const have = await readRecords(pc, a.name, { coinTypes: [], texts: [textKey], datas: [] });
  if (have.texts[textKey]) console.log(`  skip ${textKey}: already set`);
  else {
    const hash = await marketWc.writeContract({
      account: market,
      chain: undefined,
      address: a.resolver,
      abi: permissionedResolverAbi,
      functionName: "setText",
      args: [dnsEncode(a.name), textKey, "1"],
    });
    await wait(hash, `set ${textKey}`);
    state.textTx = hash;
    await writeEnsSection(ens);
  }
  const check = await readRecords(pc, a.name, { coinTypes: [], texts: [textKey], datas: [] });
  console.log(`  ENSIP-25 check: ${textKey} = ${JSON.stringify(check.texts[textKey] ?? "")}`);
}
