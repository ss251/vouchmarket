// Applies src/charterPolicy.ts to every agent treasury (governed.treasuries in the deployments file).
// The sponsor (owner) signs each batch once; the relayer submits it. Reads each account first and
// sends only what is missing, so it is safe to re-run once the settlement and the test stocks exist.
//
//   bun packages/governed/scripts/configure-treasuries.ts [label]          # plan
//   bun packages/governed/scripts/configure-treasuries.ts [label] --yes    # apply
//   bun packages/governed/scripts/configure-treasuries.ts [label] --seal --yes
//       # after the sponsor's allowances: remove the setup-only grants for good (src/seal.ts)
//
// Targets: contracts.CharterSettlement, contracts.quote (test USDC) and contracts.stocks.<symbol>
// in the deployments file.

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
import { isLocal, loadAccount, publicClient, walletClient } from "@agentic-markets/ens/env";
import { readDeployments, writeSection } from "@agentic-markets/ens/deployments";
import { explorerTx, guard, official, permission, rbac, roleHash, signMeta } from "../src/blox.ts";
import { CHARTER_FUNCTIONS, CHARTER_ROLES, CSEL, SEALED_CHARTER_ROLES } from "../src/charterPolicy.ts";
import { sealTreasury } from "../src/seal.ts";
import { marketContracts } from "../src/contracts.ts";

const args = process.argv.slice(2);
const send = args.includes("--yes");
const seal = args.includes("--seal");
const only = args.find((a) => !a.startsWith("--"));
if (isLocal() && !process.env.DEPLOYMENTS_FILE) throw new Error("Against a local node, set DEPLOYMENTS_FILE.");

const pc = publicClient();
const sponsor = await loadAccount("principal");
const relayer = await loadAccount("relayer");
const mc = await marketContracts();
const tokenTargets = [mc.quote, ...Object.values(mc.stocks)].filter((a): a is Address => !!a);
console.log(`Settlement ${mc.settlement ?? "(not deployed yet: its selectors wait)"}; tokens ${tokenTargets.length ? tokenTargets.join(", ") : "(none yet)"}`);

const gov = (await readDeployments()).governed as { treasuries?: Record<string, { account: Address; policyTxs?: unknown[]; sealed?: boolean }> } | undefined;
const treasuries = Object.entries(gov?.treasuries ?? {}).filter(([label]) => !only || label === only);
if (!treasuries.length) throw new Error("No treasuries recorded; run mint-treasuries.ts first.");
const sameSel = (a: Hex, b: Hex) => a.toLowerCase() === b.toLowerCase();
const BATCH_GAS = 30_000_000n;
const results: Record<string, { label: string; hash: Hex; gasUsed: string }[]> = {};

for (const [label, t] of treasuries) {
  const account = getAddress(t.account);
  const agent = await loadAccount(`agent-${label}`);
  console.log(`\n${label}: treasury ${account}, agent ${agent.address}`);
  const reader = rbac(pc, account);
  reader.setReadSender(sponsor.address);
  const g = guard(pc, account);
  g.setReadSender(sponsor.address);

  const registered = new Set((await reader.getSupportedFunctions()).map((s) => s.toLowerCase()));
  const guardActions: GuardConfigAction[] = [];
  const plan: string[] = [];
  for (const fn of CHARTER_FUNCTIONS) {
    const targets = fn.target === "settlement" ? (mc.settlement ? [mc.settlement] : []) : tokenTargets;
    if (!targets.length) continue;
    const sel = CSEL[fn.key];
    if (!registered.has(sel.toLowerCase())) {
      guardActions.push({ actionType: GuardConfigActionType.REGISTER_FUNCTION, data: encodeRegisterFunction(pc, official.guardControllerDefinitions, fn.signature, fn.operationName, fn.supported) });
      plan.push(`register ${fn.operationName} ${sel}`);
    }
    const listed = registered.has(sel.toLowerCase()) ? await g.getFunctionWhitelistTargets(sel) : [];
    for (const target of targets) {
      if (listed.some((x) => x.toLowerCase() === target.toLowerCase())) continue;
      guardActions.push({ actionType: GuardConfigActionType.ADD_TARGET_TO_WHITELIST, data: encodeAddTargetToWhitelist(pc, official.guardControllerDefinitions, sel, target) });
      plan.push(`allowlist ${fn.operationName} -> ${target}`);
    }
  }

  const roleActions: RoleConfigAction[] = [];
  const supportedRoles = new Set((await reader.getSupportedRoles()).map((h) => h.toLowerCase()));
  const willRegister = new Set(guardActions.length ? CHARTER_FUNCTIONS.map((f) => CSEL[f.key].toLowerCase()) : []);
  for (const role of seal || t.sealed ? SEALED_CHARTER_ROLES : CHARTER_ROLES) {
    const hash = roleHash(role.name);
    const exists = supportedRoles.has(hash.toLowerCase());
    if (!role.protected && !exists) {
      roleActions.push({ actionType: RoleConfigActionType.CREATE_ROLE, data: encodeCreateRole(pc, official.runtimeRBACDefinitions, role.name, 1n) });
      plan.push(`create role ${role.name}`);
    }
    if (role.wallet === "agent" && (!exists || !(await reader.hasRole(hash, agent.address)))) {
      roleActions.push({ actionType: RoleConfigActionType.ADD_WALLET, data: encodeAddWallet(pc, official.runtimeRBACDefinitions, hash, agent.address) });
      plan.push(`add ${agent.address} to ${role.name}`);
    }
    const current = exists ? ((await reader.getActiveRolePermissions(hash)) as { functionSelector: Hex; grantedActionsBitmap: number }[]) : [];
    for (const grant of role.grants) {
      const usable =
        sameSel(grant.selector, CSEL.requestAndApprove) ||
        sameSel(grant.selector, CSEL.transfer) ||
        registered.has(grant.selector.toLowerCase()) ||
        willRegister.has(grant.selector.toLowerCase());
      if (!usable) continue;
      if (current.some((p) => sameSel(p.functionSelector, grant.selector))) continue;
      roleActions.push({
        actionType: RoleConfigActionType.ADD_FUNCTION_TO_ROLE,
        data: encodeAddFunctionToRole(pc, official.runtimeRBACDefinitions, hash, permission(grant.selector, grant.actions)),
      });
      plan.push(`grant ${role.name} ${grant.selector} [${grant.actions.map(txActionName).join(", ")}]: ${grant.why}`);
    }
  }
  if (seal) plan.push("seal: remove every setup-only grant still held");
  for (const line of plan) console.log(`  ${line}`);
  if (!plan.length) console.log("  nothing to do");
  if (!send || !plan.length) continue;

  const txs: { label: string; hash: Hex; gasUsed: string }[] = [];
  const submit = async (what: string, run: () => Promise<{ hash: Hex; wait: () => Promise<any> }>) => {
    const res = await run();
    const receipt = await res.wait();
    if (receipt.status !== "success") throw new Error(`${what} reverted: ${res.hash}`);
    const outcomes = assertInnerSuccess(receipt, { address: account });
    txs.push({ label: what, hash: res.hash, gasUsed: receipt.gasUsed.toString() });
    console.log(`  ok  ${what}  ${res.hash}  gas ${receipt.gasUsed}  inner ${outcomes.map((o) => o.statusName).join(",")}`);
  };
  if (guardActions.length) {
    const params = await g.createMetaTxParams(account, GC.GUARD_CONFIG_BATCH_META_SELECTOR, TxAction.SIGN_META_REQUEST_AND_APPROVE, 900n, 0n, sponsor.address);
    const unsigned = await g.generateUnsignedMetaTransactionForNew(
      sponsor.address, account, 0n, 0n,
      GUARD_CONTROLLER_OPERATION_TYPES.CONTROLLER_CONFIG_BATCH,
      GC.GUARD_CONFIG_BATCH_EXECUTE_SELECTOR,
      guardConfigBatchExecutionParams(pc, official.guardControllerDefinitions, guardActions),
      params,
    );
    const signed = await signMeta(pc, account, unsigned, sponsor);
    await submit(`guard config (${guardActions.length})`, () => guard(pc, account, walletClient(relayer)).guardConfigBatchRequestAndApprove(signed, { from: relayer.address, gas: BATCH_GAS }));
  }
  if (roleActions.length) {
    const params = await reader.createMetaTxParams(account, RR.ROLE_CONFIG_BATCH_META_SELECTOR, TxAction.SIGN_META_REQUEST_AND_APPROVE, 900n, 0n, sponsor.address);
    const unsigned = await reader.generateUnsignedMetaTransactionForNew(
      sponsor.address, account, 0n, 0n,
      RUNTIME_RBAC_OPERATION_TYPES.ROLE_CONFIG_BATCH,
      RR.ROLE_CONFIG_BATCH_EXECUTE_SELECTOR,
      roleConfigBatchExecutionParams(pc, official.runtimeRBACDefinitions, roleActions),
      params,
    );
    const signed = await signMeta(pc, account, unsigned, sponsor);
    await submit(`role config (${roleActions.length})`, () => rbac(pc, account, walletClient(relayer)).roleConfigBatchRequestAndApprove(signed, { from: relayer.address, gas: BATCH_GAS }));
  }
  if (seal) {
    const s = await sealTreasury(pc, account, sponsor, relayer);
    if (s) {
      txs.push({ label: `seal (${s.removed.join("; ")})`, hash: s.hash, gasUsed: "" });
      console.log(`  ok  sealed: removed ${s.removed.join("; ")}  ${s.hash}`);
    } else console.log("  already sealed");
  }
  results[label] = txs;
  for (const x of txs) console.log(`  ${x.label}: ${explorerTx(x.hash)}`);
}

if (send && Object.keys(results).length) {
  const fresh = (await readDeployments()).governed as Record<string, any>;
  for (const [label, txs] of Object.entries(results)) {
    const t = fresh.treasuries[label];
    t.policy = { roles: Object.fromEntries(CHARTER_ROLES.map((r) => [r.name, roleHash(r.name)])), selectors: CSEL, settlement: mc.settlement ?? null, tokens: tokenTargets };
    t.policyTxs = [...(t.policyTxs ?? []), ...txs];
    if (seal) t.sealed = true;
  }
  await writeSection("governed", fresh);
}
console.log(send ? "\nDone." : "\nPlan only. Re-run with --yes to apply.");
