// Sealing a treasury: once the settlement holds its token allowances, remove every setup-only grant
// (charterPolicy.ts), so no key can sign or submit approve() again. The sponsor can then neither
// revoke the settlement's allowance nor approve another spender. The sponsor signs; the relayer submits.

import {
  RUNTIME_RBAC_FUNCTION_SELECTORS as RR,
  RUNTIME_RBAC_OPERATION_TYPES,
  RoleConfigActionType,
  TxAction,
  assertInnerSuccess,
  encodeRemoveFunctionFromRole,
  roleConfigBatchExecutionParams,
  type RoleConfigAction,
} from "@bloxchain/sdk";
import type { Account, Address, Hex, PublicClient } from "viem";
import { walletClient } from "@agentic-markets/ens/env";
import { official, rbac, roleHash, signMeta } from "./blox.ts";
import { SETUP_ONLY_GRANTS } from "./charterPolicy.ts";

const BATCH_GAS = 30_000_000n;

/** Removes the setup-only grants the treasury still holds. Returns the transaction, or null when it was already sealed. */
export async function sealTreasury(pc: PublicClient, account: Address, sponsor: Account, relayer: Account): Promise<{ hash: Hex; removed: string[] } | null> {
  const reader = rbac(pc, account);
  reader.setReadSender(sponsor.address);
  const actions: RoleConfigAction[] = [];
  const removed: string[] = [];
  for (const g of SETUP_ONLY_GRANTS) {
    const hash = roleHash(g.role);
    const held = (await reader.getActiveRolePermissions(hash)) as { functionSelector: Hex }[];
    if (!held.some((p) => p.functionSelector.toLowerCase() === g.selector.toLowerCase())) continue;
    actions.push({ actionType: RoleConfigActionType.REMOVE_FUNCTION_FROM_ROLE, data: encodeRemoveFunctionFromRole(pc, official.runtimeRBACDefinitions, hash, g.selector) });
    removed.push(`${g.role} ${g.selector}`);
  }
  if (!actions.length) return null;
  const params = await reader.createMetaTxParams(account, RR.ROLE_CONFIG_BATCH_META_SELECTOR, TxAction.SIGN_META_REQUEST_AND_APPROVE, 900n, 0n, sponsor.address);
  const unsigned = await reader.generateUnsignedMetaTransactionForNew(
    sponsor.address, account, 0n, 0n,
    RUNTIME_RBAC_OPERATION_TYPES.ROLE_CONFIG_BATCH,
    RR.ROLE_CONFIG_BATCH_EXECUTE_SELECTOR,
    roleConfigBatchExecutionParams(pc, official.runtimeRBACDefinitions, actions),
    params,
  );
  const signed = await signMeta(pc, account, unsigned, sponsor);
  const res = await rbac(pc, account, walletClient(relayer)).roleConfigBatchRequestAndApprove(signed, { from: relayer.address, gas: BATCH_GAS });
  const receipt = await res.wait();
  if (receipt.status !== "success") throw new Error(`seal reverted: ${res.hash}`);
  assertInnerSuccess(receipt, { address: account });
  return { hash: res.hash, removed };
}
