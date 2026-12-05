"use client";

// Principal-granted agent permissions in the dashboard: grant an ERC-7715 permission from the
// principal's wallet, register it with the API, list it with its live state, and revoke it. The
// only wallet calls are the three in PermissionWallet, so this flow sits on the hand-rolled wallet
// code today and on wagmi or Reown AppKit after the wallet move: repoint browserWallet at the
// connector's EIP-1193 provider, its account and its transaction sender, and nothing else changes.

import { PermissionRequestError, requestGrant, type Eip1193 } from "../../packages/permissions/src/request.ts";
import type { PermissionGrant, PermissionsConfig } from "../../packages/permissions/src/types.ts";
import type { PreparedTransactions } from "./api-types";
import { connect, post, provider, sendAll } from "./wallet-api";

export type { PermissionGrant, PermissionsConfig };
export { PermissionRequestError };

export interface PermissionWallet {
  /** The wallet's EIP-1193 provider, which receives wallet_requestExecutionPermissions. */
  provider(): Eip1193 | null;
  /** Asks for the account, on Sepolia. */
  connect(): Promise<string>;
  /** Sends prepared transactions from the account, in order, and returns their hashes. */
  send(from: string, txs: PreparedTransactions["transactions"], onStep: (step: string) => void): Promise<string[]>;
}

export const browserWallet: PermissionWallet = { provider: () => provider() as Eip1193 | null, connect, send: sendAll };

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

/** The account the wallet already shares with this site, without a prompt. */
export async function sharedAccount(wallet: PermissionWallet): Promise<string | null> {
  const p = wallet.provider();
  if (!p) return null;
  const accounts = (await p.request({ method: "eth_accounts" }).catch(() => [])) as string[];
  return accounts[0] ?? null;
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
    restored = (await post(base, "/v1/permissions", { context: k.context, delegationManager: k.delegationManager, agent: k.agent }).then(() => true).catch(() => false)) || restored;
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
  const p = wallet.provider();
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
    justification: `Let ${g.sessionName} buy ${g.ticker} shares for you on VouchMarket with up to ${g.amountUsd} tUSDC until ${new Date(expiry * 1000).toUTCString()}. You can revoke it at any time.`,
  });
  keep({ principal: g.principal, context: granted.context, delegationManager: granted.delegationManager, agent: g.agent });
  onStep("Registering it with VouchMarket");
  return post<PermissionGrant>(base, "/v1/permissions", { context: granted.context, delegationManager: granted.delegationManager, agent: g.agent });
}

/** Sends the principal's own disableDelegation; after it lands the agent can redeem nothing more. */
export async function revokePermission(wallet: PermissionWallet, base: string, principal: string, id: string, onStep: (step: string) => void): Promise<string[]> {
  onStep("Preparing the revocation");
  const prepared = await post<PreparedTransactions>(base, `/v1/permissions/${id}/revoke/prepare`, {});
  const hashes = await wallet.send(principal, prepared.transactions, onStep);
  await getJson<PermissionGrant>(base, `/v1/permissions/${id}`).catch(() => undefined);
  return hashes;
}
