// Applies src/policy.ts to the buyer agent's governed account. The principal (owner) signs each
// batch once; the relayer (broadcaster) submits it. Reads the account first and sends only what is
// missing, so it is safe to re-run, and again once VouchSettlement is deployed.
//
//   bun packages/governed/scripts/configure-policy.ts          # print the plan
//   bun packages/governed/scripts/configure-policy.ts --yes    # apply
//
// Settlement address: SETTLEMENT_ADDRESS, else deployments `contracts.VouchSettlement`.

import {
  GUARD_CONTROLLER_FUNCTION_SELECTORS as GC,
  GUARD_CONTROLLER_OPERATION_TYPES,
  GuardConfigActionType,
  RUNTIME_RBAC_FUNCTION_SELECTORS as RR,
  RUNTIME_RBAC_OPERATION_TYPES,
  RoleConfigActionType,
  TxAction,
  assertInnerSuccess,
  encodeAddFunctionToRole,
  encodeAddTargetToWhitelist,
  encodeAddWallet,
  encodeCreateRole,
  encodeRegisterFunction,
  guardConfigBatchExecutionParams,
  roleConfigBatchExecutionParams,
  txActionName,
  type GuardConfigAction,
  type RoleConfigAction,
} from "@bloxchain/sdk";
import { getAddress, type Address, type Hex } from "viem";
import { ensTestUsdcAddress } from "@agentic-markets/abis";
import { isLocal, loadAccount, publicClient, walletClient } from "@agentic-markets/ens/env";
import { contractAddress, readDeployments, writeSection } from "@agentic-markets/ens/deployments";
import { actionsBitmap, explorerTx, guard, official, permission, rbac, roleHash, signMeta } from "../src/blox.ts";
import { FUNCTIONS, ROLES, SEL, type PolicyTargets } from "../src/policy.ts";

const send = process.argv.includes("--yes");
if (isLocal() && !process.env.DEPLOYMENTS_FILE) throw new Error("Against a local node, set DEPLOYMENTS_FILE.");

const pc = publicClient();
const deployments = await readDeployments();
const gov = deployments.governed as { account: Address; transactions?: unknown[] } | undefined;
if (!gov?.account) throw new Error("No governed account recorded; run mint-account.ts first.");
const account = getAddress(gov.account);

const principal = await loadAccount("principal");
const relayer = await loadAccount("relayer");
const buyer = await loadAccount("buyer");
const sentinel = await loadAccount("sentinel");
const wallets = { buyer: buyer.address, sentinel: sentinel.address };

const settlementEnv = process.env.SETTLEMENT_ADDRESS as Address | undefined;
const settlement = settlementEnv ? getAddress(settlementEnv) : await contractAddress("VouchSettlement");
const targets: PolicyTargets = { settlement: settlement ? getAddress(settlement) : undefined, paymentToken: getAddress(ensTestUsdcAddress) };

// Reads on a Bloxchain account are role-gated; read as the owner.
const reader = rbac(pc, account);
reader.setReadSender(principal.address);
const g = guard(pc, account);
g.setReadSender(principal.address);

console.log(`Account ${account}  owner ${principal.address}  relayer ${relayer.address}`);
console.log(`Targets: settlement ${targets.settlement ?? "(not deployed yet: its selectors wait)"}, payment token ${targets.paymentToken}`);

const sameSel = (a: Hex, b: Hex) => a.toLowerCase() === b.toLowerCase();

// ---- Guard config: register external functions and allowlist their targets ----
const registered = new Set((await reader.getSupportedFunctions()).map((s) => s.toLowerCase()));
const guardActions: GuardConfigAction[] = [];
const guardPlan: string[] = [];
for (const fn of FUNCTIONS) {
  const target = targets[fn.target];
  if (!target) continue;
  const sel = SEL[fn.key as keyof typeof SEL];
  if (!registered.has(sel.toLowerCase())) {
    guardActions.push({
      actionType: GuardConfigActionType.REGISTER_FUNCTION,
      data: encodeRegisterFunction(pc, official.guardControllerDefinitions, fn.signature, fn.operationName, fn.supported),
    });
    guardPlan.push(`register ${fn.operationName} ${sel}`);
  }
  const listed = registered.has(sel.toLowerCase()) ? await g.getFunctionWhitelistTargets(sel) : [];
  if (!listed.some((t) => t.toLowerCase() === target.toLowerCase())) {
    guardActions.push({
      actionType: GuardConfigActionType.ADD_TARGET_TO_WHITELIST,
      data: encodeAddTargetToWhitelist(pc, official.guardControllerDefinitions, sel, target),
    });
    guardPlan.push(`allowlist ${fn.operationName} -> ${target}`);
  }
}

// ---- Role config: custom roles, their wallets, and per-selector grants ----
const roleActions: RoleConfigAction[] = [];
const rolePlan: string[] = [];
const supportedRoles = new Set((await reader.getSupportedRoles()).map((h) => h.toLowerCase()));
for (const role of ROLES) {
  const hash = roleHash(role.name);
  const exists = supportedRoles.has(hash.toLowerCase());
  if (!role.protected && !exists) {
    roleActions.push({
      actionType: RoleConfigActionType.CREATE_ROLE,
      data: encodeCreateRole(pc, official.runtimeRBACDefinitions, role.name, role.maxWallets ?? 1n),
    });
    rolePlan.push(`create role ${role.name}`);
  }
  if (role.wallet) {
    const wallet = wallets[role.wallet];
    if (!exists || !(await reader.hasRole(hash, wallet))) {
      roleActions.push({ actionType: RoleConfigActionType.ADD_WALLET, data: encodeAddWallet(pc, official.runtimeRBACDefinitions, hash, wallet) });
      rolePlan.push(`add ${wallet} to ${role.name}`);
    }
  }
  const current = exists ? ((await reader.getActiveRolePermissions(hash)) as { functionSelector: Hex; grantedActionsBitmap: number }[]) : [];
  for (const grant of role.grants) {
    if (grant.needs === "settlement" && !targets.settlement) continue;
    const want = actionsBitmap(grant.actions);
    const have = current.find((p) => sameSel(p.functionSelector, grant.selector));
    if (have) {
      if (Number(have.grantedActionsBitmap) !== want)
        console.log(`  note: ${role.name} on ${grant.selector} holds bitmap ${have.grantedActionsBitmap}, policy says ${want}; left as is`);
      continue;
    }
    roleActions.push({
      actionType: RoleConfigActionType.ADD_FUNCTION_TO_ROLE,
      data: encodeAddFunctionToRole(pc, official.runtimeRBACDefinitions, hash, permission(grant.selector, grant.actions, grant.handlers)),
    });
    rolePlan.push(`grant ${role.name} ${grant.selector} [${grant.actions.map(txActionName).join(", ")}]: ${grant.why}`);
  }
}

console.log("\nGuard config batch:");
for (const line of guardPlan) console.log(`  ${line}`);
if (!guardPlan.length) console.log("  nothing to do");
console.log("Role config batch:");
for (const line of rolePlan) console.log(`  ${line}`);
if (!rolePlan.length) console.log("  nothing to do");
if (!send) {
  console.log("\nPlan only. Re-run with --yes to apply.");
  process.exit(0);
}

const txs: { label: string; hash: Hex; gasUsed: string }[] = [];
const relayerGuard = guard(pc, account, walletClient(relayer));
const relayerRbac = rbac(pc, account, walletClient(relayer));
const BATCH_GAS = 30_000_000n;

async function submit(label: string, run: () => Promise<{ hash: Hex; wait: () => Promise<any> }>) {
  const res = await run();
  const receipt = await res.wait();
  if (receipt.status !== "success") throw new Error(`${label} reverted: ${res.hash}`);
  const outcomes = assertInnerSuccess(receipt, { address: account });
  txs.push({ label, hash: res.hash, gasUsed: receipt.gasUsed.toString() });
  console.log(`  ok  ${label}  ${res.hash}  gas ${receipt.gasUsed}  inner ${outcomes.map((o) => o.statusName).join(",")}`);
}

if (guardActions.length) {
  const params = await g.createMetaTxParams(account, GC.GUARD_CONFIG_BATCH_META_SELECTOR, TxAction.SIGN_META_REQUEST_AND_APPROVE, 900n, 0n, principal.address);
  const unsigned = await g.generateUnsignedMetaTransactionForNew(
    principal.address,
    account,
    0n,
    0n,
    GUARD_CONTROLLER_OPERATION_TYPES.CONTROLLER_CONFIG_BATCH,
    GC.GUARD_CONFIG_BATCH_EXECUTE_SELECTOR,
    guardConfigBatchExecutionParams(pc, official.guardControllerDefinitions, guardActions),
    params,
  );
  const signed = await signMeta(pc, account, unsigned, principal);
  await submit(`guard config (${guardActions.length} actions)`, () =>
    relayerGuard.guardConfigBatchRequestAndApprove(signed, { from: relayer.address, gas: BATCH_GAS }),
  );
}
if (roleActions.length) {
  const params = await reader.createMetaTxParams(account, RR.ROLE_CONFIG_BATCH_META_SELECTOR, TxAction.SIGN_META_REQUEST_AND_APPROVE, 900n, 0n, principal.address);
  const unsigned = await reader.generateUnsignedMetaTransactionForNew(
    principal.address,
    account,
    0n,
    0n,
    RUNTIME_RBAC_OPERATION_TYPES.ROLE_CONFIG_BATCH,
    RR.ROLE_CONFIG_BATCH_EXECUTE_SELECTOR,
    roleConfigBatchExecutionParams(pc, official.runtimeRBACDefinitions, roleActions),
    params,
  );
  const signed = await signMeta(pc, account, unsigned, principal);
  await submit(`role config (${roleActions.length} actions)`, () =>
    relayerRbac.roleConfigBatchRequestAndApprove(signed, { from: relayer.address, gas: BATCH_GAS }),
  );
}

const fresh = await readDeployments();
const prior = (fresh.governed as Record<string, unknown>) ?? {};
await writeSection("governed", {
  ...prior,
  policy: {
    roles: Object.fromEntries(ROLES.map((r) => [r.name, roleHash(r.name)])),
    selectors: SEL,
    targets,
  },
  transactions: [...((prior.transactions as unknown[]) ?? []), ...txs],
});
for (const t of txs) console.log(`  ${t.label}: ${explorerTx(t.hash)}`);
console.log("Done.");
