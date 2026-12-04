// Mints one governed treasury per listed agent: a Bloxchain BasicAccount from the official
// BasicFactory, owned by the agent's sponsor (the principal key), with the relayer as broadcaster and
// a cold recovery key. Each agent gets its own clone index, so the addresses are deterministic and the
// script is safe to re-run. The charter policy is applied separately, once the charter settlement is
// deployed. Records each treasury under governed.treasuries.<label> in deployments/sepolia.json.
//
//   bun packages/governed/scripts/mint-treasuries.ts          # print the plan
//   bun packages/governed/scripts/mint-treasuries.ts --yes    # mint what is missing

import { join } from "node:path";
import { type Address, type Hex } from "viem";
import { hideRpcUrls, isLocal, loadAccount, publicClient, rpcUrls, walletClient } from "@agentic-markets/ens/env";
import { deploymentsPath, readDeployments, writeSection } from "@agentic-markets/ens/deployments";
import { explorerAddress, explorerTx, factory, guard, official } from "../src/blox.ts";

const TIMELOCK_SECONDS = 86_400n;
/** Clone index 0 is the original buyer account; agent treasuries start at 1, in config order. */
const FIRST_INDEX = 1n;

type AgentsConfig = { agents: { label: string }[] };
export type TreasuryRecord = {
  label: string;
  index: string;
  account: Address;
  owner: Address;
  broadcaster: Address;
  recovery: Address;
  timeLockPeriodSec: string;
  mintTx?: Hex;
};

const send = process.argv.includes("--yes");
const local = isLocal();
if (local && !process.env.DEPLOYMENTS_FILE) throw new Error("Against a local node, set DEPLOYMENTS_FILE.");
const cfg = (await Bun.file(join(import.meta.dir, "..", "..", "ens", "config", "agents.sepolia.json")).json()) as AgentsConfig;

const pc = publicClient();
const sponsor = await loadAccount("principal");
const relayer = await loadAccount("relayer");
const recovery = await loadAccount("recovery");
const f = factory(pc, walletClient(sponsor));
const same = (a: Address, b: Address) => a.toLowerCase() === b.toLowerCase();

console.log(`RPC: ${hideRpcUrls(rpcUrls().join(", "))}${local ? " (local)" : ""}`);
console.log(`Catalog ${official.catalog}: BasicFactory ${official.factory}`);
console.log(`Sponsor (owner) ${sponsor.address}, broadcaster ${relayer.address}, recovery ${recovery.address}`);

const treasuries: Record<string, TreasuryRecord> = {};
for (const [i, agent] of cfg.agents.entries()) {
  const index = FIRST_INDEX + BigInt(i);
  const predicted = await f.predictClone({ deployer: sponsor.address, initialOwner: sponsor.address, index });
  console.log(`\n${agent.label}: index ${index}, treasury ${predicted}`);
  let mintTx: Hex | undefined;
  if (await f.isClone(predicted)) console.log("  skip mint: already a clone of the official factory");
  else if (!send) {
    console.log(`  would mint (gas limit ${official.mintGasLimit})`);
    continue;
  } else {
    const res = await f.cloneBloxDeterministic(
      { initialOwner: sponsor.address, broadcaster: relayer.address, recovery: recovery.address, timeLockPeriodSec: TIMELOCK_SECONDS, index },
      { from: sponsor.address, gas: official.mintGasLimit },
    );
    const receipt = await res.wait();
    if (receipt.status !== "success") throw new Error(`mint reverted: ${res.hash}`);
    mintTx = res.hash;
    console.log(`  ok  mint  ${res.hash}  gas ${receipt.gasUsed}`);
  }
  const g = guard(pc, predicted);
  const [owner, broadcasters, rec, timelock] = await Promise.all([g.owner(), g.getBroadcasters(), g.getRecovery(), g.getTimeLockPeriodSec()]);
  if (!same(owner, sponsor.address) || !broadcasters.some((b) => same(b, relayer.address)) || !same(rec, recovery.address))
    throw new Error(`treasury ${predicted} does not have the expected owner, broadcaster and recovery`);
  console.log(`  owner ${owner}  broadcaster ${broadcasters.join(",")}  recovery ${rec}  timelock ${timelock}s`);
  console.log(`  ${explorerAddress(predicted)}${mintTx ? `\n  ${explorerTx(mintTx)}` : ""}`);
  treasuries[agent.label] = {
    label: agent.label,
    index: index.toString(),
    account: predicted,
    owner,
    broadcaster: relayer.address,
    recovery: rec,
    timeLockPeriodSec: timelock.toString(),
    ...(mintTx ? { mintTx } : {}),
  };
}

if (Object.keys(treasuries).length) {
  const prior = ((await readDeployments()).governed as Record<string, unknown> | undefined) ?? {};
  const priorTreasuries = (prior.treasuries as Record<string, TreasuryRecord> | undefined) ?? {};
  const merged: Record<string, TreasuryRecord> = { ...priorTreasuries };
  for (const [k, v] of Object.entries(treasuries)) merged[k] = { ...priorTreasuries[k], ...v, mintTx: v.mintTx ?? priorTreasuries[k]?.mintTx };
  await writeSection("governed", { ...prior, treasuries: merged });
  console.log(`\nRecorded under governed.treasuries in ${deploymentsPath()}`);
}
if (!send) console.log("\nPlan only. Re-run with --yes to mint.");
