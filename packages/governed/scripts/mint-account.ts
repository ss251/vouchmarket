// Mints the buyer agent's treasury: a Bloxchain BasicAccount from the official BasicFactory.
// The principal sends the mint (the factory requires owner == msg.sender), the relayer is the
// broadcaster and a separate cold key is recovery. Safe to re-run: the address is deterministic.
//
//   bun packages/governed/scripts/mint-account.ts          # print the plan
//   bun packages/governed/scripts/mint-account.ts --yes    # mint

import { type Address } from "viem";
import { hideRpcUrls, isLocal, loadAccount, publicClient, rpcUrls, walletClient } from "@agentic-markets/ens/env";
import { deploymentsPath, readDeployments, writeSection } from "@agentic-markets/ens/deployments";
import { explorerAddress, explorerTx, factory, guard, official } from "../src/blox.ts";

const TIMELOCK_SECONDS = 86_400n; // BasicAccount accepts 1 day to 90 days.
const INDEX = 0n;

const send = process.argv.includes("--yes");
const local = isLocal();
if (local && !process.env.DEPLOYMENTS_FILE) throw new Error("Against a local node, set DEPLOYMENTS_FILE.");

const pc = publicClient();
const principal = await loadAccount("principal");
const relayer = await loadAccount("relayer");
const recovery = await loadAccount("recovery");
const f = factory(pc, walletClient(principal));

const predicted = await f.predictClone({ deployer: principal.address, initialOwner: principal.address, index: INDEX });
console.log(`RPC: ${hideRpcUrls(rpcUrls().join(", "))}${local ? " (local)" : ""}`);
console.log(`Catalog ${official.catalog}: BasicFactory ${official.factory}, BasicAccount template ${official.implementation}`);
console.log(`Owner (principal) ${principal.address}, broadcaster (relayer) ${relayer.address}, recovery ${recovery.address}`);
console.log(`Account at index ${INDEX}: ${predicted}`);

let mintTx: `0x${string}` | undefined;
if (await f.isClone(predicted)) {
  console.log("  skip mint: already a clone of the official factory");
} else {
  if (!send) {
    console.log(`\nPlan only. Re-run with --yes to mint (gas limit ${official.mintGasLimit}).`);
    process.exit(0);
  }
  const res = await f.cloneBloxDeterministic(
    {
      initialOwner: principal.address,
      broadcaster: relayer.address,
      recovery: recovery.address,
      timeLockPeriodSec: TIMELOCK_SECONDS,
      index: INDEX,
    },
    { from: principal.address, gas: official.mintGasLimit },
  );
  const receipt = await res.wait();
  if (receipt.status !== "success") throw new Error(`mint reverted: ${res.hash}`);
  mintTx = res.hash;
  console.log(`  ok  mint  ${res.hash}  gas ${receipt.gasUsed}`);
}

// Read the account back before anything is funded or configured.
const g = guard(pc, predicted);
const [owner, broadcasters, rec, timelock] = await Promise.all([
  g.owner(),
  g.getBroadcasters(),
  g.getRecovery(),
  g.getTimeLockPeriodSec(),
]);
const same = (a: Address, b: Address) => a.toLowerCase() === b.toLowerCase();
if (!same(owner, principal.address) || !broadcasters.some((b) => same(b, relayer.address)) || !same(rec, recovery.address)) {
  throw new Error(`account ${predicted} does not have the expected owner, broadcaster and recovery`);
}
console.log(`  owner ${owner}  broadcasters ${broadcasters.join(",")}  recovery ${rec}  timelock ${timelock}s`);

const deployments = await readDeployments();
const prior = (deployments.governed as Record<string, unknown> | undefined) ?? {};
await writeSection("governed", {
  ...prior,
  network: local ? "sepolia-fork" : "sepolia",
  catalog: official.catalog,
  factory: official.factory,
  implementation: official.implementation,
  account: predicted,
  owner,
  broadcaster: relayer.address,
  recovery: rec,
  timeLockPeriodSec: timelock.toString(),
  ...(mintTx ? { mintTx } : {}),
});
console.log(`\nRecorded under "governed" in ${deploymentsPath()}`);
console.log(`Explorer: ${explorerAddress(predicted)}${mintTx ? `\nMint: ${explorerTx(mintTx)}` : ""}`);
