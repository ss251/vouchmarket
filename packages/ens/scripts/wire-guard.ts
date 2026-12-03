// Puts each seller's payout address under C1's AddrTimelockGuard: the guard becomes the only account
// that can write `addr(60)` on the seller's resolver, so a change must be requested, can be vetoed by
// the sentinel, and applies only after the guard's delay. The market key gives up its own root
// SET_ADDRESS role, that role's admin bit, and the resolver's UPGRADE role with its admin bit, so it
// can neither write the address directly, re-grant itself, nor swap the resolver's code. Safe to re-run.
//
//   GUARD_ADDRESS=0x... bun packages/ens/scripts/wire-guard.ts [--yes]
//   (else deployments `contracts.AddrTimelockGuard`)

import { encodeAbiParameters, encodeFunctionData, getAddress, keccak256, type Abi, type Address } from "viem";
import { permissionedResolverAbi } from "@agentic-markets/abis";
import { contractAddress, readDeployments, writeEnsSection } from "../src/deployments.ts";
import { isLocal, loadAccount, publicClient, walletClient } from "../src/env.ts";
import { COIN_TYPE_ETH } from "../src/profiles.ts";
import { adminOf, resolverRoles } from "../src/roles.ts";

const send = process.argv.includes("--yes");
if (isLocal() && !process.env.DEPLOYMENTS_FILE) throw new Error("Against a local node, set DEPLOYMENTS_FILE.");
const guardRaw = (process.env.GUARD_ADDRESS as Address | undefined) ?? (await contractAddress("AddrTimelockGuard"));
if (!guardRaw) throw new Error("AddrTimelockGuard is not deployed yet (set GUARD_ADDRESS or record contracts.AddrTimelockGuard).");
const guard = getAddress(guardRaw);

const pc = publicClient();
const owner = await loadAccount("deployer");
const wc = walletClient(owner);
const ens = (await readDeployments()).ens as Record<string, any>;
const sellers = Object.entries(ens.contracts as Record<string, { address: Address }>).filter(([k]) => k.startsWith("SellerResolver:"));

/** Role resource for an address record of `coinType` (PermissionedResolverLib.resource). */
const addrResource = (coinType: bigint) => BigInt(keccak256(encodeAbiParameters([{ type: "uint256" }], [coinType])));
const resource60 = addrResource(COIN_TYPE_ETH);
const OWNER_GIVES_UP = resolverRoles.SET_ADDRESS | adminOf(resolverRoles.SET_ADDRESS) | resolverRoles.UPGRADE | adminOf(resolverRoles.UPGRADE);

const read = <T>(address: Address, functionName: string, args: unknown[]) =>
  pc.readContract({ address, abi: permissionedResolverAbi as Abi, functionName, args }) as Promise<T>;

async function send1(label: string, address: Address, functionName: string, args: unknown[]) {
  const hash = await wc.writeContract({ account: owner, chain: undefined, address, abi: permissionedResolverAbi as Abi, functionName, args });
  const r = await pc.waitForTransactionReceipt({ hash });
  if (r.status !== "success") throw new Error(`${label} reverted: ${hash}`);
  console.log(`  ok  ${label}  ${hash}  gas ${r.gasUsed}`);
  ens.guard ??= { address: guard, transactions: [] };
  ens.guard.transactions.push({ step: label, hash, gasUsed: r.gasUsed.toString() });
  await writeEnsSection(ens);
}

console.log(`Guard ${guard}; market key ${owner.address}`);
for (const [key, { address }] of sellers) {
  const resolver = getAddress(address);
  console.log(`\n${key} ${resolver}`);
  const guardHas = await read<boolean>(resolver, "hasRoles", [resource60, resolverRoles.SET_ADDRESS, guard]);
  const ownerHasRoot = await read<boolean>(resolver, "hasRootRoles", [resolverRoles.SET_ADDRESS, owner.address]);
  const ownerHasUpgrade = await read<boolean>(resolver, "hasRootRoles", [resolverRoles.UPGRADE, owner.address]);
  console.log(`  guard may set addr(60): ${guardHas}; market key root SET_ADDRESS: ${ownerHasRoot}; UPGRADE: ${ownerHasUpgrade}`);
  if (!send) continue;

  if (!guardHas) {
    const setter = encodeFunctionData({ abi: permissionedResolverAbi, functionName: "setAddress", args: ["0x00", COIN_TYPE_ETH, "0x"] });
    await send1(`grant guard addr(60) on ${key}`, resolver, "grantSetterRoles", [setter, guard]);
  }
  if (!(await read<boolean>(resolver, "hasRoles", [resource60, resolverRoles.SET_ADDRESS, guard])))
    throw new Error("guard still lacks addr(60); not revoking the market key");
  if (ownerHasRoot || ownerHasUpgrade) await send1(`market key gives up SET_ADDRESS and UPGRADE on ${key}`, resolver, "revokeRootRoles", [OWNER_GIVES_UP, owner.address]);

  const after = await Promise.all([
    read<boolean>(resolver, "hasRoles", [resource60, resolverRoles.SET_ADDRESS, owner.address]),
    read<boolean>(resolver, "hasRootRoles", [adminOf(resolverRoles.SET_ADDRESS), owner.address]),
    read<boolean>(resolver, "hasRootRoles", [resolverRoles.UPGRADE, owner.address]),
  ]);
  if (after.some(Boolean)) throw new Error(`market key still holds an address or upgrade role on ${key}: ${after}`);
  console.log("  checked: only the guard can write addr(60); the market key cannot write, re-grant or upgrade");
}
