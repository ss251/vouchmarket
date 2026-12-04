// Builds the agent market's name tree on ENSv2 (Sepolia, or an anvil fork of it) and records every
// address and transaction under the `ens` key of deployments/sepolia.json. Safe to re-run.
//
//   bun packages/ens/scripts/wire-market.ts [config.json]          # print the plan only
//   bun packages/ens/scripts/wire-market.ts [config.json] --yes    # send transactions
//
// Tree (spec/2026-12-03-ens-market-tree.md):
//   <parent>.eth                MarketResolver, subregistry MarketRegistry
//     principal.<parent>.eth    the human; signs the buyer agent's mandate
//     buyer.<parent>.eth        the buyer agent; name owned by the principal, own BuyerResolver
//     pricing.<parent>.eth      may edit each seller's payment-preference and price
//     sentinel.<parent>.eth     may pause a seller (vouch-status) and unregister its name
//     <seller>.<parent>.eth     one SellerResolver per seller

import { join } from "node:path";
import { getAddress, zeroAddress, type Abi, type Address, type Hex } from "viem";
import { ethRegistryAddress, permissionedResolverAddress, userRegistryAbi, userRegistryAddress } from "@agentic-markets/abis";
import { deploymentsPath, readDeployments, writeEnsSection, writeSection } from "../src/deployments.ts";
import { hideRpcUrls, isLocal, loadAccount, publicClient, rpcUrls, walletClient } from "../src/env.ts";
import { encodePaymentPreference } from "../src/erc7930.ts";
import { COIN_TYPE_ETH } from "../src/profiles.ts";
import { readRecords } from "../src/read.ts";
import { registryRoles } from "../src/roles.ts";
import { createWiring, type TreeState } from "../src/wiring.ts";

type SellerConfig = {
  label: string;
  key: Address;
  treasury: Address;
  agentContext: string;
  mcpEndpoint: string;
  price: { amount: string; asset: string; per: string };
  paymentPreference: { chainId: number; token: Address | null }[];
};
type Config = {
  parent: string;
  description: string;
  registrationSeconds: number;
  principal: { label: string; address: Address; description: string };
  buyer: { label: string; address: Address; agentContext: string };
  pricing: { label: string; address: Address };
  sentinel: { label: string; address: Address };
  sellers: SellerConfig[];
};

/** Text key for a seller's list price, as JSON with a CAIP-19 asset id. */
export const PRICE_KEY = "price";
/** Data key the sentinel uses to pause a seller: `0x01` active, `0x00` paused, empty = active. */
export const STATUS_KEY = "vouch-status";

const args = process.argv.slice(2);
const send = args.includes("--yes");
const configPath = args.find((a) => !a.startsWith("--")) ?? join(import.meta.dir, "..", "config", "market.sepolia.json");
const cfg = (await Bun.file(configPath).json()) as Config;
const local = isLocal();
if (local && !process.env.DEPLOYMENTS_FILE) {
  throw new Error("Against a local node, set DEPLOYMENTS_FILE so rehearsal output stays out of the repository.");
}

const parent = `${cfg.parent}.eth`;
const sub = (label: string) => `${label}.${parent}`;
const pc = publicClient();
const owner = await loadAccount("deployer");
const wc = walletClient(owner);

console.log(`RPC: ${hideRpcUrls(rpcUrls().join(", "))}${local ? " (local)" : ""}`);
console.log(`Market key: ${owner.address}, balance ${await pc.getBalance({ address: owner.address })} wei`);
console.log(`Deployments file: ${deploymentsPath()}`);
console.log(
  `Tree: ${parent}: ${[cfg.principal.label, cfg.buyer.label, cfg.pricing.label, cfg.sentinel.label, ...cfg.sellers.map((s) => s.label)].join(", ")}`,
);
if (!send) {
  console.log("\nPlan only. Re-run with --yes to send transactions.");
  process.exit(0);
}

// The `ens` key holds the live tree. An earlier tree under another parent moves to `ensRetired`.
const deployments = await readDeployments();
let prior = deployments.ens as (TreeState & { org?: { name: string } }) | undefined;
const priorName = prior?.parent?.name ?? prior?.org?.name;
if (prior && priorName !== parent) {
  const retired = { ...((deployments.ensRetired as Record<string, unknown>) ?? {}), [priorName ?? "unknown"]: prior };
  await writeSection("ensRetired", retired);
  console.log(`Moved the earlier ${priorName} tree to ensRetired.`);
  prior = undefined;
}
const state: TreeState = prior ?? {
  network: local ? "sepolia-fork" : "sepolia",
  ensv2Commit: "07e55a056f5b6a9c90119f501bdd05714e67dddd",
  owner: owner.address,
  contracts: {},
  names: {},
  transactions: [],
};
if (getAddress(state.owner) !== owner.address) throw new Error("deployments file belongs to a different market key");

const w = createWiring({
  pc,
  wc,
  owner,
  state,
  save: () => writeEnsSection(state),
  saltPrefix: `vouchmarket/${cfg.parent}`,
  local,
});
const { setters } = w;

console.log("\n1. Resolver and registry proxies");
const marketResolver = await w.ensureProxy(
  "MarketResolver",
  permissionedResolverAddress,
  w.resolverInit([
    setters.text(parent, "description", cfg.description),
    setters.address(sub(cfg.principal.label), cfg.principal.address),
    setters.text(sub(cfg.principal.label), "description", cfg.principal.description),
    setters.address(sub(cfg.pricing.label), cfg.pricing.address),
    setters.address(sub(cfg.sentinel.label), cfg.sentinel.address),
  ]),
);
const marketRegistry = await w.ensureProxy("MarketRegistry", userRegistryAddress, w.registryInit());
const buyerResolver = await w.ensureProxy(
  "BuyerResolver",
  permissionedResolverAddress,
  w.resolverInit([
    setters.address(sub(cfg.buyer.label), cfg.buyer.address),
    setters.text(sub(cfg.buyer.label), "agent-context", cfg.buyer.agentContext),
  ]),
);
const sellerResolvers: Record<string, Address> = {};
for (const s of cfg.sellers) {
  const name = sub(s.label);
  const pref: Hex = encodePaymentPreference(s.paymentPreference.map((e) => ({ chainId: BigInt(e.chainId), token: e.token })));
  sellerResolvers[s.label] = await w.ensureProxy(
    `SellerResolver:${s.label}`,
    permissionedResolverAddress,
    w.resolverInit([
      setters.address(name, s.treasury),
      setters.data(name, "payment-preference", pref),
      setters.data(name, STATUS_KEY, "0x01"),
      setters.text(name, "agent-context", s.agentContext),
      setters.text(name, PRICE_KEY, JSON.stringify(s.price)),
      ...(s.mcpEndpoint ? [setters.text(name, "agent-endpoint[mcp]", s.mcpEndpoint)] : []),
    ]),
  );
}

console.log(`\n2. Register ${parent}`);
const { expiry } = await w.ensureEthName(cfg.parent, marketRegistry, marketResolver, BigInt(cfg.registrationSeconds));

console.log("\n3. Subnames");
await w.ensureSubname(marketRegistry, parent, cfg.principal.label, cfg.principal.address, zeroAddress, marketResolver, expiry);
// The principal owns its agent's name; the agent's key is only the address it resolves to.
await w.ensureSubname(marketRegistry, parent, cfg.buyer.label, cfg.principal.address, zeroAddress, buyerResolver, expiry);
await w.ensureSubname(marketRegistry, parent, cfg.pricing.label, cfg.pricing.address, zeroAddress, marketResolver, expiry);
await w.ensureSubname(marketRegistry, parent, cfg.sentinel.label, cfg.sentinel.address, zeroAddress, marketResolver, expiry);
const sellerTokens: Record<string, bigint> = {};
for (const s of cfg.sellers) {
  sellerTokens[s.label] = await w.ensureSubname(marketRegistry, parent, s.label, s.key, zeroAddress, sellerResolvers[s.label]!, expiry);
}

console.log("\n4. Registry parent");
await w.ensureParent(marketRegistry, ethRegistryAddress, cfg.parent);

console.log("\n5. Delegated roles");
for (const key of ["agent-context", "agent-endpoint[mcp]"]) {
  await w.ensureSetterRole(buyerResolver, "setText", key, cfg.buyer.address, `buyer may set text ${key}`);
}
for (const s of cfg.sellers) {
  const r = sellerResolvers[s.label]!;
  for (const key of ["agent-context", "agent-endpoint[mcp]"]) {
    await w.ensureSetterRole(r, "setText", key, s.key, `${s.label} may set text ${key}`);
  }
  await w.ensureSetterRole(r, "setData", "payment-preference", cfg.pricing.address, `pricing may set ${s.label} payment-preference`);
  await w.ensureSetterRole(r, "setText", PRICE_KEY, cfg.pricing.address, `pricing may set ${s.label} ${PRICE_KEY}`);
  await w.ensureSetterRole(r, "setData", STATUS_KEY, cfg.sentinel.address, `sentinel may set ${s.label} ${STATUS_KEY}`);
  const tokenId = sellerTokens[s.label]!;
  const has = await w.read<boolean>(marketRegistry, userRegistryAbi as Abi, "hasRoles", [
    tokenId,
    registryRoles.UNREGISTER,
    cfg.sentinel.address,
  ]);
  if (has) console.log(`  skip sentinel may unregister ${s.label}`);
  else
    await w.tx(`sentinel may unregister ${s.label}`, {
      address: marketRegistry,
      abi: userRegistryAbi as Abi,
      functionName: "grantRoles",
      args: [tokenId, registryRoles.UNREGISTER, cfg.sentinel.address],
    });
}

console.log("\n6. Read back through the Universal Resolver");
const names = [parent, ...[cfg.principal, cfg.buyer, cfg.pricing, cfg.sentinel, ...cfg.sellers].map((x) => sub(x.label))];
for (const name of names) {
  const r = await readRecords(pc, name, {
    coinTypes: [COIN_TYPE_ETH],
    texts: [PRICE_KEY],
    datas: ["payment-preference", STATUS_KEY],
  });
  console.log(
    `  ${name.padEnd(28)} resolver ${r.resolver}  addr ${r.addresses["60"] || "-"}  pref ${r.datas["payment-preference"] || "-"}  status ${r.datas[STATUS_KEY] || "-"}  price ${r.texts[PRICE_KEY] || "-"}`,
  );
}
console.log(`\nDone. ${state.transactions.length} transactions recorded in ${deploymentsPath()}`);
