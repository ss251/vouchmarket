// Builds the PayRun name tree on ENSv2 (Sepolia, or an anvil fork of it) and writes every address
// and transaction to the `ens` key of deployments/sepolia.json. Safe to re-run: each step first
// checks chain state and skips what is already in place.
//
//   bun packages/ens/scripts/wire-payrun.ts [config.json]            # print the plan only
//   bun packages/ens/scripts/wire-payrun.ts [config.json] --yes      # send transactions
//
// See spec/2026-12-03-ens-wiring-interfaces.md, sections 4 and 5, for the design.

import { join } from "node:path";
import {
  encodeFunctionData,
  getAddress,
  keccak256,
  toHex,
  zeroAddress,
  zeroHash,
  type Abi,
  type Address,
  type Hex,
} from "viem";
import {
  ensTestUsdcAbi,
  ensTestUsdcAddress,
  ethRegistrarAbi,
  ethRegistrarAddress,
  ethRegistryAbi,
  ethRegistryAddress,
  permissionedResolverAbi,
  permissionedResolverAddress,
  userRegistryAbi,
  userRegistryAddress,
  verifiableFactoryAbi,
  verifiableFactoryAddress,
} from "@agentic-markets/abis";
import { deploymentsPath, readDeployments, writeEnsSection } from "../src/deployments.ts";
import { hideRpcUrls, isLocal, loadAccount, publicClient, rpcUrls, walletClient } from "../src/env.ts";
import { encodePaymentPreference } from "../src/erc7930.ts";
import { dnsEncode, nodeOf } from "../src/names.ts";
import { COIN_TYPE_ETH } from "../src/profiles.ts";
import { readRecords } from "../src/read.ts";
import { REGISTRY_OWNER_BITMAP, RESOLVER_OWNER_BITMAP, registryRoles, resolverRoles } from "../src/roles.ts";

type PayeeConfig = {
  label: string;
  owner: Address;
  paymentPreference: { chainId: number; token: Address | null }[];
};
type Config = {
  org: string;
  description: string;
  registrationSeconds: number;
  roles: { drafter: Address; approver: Address; sentinel: Address };
  drafter: { agentContext: string; mcpEndpoint: string };
  payees: PayeeConfig[];
};

type TxRecord = { step: string; hash: Hex; block: string; gasUsed: string; status: string };
type EnsState = {
  network: string;
  ensv2Commit: string;
  owner: Address;
  org?: { name: string; label: string; node: Hex; dnsName: Hex; tokenId: string; expiry: string };
  contracts: Record<string, { address: Address; implementation: Address; salt: string }>;
  names: Record<string, { node: Hex; owner: Address; registry: Address; resolver: Address; tokenId: string }>;
  transactions: TxRecord[];
};

const args = process.argv.slice(2);
const send = args.includes("--yes");
const configPath = args.find((a) => !a.startsWith("--")) ?? join(import.meta.dir, "..", "config", "payrun.sepolia.json");
const cfg = (await Bun.file(configPath).json()) as Config;
const local = isLocal();

if (local && !process.env.DEPLOYMENTS_FILE) {
  throw new Error("Against a local node, set DEPLOYMENTS_FILE so rehearsal output stays out of the repository.");
}

const org = `${cfg.org}.eth`;
const payeesParent = `payees.${org}`;
const pc = publicClient();
const owner = await loadAccount("deployer");
const wc = walletClient(owner);

console.log(`RPC: ${hideRpcUrls(rpcUrls().join(", "))}${local ? " (local)" : ""}`);
console.log(`Organisation key: ${owner.address}`);
console.log(`Balance: ${(await pc.getBalance({ address: owner.address })).toString()} wei`);
console.log(`Deployments file: ${deploymentsPath()}`);
console.log(`Tree: ${org}; drafter/approver/sentinel/payees.${org}; payees ${cfg.payees.map((p) => `${p.label}.${payeesParent}`).join(", ")}`);
if (!send) {
  console.log("\nPlan only. Re-run with --yes to send transactions.");
  process.exit(0);
}

const prior = (await readDeployments()).ens as EnsState | undefined;
const state: EnsState = prior ?? {
  network: local ? "sepolia-fork" : "sepolia",
  ensv2Commit: "07e55a056f5b6a9c90119f501bdd05714e67dddd",
  owner: owner.address,
  contracts: {},
  names: {},
  transactions: [],
};
if (getAddress(state.owner) !== owner.address) throw new Error("deployments file belongs to a different organisation key");
const save = () => writeEnsSection(state);

async function tx(step: string, req: { address: Address; abi: Abi; functionName: string; args: readonly unknown[] }) {
  const hash = await wc.writeContract({ ...req, account: owner, chain: wc.chain } as Parameters<typeof wc.writeContract>[0]);
  const r = await pc.waitForTransactionReceipt({ hash, timeout: 300_000 });
  state.transactions.push({
    step,
    hash,
    block: r.blockNumber.toString(),
    gasUsed: r.gasUsed.toString(),
    status: r.status,
  });
  await save();
  console.log(`  ${r.status === "success" ? "ok " : "REVERTED"} ${step}  ${hash}  gas ${r.gasUsed}`);
  if (r.status !== "success") throw new Error(`${step} reverted: ${hash}`);
  return r;
}

const read = <T>(address: Address, abi: Abi, functionName: string, a: readonly unknown[] = []) =>
  pc.readContract({ address, abi, functionName, args: a }) as Promise<T>;

async function ensureProxy(key: string, implementation: Address, initData: Hex): Promise<Address> {
  const salt = BigInt(keccak256(toHex(`payrun/${cfg.org}/${key}`)));
  const predicted = await read<Address>(verifiableFactoryAddress, verifiableFactoryAbi as Abi, "predictProxyAddress", [
    owner.address,
    salt,
  ]);
  const code = await pc.getCode({ address: predicted });
  if (!code || code === "0x") {
    await tx(`deploy ${key}`, {
      address: verifiableFactoryAddress,
      abi: verifiableFactoryAbi as Abi,
      functionName: "deployProxy",
      args: [implementation, salt, initData],
    });
  } else {
    console.log(`  skip deploy ${key}: already at ${predicted}`);
  }
  state.contracts[key] = { address: predicted, implementation, salt: salt.toString() };
  await save();
  return predicted;
}

const resolverInit = (calls: Hex[]) =>
  encodeFunctionData({
    abi: permissionedResolverAbi,
    functionName: "initialize",
    args: [[{ account: owner.address, roleBitmap: RESOLVER_OWNER_BITMAP }], calls],
  });
const registryInit = () =>
  encodeFunctionData({
    abi: userRegistryAbi,
    functionName: "initialize",
    args: [[{ account: owner.address, roleBitmap: REGISTRY_OWNER_BITMAP }]],
  });
const setAddressCall = (name: string, a: Address) =>
  encodeFunctionData({
    abi: permissionedResolverAbi,
    functionName: "setAddress",
    args: [dnsEncode(name), COIN_TYPE_ETH, a],
  });
const setTextCall = (name: string, key: string, value: string) =>
  encodeFunctionData({ abi: permissionedResolverAbi, functionName: "setText", args: [dnsEncode(name), key, value] });
const setDataCall = (name: string, key: string, value: Hex) =>
  encodeFunctionData({ abi: permissionedResolverAbi, functionName: "setData", args: [dnsEncode(name), key, value] });
const resourceOf = (key: string) => BigInt(keccak256(toHex(key)));

// 1. Contracts that the registration commitment names must exist before the commit.
console.log("\n1. Resolver and registry proxies");
const orgResolver = await ensureProxy(
  "OrgResolver",
  permissionedResolverAddress,
  resolverInit([
    setTextCall(org, "description", cfg.description),
    setAddressCall(`approver.${org}`, cfg.roles.approver),
    setAddressCall(`sentinel.${org}`, cfg.roles.sentinel),
    setTextCall(payeesParent, "description", `Payees of ${org}. Each payee's record sets its payout address and ENSIP-31 payment preference.`),
  ]),
);
const orgRegistry = await ensureProxy("OrgRegistry", userRegistryAddress, registryInit());
const payeeRegistry = await ensureProxy("PayeeRegistry", userRegistryAddress, registryInit());
const drafterName = `drafter.${org}`;
const drafterResolver = await ensureProxy(
  "DrafterResolver",
  permissionedResolverAddress,
  resolverInit([
    setAddressCall(drafterName, cfg.roles.drafter),
    setTextCall(drafterName, "agent-context", cfg.drafter.agentContext),
    ...(cfg.drafter.mcpEndpoint ? [setTextCall(drafterName, "agent-endpoint[mcp]", cfg.drafter.mcpEndpoint)] : []),
  ]),
);
const payeeResolvers: Record<string, Address> = {};
for (const p of cfg.payees) {
  const name = `${p.label}.${payeesParent}`;
  const pref = encodePaymentPreference(
    p.paymentPreference.map((e) => ({ chainId: BigInt(e.chainId), token: e.token })),
  );
  payeeResolvers[p.label] = await ensureProxy(
    `PayeeResolver:${p.label}`,
    permissionedResolverAddress,
    resolverInit([setAddressCall(name, p.owner), setDataCall(name, "payment-preference", pref)]),
  );
}

// 2. Register <org>.eth with OrgRegistry as subregistry and OrgResolver as resolver.
console.log(`\n2. Register ${org}`);
const duration = BigInt(cfg.registrationSeconds);
const available = await read<boolean>(ethRegistrarAddress, ethRegistrarAbi as Abi, "isAvailable", [cfg.org]);
if (available) {
  const [base, premium] = await read<[bigint, bigint]>(ethRegistrarAddress, ethRegistrarAbi as Abi, "getRegisterPrice", [
    cfg.org,
    duration,
    ensTestUsdcAddress,
  ]);
  const price = base + premium;
  const usdc = { address: ensTestUsdcAddress, abi: ensTestUsdcAbi as Abi };
  const balance = await read<bigint>(usdc.address, usdc.abi, "balanceOf", [owner.address]);
  if (balance < price) await tx("mint test USDC for registration", { ...usdc, functionName: "mint", args: [owner.address, price - balance] });
  const allowance = await read<bigint>(usdc.address, usdc.abi, "allowance", [owner.address, ethRegistrarAddress]);
  if (allowance < price) await tx("approve registrar", { ...usdc, functionName: "approve", args: [ethRegistrarAddress, price] });

  const secret = keccak256(crypto.getRandomValues(new Uint8Array(32)));
  const commitment = await read<Hex>(ethRegistrarAddress, ethRegistrarAbi as Abi, "makeCommitment", [
    cfg.org,
    owner.address,
    secret,
    orgRegistry,
    orgResolver,
    duration,
    zeroHash,
  ]);
  const committed = await tx(`commit ${org}`, {
    address: ethRegistrarAddress,
    abi: ethRegistrarAbi as Abi,
    functionName: "commit",
    args: [commitment],
  });
  const minAge = await read<bigint>(ethRegistrarAddress, ethRegistrarAbi as Abi, "MIN_COMMITMENT_AGE");
  const committedAt = (await pc.getBlock({ blockNumber: committed.blockNumber })).timestamp;
  if (local) {
    await pc.request({ method: "evm_increaseTime" as never, params: [Number(minAge) + 1] as never });
    await pc.request({ method: "evm_mine" as never, params: [] as never });
  }
  for (;;) {
    const now = (await pc.getBlock()).timestamp;
    if (now > committedAt + minAge) break;
    console.log(`  waiting for the ${minAge}s commitment age (${committedAt + minAge - now + 1n}s left)`);
    await Bun.sleep(10_000);
  }
  await tx(`register ${org}`, {
    address: ethRegistrarAddress,
    abi: ethRegistrarAbi as Abi,
    functionName: "register",
    args: [cfg.org, owner.address, secret, orgRegistry, orgResolver, duration, ensTestUsdcAddress, zeroHash],
  });
} else {
  const current = await read<Address>(ethRegistryAddress, ethRegistryAbi as Abi, "findOwner", [cfg.org]);
  if (getAddress(current) !== owner.address) throw new Error(`${org} is registered to ${current}, not to us`);
  console.log(`  skip: ${org} already ours`);
}
const orgTokenId = await read<bigint>(ethRegistryAddress, ethRegistryAbi as Abi, "findTokenId", [cfg.org]);
const orgExpiry = await read<bigint>(ethRegistryAddress, ethRegistryAbi as Abi, "findExpiry", [cfg.org]);
state.org = {
  name: org,
  label: cfg.org,
  node: nodeOf(org),
  dnsName: dnsEncode(org),
  tokenId: orgTokenId.toString(),
  expiry: orgExpiry.toString(),
};
await save();

// 3. Subnames. Owners get no registry roles, so no subname can repoint its own resolver.
async function ensureSubname(
  registry: Address,
  parent: string,
  label: string,
  nameOwner: Address,
  subregistry: Address,
  resolver: Address,
) {
  const name = `${label}.${parent}`;
  const current = await read<Address>(registry, userRegistryAbi as Abi, "findOwner", [label]);
  if (current === zeroAddress) {
    await tx(`register ${name}`, {
      address: registry,
      abi: userRegistryAbi as Abi,
      functionName: "register",
      args: [label, nameOwner, subregistry, resolver, 0n, orgExpiry],
    });
  } else {
    console.log(`  skip register ${name}: owned by ${current}`);
  }
  const tokenId = await read<bigint>(registry, userRegistryAbi as Abi, "findTokenId", [label]);
  state.names[name] = { node: nodeOf(name), owner: nameOwner, registry, resolver, tokenId: tokenId.toString() };
  await save();
  return tokenId;
}

console.log("\n3. Organisation subnames");
await ensureSubname(orgRegistry, org, "drafter", cfg.roles.drafter, zeroAddress, drafterResolver);
await ensureSubname(orgRegistry, org, "approver", cfg.roles.approver, zeroAddress, orgResolver);
await ensureSubname(orgRegistry, org, "sentinel", cfg.roles.sentinel, zeroAddress, orgResolver);
await ensureSubname(orgRegistry, org, "payees", owner.address, payeeRegistry, orgResolver);

console.log("\n4. Payee subnames");
const payeeTokens: Record<string, bigint> = {};
for (const p of cfg.payees) {
  payeeTokens[p.label] = await ensureSubname(payeeRegistry, payeesParent, p.label, p.owner, zeroAddress, payeeResolvers[p.label]!);
}

// 5. Registry parents, so each subregistry knows its place in the tree.
console.log("\n5. Registry parents");
for (const [registry, parent, label] of [
  [orgRegistry, ethRegistryAddress, cfg.org],
  [payeeRegistry, orgRegistry, "payees"],
] as const) {
  const [currentParent, currentLabel] = await read<[Address, string]>(registry, userRegistryAbi as Abi, "getParent");
  if (getAddress(currentParent) === getAddress(parent) && currentLabel === label) {
    console.log(`  skip setParent ${label}`);
    continue;
  }
  await tx(`setParent ${label}`, { address: registry, abi: userRegistryAbi as Abi, functionName: "setParent", args: [parent, label] });
}

// 6. Delegated record roles.
console.log("\n6. Delegated roles");
async function ensureSetterRole(resolver: Address, setter: "setText" | "setData", key: string, account: Address, why: string) {
  const role = setter === "setText" ? resolverRoles.SET_TEXT : resolverRoles.SET_DATA;
  const has = await read<boolean>(resolver, permissionedResolverAbi as Abi, "hasRoles", [resourceOf(key), role, account]);
  if (has) {
    console.log(`  skip ${why}`);
    return;
  }
  const setterCall =
    setter === "setText"
      ? encodeFunctionData({ abi: permissionedResolverAbi, functionName: "setText", args: ["0x00", key, ""] })
      : encodeFunctionData({ abi: permissionedResolverAbi, functionName: "setData", args: ["0x00", key, "0x"] });
  await tx(why, {
    address: resolver,
    abi: permissionedResolverAbi as Abi,
    functionName: "grantSetterRoles",
    args: [setterCall, account],
  });
}
for (const key of ["agent-context", "agent-endpoint[mcp]"]) {
  await ensureSetterRole(drafterResolver, "setText", key, cfg.roles.drafter, `drafter may set text ${key}`);
}
for (const p of cfg.payees) {
  await ensureSetterRole(payeeResolvers[p.label]!, "setData", "payment-preference", p.owner, `${p.label} may set payment-preference`);
}
for (const p of cfg.payees) {
  const tokenId = payeeTokens[p.label]!;
  const has = await read<boolean>(payeeRegistry, userRegistryAbi as Abi, "hasRoles", [
    tokenId,
    registryRoles.UNREGISTER,
    cfg.roles.sentinel,
  ]);
  if (has) {
    console.log(`  skip sentinel unregister ${p.label}`);
    continue;
  }
  await tx(`sentinel may unregister ${p.label}`, {
    address: payeeRegistry,
    abi: userRegistryAbi as Abi,
    functionName: "grantRoles",
    args: [tokenId, registryRoles.UNREGISTER, cfg.roles.sentinel],
  });
}

// 7. Read everything back the way the settlement contract will.
console.log("\n7. Read back through the Universal Resolver");
for (const name of [org, drafterName, `approver.${org}`, `sentinel.${org}`, ...cfg.payees.map((p) => `${p.label}.${payeesParent}`)]) {
  const r = await readRecords(pc, name, { coinTypes: [COIN_TYPE_ETH], datas: ["payment-preference"] });
  console.log(`  ${name.padEnd(36)} resolver ${r.resolver}  addr ${r.addresses["60"] || "-"}  pref ${r.datas["payment-preference"] || "-"}`);
}
console.log(`\nDone. ${state.transactions.length} transactions recorded in ${deploymentsPath()}`);
