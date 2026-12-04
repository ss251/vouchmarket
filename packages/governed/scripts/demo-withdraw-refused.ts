// Shows a treasury refusing withdrawals on-chain: first the sponsor (the account's owner), then the
// agent, each signs transfer(rogue, amount) of the treasury's quote token, and the relayer submits it.
// The account's policy grants nobody a transfer, so neither moves a token. Records the transactions
// under governed.treasuries.<label>.refusals.
//
//   bun packages/governed/scripts/demo-withdraw-refused.ts ai-bull          # plan
//   bun packages/governed/scripts/demo-withdraw-refused.ts ai-bull --yes    # send

import { getAddress, parseUnits, type Address, type Hex } from "viem";
import { ensTestUsdcAbi, ensTestUsdcAddress } from "@agentic-markets/abis";
import { isLocal, loadAccount, publicClient, walletClient } from "@agentic-markets/ens/env";
import { readDeployments, writeSection } from "@agentic-markets/ens/deployments";
import { explorerTx } from "../src/blox.ts";
import { marketContracts } from "../src/contracts.ts";
import { attemptTransfer, balanceOf, type TreasuryCtx } from "../src/treasury.ts";

const args = process.argv.slice(2);
const send = args.includes("--yes");
const label = args.find((a) => !a.startsWith("--")) ?? "ai-bull";
if (isLocal() && !process.env.DEPLOYMENTS_FILE) throw new Error("Against a local node, set DEPLOYMENTS_FILE.");

const pc = publicClient();
const gov = (await readDeployments()).governed as { treasuries: Record<string, { account: Address }> };
const treasury = getAddress(gov.treasuries[label]!.account);
const mc = await marketContracts();
const token = mc.quote ?? getAddress(ensTestUsdcAddress);
const sponsor = await loadAccount("principal");
const agent = await loadAccount(`agent-${label}`);
const relayer = await loadAccount("relayer");
const rogue = await loadAccount("rogue");
const ctx: TreasuryCtx = { pc, treasury, settlement: mc.settlement ?? treasury, relayer };
const amount = parseUnits("1", 6);

console.log(`${label} treasury ${treasury}; token ${token}; rogue ${rogue.address}`);
const before = await balanceOf(pc, token, treasury);
console.log(`  treasury balance ${before}`);
if (!send) {
  console.log("Plan only. Re-run with --yes.");
  process.exit(0);
}
if (before < amount && token === getAddress(ensTestUsdcAddress)) {
  const deployer = await loadAccount("deployer");
  const hash = await walletClient(deployer).writeContract({ account: deployer, chain: undefined, address: token, abi: ensTestUsdcAbi, functionName: "mint", args: [treasury, parseUnits("10", 6)] });
  await pc.waitForTransactionReceipt({ hash });
  console.log(`  funded the treasury with 10 test USDC: ${hash}`);
}

const refusals: { who: string; hash: Hex; error: string; outer: string; inner: string; moved: string }[] = [];
for (const [who, signer] of [["sponsor", sponsor], ["agent", agent]] as const) {
  const b0 = await balanceOf(pc, token, treasury);
  const r = await attemptTransfer(ctx, signer, token, rogue.address, amount);
  const b1 = await balanceOf(pc, token, treasury);
  const inner = r.inner.map((o) => o.statusName).join(",") || "none";
  console.log(`  ${who} signs transfer(rogue, 1 USDC): refused with ${r.refusal ?? "nothing"} (outer ${r.receipt.status}, inner ${inner}), treasury moved ${b0 - b1}  ${explorerTx(r.hash)}`);
  if (r.ok) throw new Error(`the ${who}'s transfer was accepted`);
  if (b1 !== b0) throw new Error(`the ${who}'s transfer moved funds`);
  refusals.push({ who, hash: r.hash, error: r.refusal ?? "", outer: r.receipt.status, inner, moved: (b0 - b1).toString() });
}

const fresh = (await readDeployments()).governed as Record<string, any>;
fresh.treasuries[label].refusals = [...(fresh.treasuries[label].refusals ?? []), ...refusals];
await writeSection("governed", fresh);
console.log("Done: neither the sponsor nor the agent could move a token out.");
