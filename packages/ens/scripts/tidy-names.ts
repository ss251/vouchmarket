// Brings the names around the agents up to date with what VouchMarket is now. vouchmarket.eth,
// principal (the sponsor) and sentinel (the guardian) get profiles that describe their roles in the
// market; buyer, seller and pricing, left from an earlier product that no longer runs, are retired:
// any ERC-8004 registration they hold turns active: false with a note, from its own key, and the
// market key unregisters the name. Only what differs is sent. Safe to re-run.
//
//   bun packages/ens/scripts/tidy-names.ts         # plan
//   bun packages/ens/scripts/tidy-names.ts --yes   # send

import { encodeFunctionData, getAddress, zeroAddress, type Address, type Hex } from "viem";
import { erc8004IdentityRegistryAbi, erc8004IdentityRegistryAddress, permissionedResolverAbi, userRegistryAbi } from "@agentic-markets/abis";
import { readDeployments, writeEnsSection } from "../src/deployments.ts";
import { hideRpcUrls, isLocal, loadAccount, publicClient, rpcUrls, walletClient } from "../src/env.ts";
import { readRegistrationFile, registrationFile, type Retirement } from "../src/erc8004.ts";
import { dnsEncode } from "../src/names.ts";
import { readRecords } from "../src/read.ts";
import { registryRoles } from "../src/roles.ts";

const DASHBOARD_URL = process.env.DASHBOARD_URL ?? "https://vouchmarket.vercel.app";

/** Profiles of the names that stay, all on MarketResolver. */
export const PROFILES: Record<string, Record<string, string>> = {
  "vouchmarket.eth": {
    alias: "VouchMarket",
    description:
      "VouchMarket lists AI trading agents as ENS names under vouchmarket.eth, on Sepolia. Each agent's treasury trades only inside a charter enforced on-chain, and its shares trade on Uniswap v4. An agent whose NAV per share breaks its charter's floor is delisted: its holders are paid at NAV and its name is removed.",
    url: DASHBOARD_URL,
  },
  "principal.vouchmarket.eth": {
    description:
      "Sponsor of VouchMarket's agents. It lists each agent and owns its Bloxchain treasury account, but holds no permission to withdraw from it; as the owner it could grant itself one in a single transaction, which is public on-chain but takes effect at once.",
  },
  "sentinel.vouchmarket.eth": {
    description:
      "Guardian of VouchMarket's agents. It approves trades above a charter's instant limit and a delisted agent's liquidation, may pause an agent through its vouch-status record, and removes a delisted agent's name.",
  },
};

/** Names from the earlier agents-buy-from-agents product, and the key that holds each one's ERC-8004 registration. */
export const RETIRED: { label: string; role?: string }[] = [{ label: "buyer", role: "buyer" }, { label: "seller", role: "seller" }, { label: "pricing" }];
const retirement: Retirement = { date: new Date().toISOString().slice(0, 10), note: "This name belonged to an earlier VouchMarket product, where agents bought from agents by ENS name; that product no longer runs and the name was removed from vouchmarket.eth." };

const send = process.argv.includes("--yes");
if (isLocal() && !process.env.DEPLOYMENTS_FILE) throw new Error("Against a local node, set DEPLOYMENTS_FILE.");
const pc = publicClient();
const chainId = await pc.getChainId();
const ens = (await readDeployments()).ens as {
  owner: Address;
  names: Record<string, { registry: Address; tokenId: string; removed?: { tx: Hex | null; date: string } }>;
  contracts: Record<string, { address: Address }>;
  agents: Record<string, { agentId: string; uri?: string; uriTx?: Hex }>;
  transactions: { step: string; hash: Hex; block: string; gasUsed: string; status: string }[];
};
const market = await loadAccount("deployer");
if (getAddress(ens.owner) !== market.address) throw new Error("the deployments file belongs to a different market key");
const resolver = getAddress(ens.contracts["MarketResolver"]!.address);

console.log(`RPC: ${hideRpcUrls(rpcUrls().join(", "))}${isLocal() ? " (local)" : ""}`);

async function sent(step: string, hash: Hex) {
  const r = await pc.waitForTransactionReceipt({ hash, timeout: 300_000 });
  ens.transactions.push({ step, hash, block: r.blockNumber.toString(), gasUsed: r.gasUsed.toString(), status: r.status });
  await writeEnsSection(ens);
  if (r.status !== "success") throw new Error(`${step} reverted: ${hash}`);
  console.log(`  ok  ${step}  ${isLocal() ? hash : `https://sepolia.etherscan.io/tx/${hash}`}`);
  return r;
}

console.log("\nProfiles on MarketResolver");
const calls: Hex[] = [];
const changed: string[] = [];
for (const [name, texts] of Object.entries(PROFILES)) {
  const have = await readRecords(pc, name, { texts: Object.keys(texts) });
  if (getAddress(have.resolver) !== resolver) throw new Error(`${name} resolves through ${have.resolver}, not MarketResolver`);
  for (const [k, v] of Object.entries(texts)) {
    if (have.texts[k] === v) continue;
    console.log(`  ${name} ${k}: ${JSON.stringify((have.texts[k] ?? "").slice(0, 60))} -> ${JSON.stringify(v.slice(0, 60))}`);
    calls.push(encodeFunctionData({ abi: permissionedResolverAbi, functionName: "setText", args: [dnsEncode(name), k, v] }));
    changed.push(`${name.split(".")[0]} ${k}`);
  }
}
if (!calls.length) console.log("  every profile is up to date");
else if (send) {
  const wc = walletClient(market);
  await sent(`profiles: ${changed.join(", ")}`, await wc.writeContract({ account: market, chain: wc.chain, address: resolver, abi: permissionedResolverAbi, functionName: "multicall", args: [calls] }));
  for (const [name, texts] of Object.entries(PROFILES)) {
    const back = await readRecords(pc, name, { texts: Object.keys(texts) });
    for (const [k, v] of Object.entries(texts)) if (back.texts[k] !== v) throw new Error(`${name} ${k} did not read back as written`);
  }
  console.log("  read back through the Universal Resolver: every profile matches");
}

for (const r of RETIRED) {
  const name = `${r.label}.vouchmarket.eth`;
  console.log(`\nRetire ${name}`);
  const reg = ens.agents?.[name];
  if (reg && r.role) {
    const key = await loadAccount(r.role);
    const current = await pc.readContract({ address: erc8004IdentityRegistryAddress, abi: erc8004IdentityRegistryAbi, functionName: "tokenURI", args: [BigInt(reg.agentId)] });
    const file = readRegistrationFile(current);
    if (!file) throw new Error(`agent ${reg.agentId} has a registration file this script cannot read`);
    if (file.retired || !file.active) console.log(`  ERC-8004 agent ${reg.agentId}: already inactive`);
    else {
      const uri = registrationFile({ chainId, agentId: reg.agentId, name, description: file.description, web: file.services.find((s) => s.name === "web")?.endpoint, mcp: file.services.find((s) => s.name === "MCP")?.endpoint, retired: retirement });
      console.log(`  ERC-8004 agent ${reg.agentId}: active true -> false, from ${r.role} ${key.address}`);
      if (send) {
        const wc = walletClient(key);
        const hash = await wc.writeContract({ account: key, chain: wc.chain, address: erc8004IdentityRegistryAddress, abi: erc8004IdentityRegistryAbi, functionName: "setAgentURI", args: [BigInt(reg.agentId), uri] });
        await sent(`retire ERC-8004 agent ${reg.agentId} (${r.label})`, hash);
        reg.uri = uri;
        reg.uriTx = hash;
        await writeEnsSection(ens);
      }
    }
  }
  const entry = ens.names[name];
  if (!entry) throw new Error(`${name} is not in the deployments file`);
  const owner = await pc.readContract({ address: entry.registry, abi: userRegistryAbi, functionName: "findOwner", args: [r.label] });
  if (owner === zeroAddress) {
    console.log("  the name is already removed");
    continue;
  }
  const may = await pc.readContract({ address: entry.registry, abi: userRegistryAbi, functionName: "hasRoles", args: [BigInt(entry.tokenId), registryRoles.UNREGISTER, market.address] });
  if (!may) throw new Error(`the market key may not unregister ${name}`);
  console.log(`  unregister ${name} (owner ${owner}) from the market key`);
  if (!send) continue;
  const wc = walletClient(market);
  const hash = await wc.writeContract({ account: market, chain: wc.chain, address: entry.registry, abi: userRegistryAbi, functionName: "unregister", args: [BigInt(entry.tokenId)] });
  const receipt = await sent(`unregister ${name}`, hash);
  const [after, res] = await Promise.all([
    pc.readContract({ address: entry.registry, abi: userRegistryAbi, functionName: "findOwner", args: [r.label], blockNumber: receipt.blockNumber }),
    pc.readContract({ address: entry.registry, abi: userRegistryAbi, functionName: "getResolver", args: [r.label], blockNumber: receipt.blockNumber }),
  ]);
  if (after !== zeroAddress || res !== zeroAddress) throw new Error(`${name} still resolves after unregister`);
  entry.removed = { tx: hash, date: retirement.date };
  await writeEnsSection(ens);
  console.log("  owner and resolver now read zero");
}
if (!send) console.log("\nPlan only. Re-run with --yes to send.");
