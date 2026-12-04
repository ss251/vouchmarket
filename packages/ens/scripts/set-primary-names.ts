// Sets primary names: each key's address reverse-resolves to its name under vouchmarket.eth. ENSv2
// keeps the reverse namespace on v1 at launch, so the write path is the v1 ReverseRegistrar's
// setName from the key itself (docs.ens.domains/ensv2/reverse-resolution); the Universal Resolver
// then reads the name back and checks it resolves forward to the same address. A name whose addr
// record is not the key is refused, since it could never verify. Safe to re-run.
//
//   bun packages/ens/scripts/set-primary-names.ts principal sentinel                # plan
//   bun packages/ens/scripts/set-primary-names.ts --yes agent-ai-bull agent-fedwatch # send

import { getAddress, parseAbi, type Address } from "viem";
import { hideRpcUrls, isLocal, loadAccount, publicClient, rpcUrls, walletClient } from "../src/env.ts";
import { COIN_TYPE_ETH } from "../src/profiles.ts";
import { primaryName, readRecords } from "../src/read.ts";

/** Sepolia's v1 ReverseRegistrar: the owner of addr.reverse in the v1 registry 0x00000000000C2E074eC69A0dFb2997BA6C7d2e1e. */
export const REVERSE_REGISTRAR: Address = "0xA0a1AbcDAe1a2a4A2EF8e9113Ff0e02DD81DC0C6";
const reverseRegistrarAbi = parseAbi(["function setName(string name) returns (bytes32)"]);

/** agent-<label> and the market's own roles, each to its name. */
export const nameOfRole = (role: string) => `${role.startsWith("agent-") ? role.slice("agent-".length) : role}.vouchmarket.eth`;

const args = process.argv.slice(2);
const send = args.includes("--yes");
const roles = args.filter((a) => !a.startsWith("--"));
if (!roles.length) throw new Error("name the key roles, such as principal sentinel agent-ai-bull");
if (isLocal()) throw new Error("primary names are set on Sepolia only");
const pc = publicClient();
console.log(`RPC: ${hideRpcUrls(rpcUrls().join(", "))}`);
for (const role of roles) {
  const key = await loadAccount(role);
  const name = nameOfRole(role);
  const have = await primaryName(pc, key.address);
  console.log(`\n${role} ${key.address} -> ${name}`);
  if (have === name) {
    console.log("  already its primary name");
    continue;
  }
  const r = await readRecords(pc, name, { coinTypes: [COIN_TYPE_ETH] });
  const forward = r.addresses["60"];
  if (!forward || forward.length !== 42 || getAddress(forward) !== key.address) throw new Error(`${name} resolves to ${forward || "nothing"}, not ${key.address}; it could not verify as a primary name`);
  console.log(`  now ${have ?? "none"}; would set ${name}`);
  if (!send) continue;
  const wc = walletClient(key);
  const hash = await wc.writeContract({ account: key, chain: wc.chain, address: REVERSE_REGISTRAR, abi: reverseRegistrarAbi, functionName: "setName", args: [name] });
  const receipt = await pc.waitForTransactionReceipt({ hash, timeout: 300_000 });
  if (receipt.status !== "success") throw new Error(`setName reverted: ${hash}`);
  console.log(`  ok  setName  https://sepolia.etherscan.io/tx/${hash}  gas ${receipt.gasUsed}`);
  let back: string | null = null;
  for (let attempt = 0; attempt < 4 && back !== name; attempt++) {
    if (attempt) await Bun.sleep(4_000);
    back = await primaryName(pc, key.address);
  }
  if (back !== name) throw new Error(`${key.address} reads back as ${back ?? "no primary name"}`);
  console.log(`  read back through the Universal Resolver: ${key.address} is ${back}`);
}
