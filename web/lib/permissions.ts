"use client";

// Principal-granted agent permissions in the dashboard: grant an ERC-7715 permission from the
// principal's wallet, register it with the API, list it with its live state, and revoke it. The
// only wallet calls are the three in PermissionWallet, so this flow sits on the hand-rolled wallet
// code today and on wagmi or Reown AppKit after the wallet move: repoint browserWallet at the
// connector's EIP-1193 provider, its account and its transaction sender, and nothing else changes.

import { PermissionRequestError, requestGrant, type Eip1193 } from "../../packages/permissions/src/request.ts";
import type { PermissionGrant, PermissionsConfig } from "../../packages/permissions/src/types.ts";
import { getConnection, getConnectorClient } from "@wagmi/core";
import { decodeContext, disableDelegationCalldata } from "../../packages/permissions/src/delegation.ts";
import { DELEGATION_MANAGER } from "../../packages/permissions/src/sepolia.ts";
import type { PreparedTransactions } from "./api-types";
import * as walletApi from "./wallet-api";
import { walletConfig, sepolia } from "./wagmi";

export type { PermissionGrant, PermissionsConfig };
export { PermissionRequestError };

export interface PermissionWallet {
  /** The wallet's EIP-1193 provider, which receives wallet_requestExecutionPermissions. */
  provider(): Promise<Eip1193 | null>;
  /** The account the dashboard is connected with, which owns the grants. */
  account(): Promise<string | null>;
  /** Asks for the account, on Sepolia. */
  connect(): Promise<string>;
  /** Sends prepared transactions from the account, in order, and returns their hashes. */
  send(from: string, txs: PreparedTransactions["transactions"], onStep: (step: string) => void): Promise<string[]>;
}

/**
 * The wagmi connection's own provider: the connector's client for the account it connected, so a Reown
 * email or social Safe and an injected MetaMask never mix. The grant is requested from this account.
 */
async function connectedAccount(): Promise<string | null> {
  const c = getConnection(walletConfig());
  return (c.address as string | undefined) ?? null;
}

async function connectedProvider(account: string): Promise<Eip1193 | null> {
  try {
    return (await getConnectorClient(walletConfig(), { account: account as `0x${string}`, chainId: sepolia.id })) as unknown as Eip1193;
  } catch {
    return null;
  }
}

export const browserWallet: PermissionWallet = {
  async provider() {
    const account = await connectedAccount();
    return account ? connectedProvider(account) : null;
  },
  account: connectedAccount,
  connect: walletApi.connect,
  send: walletApi.sendAll,
};

const SEPOLIA = 11155111;
const STORE = "vouchmarket.permissions.v1";

/** "12.5" in tUSDC's 6 decimals. */
export function toUnits(amount: string, decimals = 6): bigint {
  if (!/^\d+(\.\d+)?$/.test(amount)) throw new Error("Enter an amount such as 50 or 12.5.");
  const [whole = "0", frac = ""] = amount.split(".");
  if (frac.length > decimals) throw new Error(`At most ${decimals} decimal places.`);
  return BigInt(whole + frac.padEnd(decimals, "0"));
}

async function getJson<T>(base: string, path: string): Promise<T> {
  const res = await fetch(new URL(path, base), { cache: "no-store" });
  const json = await res.json().catch(() => null);
  if (!res.ok) throw new Error(json?.error?.message ?? `The API answered ${res.status}.`);
  return json.data as T;
}

export const loadPermissionsConfig = (base: string) => getJson<PermissionsConfig>(base, "/v1/permissions/config");

export const loadGrants = (base: string, principal: string, agent: string) => getJson<PermissionGrant[]>(base, `/v1/permissions?${new URLSearchParams({ principal, agent })}`);

/** The account the dashboard is already connected with, without a prompt. */
export async function sharedAccount(wallet: PermissionWallet): Promise<string | null> {
  return wallet.account();
}

interface Kept {
  principal: string;
  context: string;
  delegationManager: string;
  agent: string;
}

function kept(): Kept[] {
  try {
    return JSON.parse(localStorage.getItem(STORE) ?? "[]") as Kept[];
  } catch {
    return [];
  }
}

function keep(k: Kept) {
  try {
    localStorage.setItem(STORE, JSON.stringify([...kept().filter((x) => x.context !== k.context), k].slice(-50)));
  } catch {
    // Private mode: the API still has it.
  }
}

/** Registers again the grants this browser made that the API no longer has, such as after a restart. */
export async function restoreGrants(base: string, principal: string, agent: string, known: PermissionGrant[]): Promise<boolean> {
  const have = new Set(known.map((g) => g.context.toLowerCase()));
  const missing = kept().filter((k) => k.principal.toLowerCase() === principal.toLowerCase() && k.agent === agent && !have.has(k.context.toLowerCase()));
  let restored = false;
  for (const k of missing) {
    restored = (await walletApi.post(base, "/v1/permissions", { context: k.context, delegationManager: k.delegationManager, agent: k.agent }).then(() => true).catch(() => false)) || restored;
  }
  return restored;
}

export interface GrantInput {
  principal: string;
  session: string;
  sessionName: string;
  amountUsd: string;
  durationSeconds: number;
  agent: string;
  ticker: string;
  config: PermissionsConfig;
}

/** Asks the wallet for the permission, then registers it so the agent can find it. */
export async function grantPermission(wallet: PermissionWallet, base: string, g: GrantInput, onStep: (step: string) => void): Promise<PermissionGrant> {
  const p = await wallet.provider();
  if (!p) throw new Error("No browser wallet found. Install MetaMask and switch it to Sepolia.");
  const now = Math.floor(Date.now() / 1000);
  const expiry = now + g.durationSeconds;
  // The enforcers compare the start with the latest block's time, which trails the clock by up to a
  // block, so a start of "now" would leave a fresh grant unusable for a few seconds. A minute earlier
  // fixes that; MetaMask accepts any start from the beginning of today.
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const startTime = Math.max(now - 60, Math.floor(today.getTime() / 1000));
  onStep("Approve the permission in your wallet");
  const granted = await requestGrant(p, {
    chainId: SEPOLIA,
    from: g.principal as `0x${string}`,
    session: g.session as `0x${string}`,
    token: g.config.token.address,
    amount: toUnits(g.amountUsd, g.config.token.decimals),
    startTime,
    expiry,
    justification: `Let ${g.sessionName} move up to ${g.amountUsd} tUSDC from your wallet until ${new Date(expiry * 1000).toUTCString()}. VouchMarket only prepares ${g.ticker} buys that settle in your wallet, but the chain does not hold the key to that. Grant only an agent you trust. You can revoke it at any time.`,
  });
  onStep("Registering it with VouchMarket");
  const grant = await walletApi.post<PermissionGrant>(base, "/v1/permissions", { context: granted.context, delegationManager: granted.delegationManager, agent: g.agent });
  keep({ principal: g.principal, context: granted.context, delegationManager: granted.delegationManager, agent: g.agent });
  return grant;
}

/**
 * Sends the principal's own disableDelegation; after it lands the agent can redeem nothing more. The
 * revocation is built from the grant this browser holds when the API cannot prepare one, so a grant the
 * API has lost is still revocable from the card. MetaMask's own permission page revokes it too.
 */
export async function revokePermission(wallet: PermissionWallet, base: string, g: Pick<PermissionGrant, "id" | "principal" | "context">, onStep: (step: string) => void): Promise<string[]> {
  onStep("Preparing the revocation");
  const prepared = await walletApi.post<PreparedTransactions>(base, `/v1/permissions/${g.id}/revoke/prepare`, {}).catch(() => null);
  const transactions = prepared?.transactions ?? [{ step: "revoke", description: "Revoke the agent's permission to spend your tUSDC.", to: DELEGATION_MANAGER, data: disableDelegationCalldata(decodeContext(g.context as `0x${string}`)[0]!), value: "0" }];
  const hashes = await wallet.send(g.principal, transactions, onStep);
  await getJson<PermissionGrant>(base, `/v1/permissions/${g.id}`).catch(() => undefined);
  return hashes;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Turns the principal's account into MetaMask's EIP-7702 smart account, which the DelegationManager needs
 * to spend from it. MetaMask normally does this while granting; when it has not, an atomic EIP-5792 batch
 * makes it: MetaMask upgrades the account and runs the batch (one harmless tUSDC balance read) in one
 * transaction. Returns that transaction's hash.
 */
export async function upgradeAccount(wallet: PermissionWallet, base: string, principal: string, token: string, id: string, onStep: (step: string) => void): Promise<string> {
  const p = await wallet.provider();
  if (!p) throw new Error("No browser wallet found. Install MetaMask and switch it to Sepolia.");
  onStep("Approve the smart account upgrade in your wallet");
  const balanceOf = "0x70a08231" + principal.slice(2).toLowerCase().padStart(64, "0");
  const sent = (await p.request({
    method: "wallet_sendCalls",
    params: [{ version: "2.0.0", chainId: `0x${SEPOLIA.toString(16)}`, from: principal, atomicRequired: true, calls: [{ to: token, data: balanceOf, value: "0x0" }] }],
  })) as string | { id: string };
  const callsId = typeof sent === "string" ? sent : sent.id;
  onStep("Waiting for Sepolia to confirm the upgrade");
  for (let i = 0; i < 90; i++) {
    const s = (await p.request({ method: "wallet_getCallsStatus", params: [callsId] }).catch(() => null)) as { status?: number; receipts?: Array<{ transactionHash: string; status?: string }> } | null;
    if (s && typeof s.status === "number" && s.status >= 400) throw new Error("The upgrade did not go through. Try again from your wallet.");
    const hash = s?.receipts?.[0]?.transactionHash;
    if (s?.status === 200 && hash) {
      await getJson<PermissionGrant>(base, `/v1/permissions/${id}`).catch(() => undefined);
      return hash;
    }
    await sleep(2_000);
  }
  throw new Error("Sepolia has not confirmed the upgrade yet. It may still land; check your wallet's activity.");
}
