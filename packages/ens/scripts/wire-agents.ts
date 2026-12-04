// Adds the market's trading agents to the vouchmarket.eth tree (spec/2026-12-03-ens-market-tree.md,
// extended for plan v3) and records each under the `ens` key of deployments/sepolia.json. Safe to
// re-run; also used against an anvil fork with DEPLOYMENTS_FILE set.
//
//   bun packages/ens/scripts/wire-agents.ts [config.json]          # print the plan only
//   bun packages/ens/scripts/wire-agents.ts [config.json] --yes    # send transactions
//
// Per agent: <label>.vouchmarket.eth in MarketRegistry, owned by the market key; its own
// AgentResolver with addr = the agent's key, ENSIP-26 agent-context, ENSIP-31 payment-preference
// and vouch-status; the agent may set its nav, holdings and last-trade texts; the sentinel may pause
// it and unregister its name.

import { join } from "node:path";
import { getAddress, type Address } from "viem";
import { readDeployments, writeEnsSection, deploymentsPath } from "../src/deployments.ts";
import { hideRpcUrls, isLocal, loadAccount, publicClient, rpcUrls, walletClient } from "../src/env.ts";
import { AGENT_SELF_TEXTS, STATUS_KEY, wireAgentName, type AgentNameConfig, type FeeAsset } from "../src/agents.ts";
import { COIN_TYPE_ETH } from "../src/profiles.ts";
import { readRecords } from "../src/read.ts";
import { createWiring, type TreeState } from "../src/wiring.ts";

type Config = { parent: string; sentinel: Address; feeAsset: FeeAsset[]; agents: AgentNameConfig[] };

const args = process.argv.slice(2);
const send = args.includes("--yes");
const configPath = args.find((a) => !a.startsWith("--")) ?? join(import.meta.dir, "..", "config", "agents.sepolia.json");
const cfg = (await Bun.file(configPath).json()) as Config;
const local = isLocal();
if (local && !process.env.DEPLOYMENTS_FILE) throw new Error("Against a local node, set DEPLOYMENTS_FILE.");

const parent = `${cfg.parent}.eth`;
const pc = publicClient();
const market = await loadAccount("deployer");
const wc = walletClient(market);
const state = (await readDeployments()).ens as TreeState | undefined;
if (state?.parent?.name !== parent) throw new Error(`${deploymentsPath()} has no ${parent} tree; run wire-market.ts first`);
if (getAddress(state.owner) !== market.address) throw new Error("deployments file belongs to a different market key");
const registry = getAddress(state.contracts.MarketRegistry!.address);
const expiry = BigInt(state.parent.expiry);

console.log(`RPC: ${hideRpcUrls(rpcUrls().join(", "))}${local ? " (local)" : ""}`);
console.log(`Market key: ${market.address}, balance ${await pc.getBalance({ address: market.address })} wei`);
const keys: Record<string, Address> = {};
for (const a of cfg.agents) {
  keys[a.label] = (await loadAccount(a.keyRole)).address;
  console.log(`  ${a.label}.${parent}  agent key ${keys[a.label]}`);
}
if (!send) {
  console.log("\nPlan only. Re-run with --yes to send transactions.");
  process.exit(0);
}

const w = createWiring({ pc, wc, owner: market, state, save: () => writeEnsSection(state), saltPrefix: `vouchmarket/${cfg.parent}`, local });
for (const agent of cfg.agents) {
  console.log(`\n${agent.label}.${parent}`);
  await wireAgentName(w, {
    parent,
    registry,
    market: market.address,
    expiry,
    agent,
    agentKey: keys[agent.label]!,
    sentinel: getAddress(cfg.sentinel),
    feeAsset: cfg.feeAsset,
  });
}

console.log("\nRead back through the Universal Resolver");
for (const a of cfg.agents) {
  const name = `${a.label}.${parent}`;
  const r = await readRecords(pc, name, { coinTypes: [COIN_TYPE_ETH], texts: ["agent-context", ...AGENT_SELF_TEXTS], datas: ["payment-preference", STATUS_KEY] });
  const ok = r.addresses["60"] && getAddress(`0x${r.addresses["60"].slice(-40)}`) === keys[a.label];
  console.log(`  ${name.padEnd(30)} resolver ${r.resolver}  addr ${ok ? "ok" : "MISMATCH " + r.addresses["60"]}  pref ${r.datas["payment-preference"] || "-"}  status ${r.datas[STATUS_KEY] || "-"}  context ${r.texts["agent-context"] ? "set" : "-"}`);
}
console.log(`\nDone. ${state.transactions.length} transactions recorded in ${deploymentsPath()}`);
