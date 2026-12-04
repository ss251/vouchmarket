// Writes the listing records on each listed agent's name from the market key, which administers the
// agents' resolvers: charter-hash, treasury and share-token (read from VouchMarket and
// CharterSettlement), the ENSIP-26 agent-context, agent-endpoint[web] and agent-endpoint[mcp] (the
// API's /mcp/<label>; --no-mcp leaves it out), the ENSIP-31 payment
// preference, and the profile (alias, description, url, avatar). Only records that differ from what
// the name carries are sent, in one multicall per name, and each is read back through the Universal
// Resolver. A name that was removed or a listing that was delisted is left alone. Safe to re-run;
// run it after every listing.
//
//   bun packages/fleet/scripts/set-agent-records.ts                  # plan for every agent in the config
//   bun packages/fleet/scripts/set-agent-records.ts --full ai-bull   # plan, printing each value whole
//   bun packages/fleet/scripts/set-agent-records.ts --yes ai-bull    # send, for the named labels

import { join } from "node:path";
import { encodeFunctionData, getAddress, type Address, type Hex } from "viem";
import { erc8004IdentityRegistryAddress, permissionedResolverAbi } from "@agentic-markets/abis";
import { LAUNCH_STRATEGIES } from "@agentic-markets/agents/strategies";
import type { AgentNameConfig, FeeAsset } from "@agentic-markets/ens/agents";
import { readDeployments, writeEnsSection } from "@agentic-markets/ens/deployments";
import { hideRpcUrls, isLocal, loadAccount, publicClient, rpcUrls, walletClient } from "@agentic-markets/ens/env";
import { encodePaymentPreference } from "@agentic-markets/ens/erc7930";
import { agentRecords, readListingFacts, recordChanges, type RecordSet } from "@agentic-markets/ens/listingRecords";
import { dnsEncode } from "@agentic-markets/ens/names";
import { readRecords } from "@agentic-markets/ens/read";
import { marketContracts } from "@agentic-markets/governed/contracts";

export const DASHBOARD_URL = process.env.DASHBOARD_URL ?? "https://vouchmarket.vercel.app";
export const PUBLIC_API_URL = process.env.PUBLIC_API_URL ?? "https://vouch-api-production-3bd738b5.up.railway.app";

const args = process.argv.slice(2);
const send = args.includes("--yes");
const full = args.includes("--full");
const only = args.filter((a) => !a.startsWith("--"));
if (isLocal() && !process.env.DEPLOYMENTS_FILE) throw new Error("Against a local node, set DEPLOYMENTS_FILE.");

const cfg = (await Bun.file(join(import.meta.dir, "..", "..", "ens", "config", "agents.sepolia.json")).json()) as { parent: string; feeAsset: FeeAsset[]; agents: AgentNameConfig[] };
const agents = only.length ? cfg.agents.filter((a) => only.includes(a.label)) : cfg.agents;
if (only.length && agents.length !== only.length) throw new Error(`unknown label in ${only.join(", ")}`);

const pc = publicClient();
const mc = await marketContracts();
if (!mc.market || !mc.settlement || !mc.quote) throw new Error("the deployments file has no VouchMarket, CharterSettlement or tUSDC");
const ens = (await readDeployments()).ens as {
  owner: Address;
  names: Record<string, { node: Hex }>;
  contracts: Record<string, { address: Address }>;
  agents?: Record<string, { agentId: string }>;
  transactions: { step: string; hash: Hex; block: string; gasUsed: string; status: string }[];
};
const market = await loadAccount("deployer");
if (getAddress(ens.owner) !== market.address) throw new Error("the deployments file belongs to a different market key");
const wc = walletClient(market);
const preference = encodePaymentPreference(cfg.feeAsset.map((a) => ({ chainId: BigInt(a.chainId), token: a.token })));
const short = (v: string) => (full ? (v.includes("\n") ? `\n${v}\n` : v) : v.length > 72 ? `${v.slice(0, 69).replace(/\n/g, " ")}... (${v.length} chars)` : v || "(unset)");

console.log(`RPC: ${hideRpcUrls(rpcUrls().join(", "))}${isLocal() ? " (local)" : ""}`);
console.log(`Market key ${market.address}`);
for (const a of agents) {
  const name = `${a.label}.${cfg.parent}.eth`;
  console.log(`\n${name}`);
  const node = ens.names[name]?.node;
  const resolver = ens.contracts[`AgentResolver:${a.label}`]?.address;
  if (!node || !resolver) {
    console.log("  skip: not in the deployments file");
    continue;
  }
  const where = await readRecords(pc, name, {});
  if (getAddress(where.resolver) !== getAddress(resolver)) {
    console.log(`  skip: the name resolves through ${where.resolver}, not its own AgentResolver, so it was removed`);
    continue;
  }
  const facts = await readListingFacts(pc, { market: mc.market, settlement: mc.settlement, quote: mc.quote, name, node });
  if (!facts) {
    console.log("  skip: not listed, or no charter adopted yet");
    continue;
  }
  if (facts.delisted) {
    console.log("  skip: delisted");
    continue;
  }
  const strategy = LAUNCH_STRATEGIES[a.label];
  if (!strategy) throw new Error(`no strategy for ${a.label} in packages/agents`);
  const registered = ens.agents?.[name];
  const want = agentRecords(
    facts,
    {
      label: a.label,
      alias: a.alias ?? a.label,
      description: `Trading agent listed on VouchMarket. ${strategy.summary}`,
      strategy: { summary: strategy.summary, rules: strategy.rules },
      history: a.history,
    },
    {
      web: `${DASHBOARD_URL}/agents/${a.label}`,
      mcp: args.includes("--no-mcp") ? undefined : `${PUBLIC_API_URL}/mcp/${a.label}`,
      avatar: `${PUBLIC_API_URL}/v1/agents/${a.label}/avatar.svg`,
      erc8004: registered ? { agentId: registered.agentId, registry: erc8004IdentityRegistryAddress } : undefined,
    },
    preference,
  );
  const read = async (): Promise<RecordSet> => {
    const r = await readRecords(pc, name, { texts: Object.keys(want.texts), datas: Object.keys(want.datas) });
    return { texts: r.texts, datas: r.datas as Record<string, Hex> };
  };
  const changes = recordChanges(want, await read());
  const keys = [...Object.keys(changes.texts), ...Object.keys(changes.datas)];
  if (!keys.length) {
    console.log("  every record is up to date");
    continue;
  }
  for (const [k, v] of Object.entries(changes.texts)) console.log(`  text ${k} = ${short(v)}`);
  for (const [k, v] of Object.entries(changes.datas)) console.log(`  data ${k} = ${v}`);
  if (!send) continue;
  const dns = dnsEncode(name);
  const hash = await wc.writeContract({
    account: market,
    chain: wc.chain,
    address: resolver,
    abi: permissionedResolverAbi,
    functionName: "multicall",
    args: [
      [
        ...Object.entries(changes.texts).map(([k, v]) => ({ k, v, f: "setText" as const })),
        ...Object.entries(changes.datas).map(([k, v]) => ({ k, v, f: "setData" as const })),
      ].map(({ k, v, f }) => encodeCall(f, dns, k, v)),
    ],
  });
  const receipt = await pc.waitForTransactionReceipt({ hash, timeout: 300_000 });
  ens.transactions.push({ step: `listing records ${a.label}: ${keys.join(", ")}`, hash, block: receipt.blockNumber.toString(), gasUsed: receipt.gasUsed.toString(), status: receipt.status });
  await writeEnsSection(ens);
  if (receipt.status !== "success") throw new Error(`${name}: records reverted ${hash}`);
  console.log(`  ok  ${keys.length} records  ${isLocal() ? hash : `https://sepolia.etherscan.io/tx/${hash}`}  gas ${receipt.gasUsed}`);
  let wrong: string[] = [];
  for (let attempt = 0; attempt < 4; attempt++) {
    if (attempt) await Bun.sleep(4_000);
    const left = recordChanges(want, await read());
    wrong = [...Object.keys(left.texts), ...Object.keys(left.datas)];
    if (!wrong.length) break;
  }
  if (wrong.length) throw new Error(`${name}: ${wrong.join(", ")} did not read back as written`);
  console.log("  read back through the Universal Resolver: every record matches");
}

function encodeCall(f: "setText" | "setData", dns: Hex, key: string, value: string): Hex {
  return encodeFunctionData({ abi: permissionedResolverAbi, functionName: f, args: [dns, key, value as never] });
}
