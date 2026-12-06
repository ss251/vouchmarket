"use client";

import { type Connector, connect as connectWith, getConnection, getConnectorClient, getConnectors, sendCalls, switchChain, waitForCallsStatus, waitForTransactionReceipt, watchConnection, watchConnectors } from "@wagmi/core";
import { type Address, type Hex, numberToHex } from "viem";
import type { PreparedTransactions } from "./api-types";
import { REOWN_PROJECT_ID, SMART_ACCOUNT_VERSION_KEY, sepolia, walletConfig } from "./wagmi";

export const SEPOLIA_HEX = "0xaa36a7";
type Tx = PreparedTransactions["transactions"][number];
type Raw = { request: (a: { method: string; params?: unknown }) => Promise<unknown> };

const config = walletConfig;

// Wallets this browser offers itself: every EIP-6963 announcement, and window.ethereum only when nothing announced.
export function browserWallets(connectors: readonly Connector[] = getConnectors(config())): Connector[] {
  const injected = connectors.filter((c) => c.type === "injected");
  const announced = injected.filter((c) => c.id !== "injected");
  if (announced.length > 0) return announced;
  const legacy = typeof window !== "undefined" && !!(window as unknown as { ethereum?: unknown }).ethereum;
  return legacy ? injected : [];
}

// EIP-6963 announcements land a moment after hydration; a click that beats them waits up to half a second.
async function discovered(): Promise<Connector[]> {
  const now = browserWallets();
  if (now.length > 0 || typeof window === "undefined") return now;
  window.dispatchEvent(new Event("eip6963:requestProvider"));
  return new Promise((ok) => {
    const done = () => {
      stop();
      clearTimeout(timer);
      ok(browserWallets());
    };
    const stop = watchConnectors(config(), { onChange: () => browserWallets().length > 0 && done() });
    const timer = setTimeout(done, 500);
  });
}

// The connect sheet registers here; connect() opens it when the choice is the person's to make.
type Sheet = { open: () => void; close: () => void };
let sheet: Sheet | null = null;
let pending: { resolve: (a: Address) => void; reject: (e: Error) => void } | null = null;

export function registerSheet(s: Sheet | null): void {
  sheet = s;
}

export function openWalletSheet(): Promise<Address> {
  if (!sheet) return Promise.reject(new Error("The wallet picker is not ready yet. Try again in a moment."));
  pending?.reject(new Error("Superseded."));
  return new Promise<Address>((resolve, reject) => {
    pending = { resolve, reject };
    sheet!.open();
  });
}

export function settleSheet(result: Address | Error): void {
  const p = pending;
  pending = null;
  if (!p) return;
  if (result instanceof Error) p.reject(result);
  else p.resolve(result);
}

async function settled(): Promise<ReturnType<typeof getConnection>> {
  const now = getConnection(config());
  if (now.status !== "reconnecting" && now.status !== "connecting") return now;
  return new Promise((ok) => {
    const stop = watchConnection(config(), {
      onChange(c) {
        if (c.status === "reconnecting" || c.status === "connecting") return;
        stop();
        ok(c);
      },
    });
    setTimeout(() => {
      stop();
      ok(getConnection(config()));
    }, 8000);
  });
}

// Returns the connected account on Sepolia. With one browser wallet and no other way in, it connects that wallet
// straight away, as before; with a choice to make it opens our connect sheet and waits for the person.
export async function connect(): Promise<string> {
  let { address } = await settled();
  if (!address) {
    const wallets = await discovered();
    if (!REOWN_PROJECT_ID && wallets.length === 0) throw new Error("No browser wallet found. Install one and switch it to Sepolia.");
    if (!REOWN_PROJECT_ID && wallets.length === 1) address = (await connectWith(config(), { connector: wallets[0]! })).accounts[0];
    else address = await openWalletSheet();
  }
  if (!address) throw new Error("The wallet did not share an account.");
  await switchToSepolia();
  return address;
}

let switching: Promise<void> | null = null;

// The one place VouchMarket asks a wallet for Sepolia. Callers that overlap share the open request: MetaMask answers a
// second wallet_switchEthereumChain with -32002 while the first is still open, and wagmi turns that into a 4902 that
// AppKit then answers with wallet_addEthereumChain, which MetaMask refuses for its built-in Sepolia.
export function switchToSepolia(): Promise<void> {
  if (getConnection(config()).chainId === sepolia.id) return Promise.resolve();
  switching ??= switchChain(config(), { chainId: sepolia.id })
    .then(() => {})
    .catch((e: unknown) => {
      if (rejected(e)) throw new Error("You kept your wallet off Sepolia, so nothing was sent. VouchMarket trades only on Sepolia: try again and approve the switch.");
      if (pendingInWallet(e)) throw new Error("Your wallet already has a request open. Open it to approve or decline, then try again.");
      throw e;
    })
    .finally(() => {
      switching = null;
    });
  return switching;
}

const PAUSED = "vm-wallet-disconnected";

// The person disconnected on purpose: no silent resume until they connect again.
export function rememberDisconnect(on: boolean): void {
  try {
    if (on) localStorage.setItem(PAUSED, "1");
    else localStorage.removeItem(PAUSED);
  } catch {}
}

// A browser wallet that already trusts this site connects on load without a prompt, as the hand-rolled chip did.
export async function resumeAuthorized(): Promise<void> {
  if ((await settled()).address) return;
  try {
    if (localStorage.getItem(PAUSED)) return;
  } catch {}
  for (const c of browserWallets()) {
    const p = (await c.getProvider().catch(() => null)) as Raw | null;
    const accounts = (await p?.request({ method: "eth_accounts" }).catch(() => [])) as string[] | undefined;
    if (accounts?.length) {
      await connectWith(config(), { connector: c }).catch(() => {});
      return;
    }
  }
}

export async function post<T>(base: string, path: string, body: unknown): Promise<T> {
  const res = await fetch(new URL(path, base), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const json = await res.json().catch(() => null);
  if (!res.ok) throw new ApiRefusal(json?.error?.message ?? `The API answered ${res.status}.`, json?.error?.code, json?.error?.details);
  return json.data as T;
}

export class ApiRefusal extends Error {
  constructor(message: string, readonly code?: string, readonly details?: Record<string, unknown>) {
    super(message);
  }
}

async function raw(account: Address): Promise<Raw> {
  return (await getConnectorClient(config(), { account, chainId: sepolia.id })) as unknown as Raw;
}

export type WalletCaps = { atomic: boolean; paymaster: boolean };

// EIP-5792 capabilities for Sepolia, merging the wallet's chain-wide "0x0" entry. Any failure means "no 5792".
export async function capabilities(account: Address): Promise<WalletCaps> {
  try {
    const all = (await (await raw(account)).request({ method: "wallet_getCapabilities", params: [account, [SEPOLIA_HEX]] })) as Record<string, Record<string, { status?: string; supported?: boolean }>>;
    const c = { ...(all?.["0x0"] ?? {}), ...(all?.[SEPOLIA_HEX] ?? all?.["11155111"] ?? {}) };
    return { atomic: c.atomic?.status === "supported" || c.atomic?.status === "ready" || c.atomicBatch?.supported === true, paymaster: c.paymasterService?.supported === true };
  } catch {
    return { atomic: false, paymaster: false };
  }
}

let sponsorship: Promise<string | null> | null = null;

// The ERC-7677 paymaster URL when the server has an Alchemy Gas Manager policy, else null. The key stays on the server.
export function sponsorUrl(): Promise<string | null> {
  sponsorship ??= fetch("/api/paymaster")
    .then((r) => (r.ok ? r.json() : null))
    .then((s: { enabled?: boolean } | null) => (s?.enabled ? new URL("/api/paymaster", window.location.origin).toString() : null))
    .catch(() => null);
  return sponsorship;
}

// A Reown email or social account still on its v6 (EntryPoint v0.6) Safe cannot be sponsored: it changes the userOp
// after the paymaster signs it. Every other wallet that offers paymasterService gets our paymaster.
function sponsorable(): boolean {
  if (getConnection(config()).connector?.id !== "AUTH") return true;
  try {
    return localStorage.getItem(SMART_ACCOUNT_VERSION_KEY) !== "v6";
  } catch {
    return true;
  }
}

class Submitted extends Error {
  constructor(readonly inner: unknown) {
    super(inner instanceof Error ? inner.message : String(inner));
  }
}

// Reown's embedded wallet rejects with "Request was aborted" when its prompt is closed.
const rejected = (e: unknown) => /user rejected|denied|rejected the request|request was aborted|4001/i.test(e instanceof Error ? e.message : String(e)) || (e as { code?: number })?.code === 4001;
// A smart account with no ETH whose gas nobody covers fails the same way however its steps are sent.
// MetaMask's -32002: another request from this site is still open in the wallet. wagmi keeps it as the error's cause.
const pendingInWallet = (e: unknown) => /already pending/i.test(e instanceof Error ? e.message : String(e)) || [e, (e as { cause?: unknown })?.cause].some((x) => (x as { code?: number })?.code === -32002);
const noGas = (e: unknown) => /does not have sufficient funds|insufficient funds|AA21/i.test(e instanceof Error ? e.message : String(e));
const short = (h: string) => `${h.slice(0, 10)}…`;

async function sendBatch(account: Address, txs: Tx[], paymaster: string | null, onStep: (s: string) => void): Promise<string[]> {
  const calls = txs.map((t) => ({ to: t.to as Address, data: t.data as Hex, value: BigInt(t.value) }));
  const gas = paymaster ? ", gas covered" : "";
  onStep(txs.length > 1 ? `Confirm ${txs.length} steps in one prompt${gas}` : `${txs[0]!.description}${gas ? " Gas covered." : ""}`);
  const { id } = await sendCalls(config(), {
    account,
    chainId: sepolia.id,
    calls,
    forceAtomic: calls.length > 1,
    capabilities: paymaster ? { paymasterService: { url: paymaster, optional: true } } : undefined,
  });
  onStep("Waiting for Sepolia to confirm");
  try {
    const status = await waitForCallsStatus(config(), { id, timeout: 180_000, pollingInterval: 2_000 });
    const hashes = [...new Set((status.receipts ?? []).map((r) => r.transactionHash))];
    if (status.status !== "success") throw new Error(hashes[0] ? `The batch ${short(hashes[0])} reverted on Sepolia${status.atomic === false ? "." : "; none of its steps ran."}` : "The wallet reports the batch failed. Nothing was sent.");
    return hashes;
  } catch (e) {
    throw new Submitted(e);
  }
}

async function waitReceipt(account: Address, hash: Hex, timeoutMs = 180_000): Promise<void> {
  const end = Date.now() + timeoutMs;
  const p = await raw(account);
  while (Date.now() < end) {
    let r: { status?: string } | null;
    try {
      r = (await p.request({ method: "eth_getTransactionReceipt", params: [hash] })) as { status?: string } | null;
    } catch {
      const receipt = await waitForTransactionReceipt(config(), { hash, chainId: sepolia.id, timeout: Math.max(1, end - Date.now()) });
      r = { status: receipt.status === "success" ? "0x1" : "0x0" };
    }
    if (r) {
      if (r.status === "0x0") throw new Error(`Transaction ${short(hash)} reverted on Sepolia.`);
      return;
    }
    await new Promise((ok) => setTimeout(ok, 2000));
  }
  throw new Error(`Transaction ${short(hash)} is still pending after three minutes.`);
}

async function sendSequential(account: Address, txs: Tx[], onStep: (s: string) => void): Promise<string[]> {
  const hashes: string[] = [];
  for (const tx of txs) {
    onStep(tx.description);
    const hash = (await (await raw(account)).request({ method: "eth_sendTransaction", params: [{ from: account, to: tx.to, data: tx.data, value: numberToHex(BigInt(tx.value)) }] })) as Hex;
    hashes.push(hash);
    onStep("Waiting for Sepolia to confirm");
    await waitReceipt(account, hash);
  }
  return hashes;
}

// The one way the dashboard sends prepared transactions (bid, claim, redeem, trade). When the wallet can batch
// atomically (EIP-5792), every step goes in one wallet_sendCalls prompt with atomicRequired, plus an ERC-7677
// paymasterService capability when the wallet takes one and the server has a gas policy. Otherwise, or when the
// wallet refuses the batch before sending it, each step goes alone and waits for its receipt, as before.
export async function sendAll(from: string, txs: Tx[], onStep: (s: string) => void): Promise<string[]> {
  if (txs.length === 0) return [];
  const account = from as Address;
  const caps = await capabilities(account);
  if (caps.atomic) {
    const paymaster = caps.paymaster && sponsorable() ? await sponsorUrl() : null;
    for (const pm of paymaster ? [paymaster, null] : [null]) {
      try {
        return await sendBatch(account, txs, pm, onStep);
      } catch (e) {
        if (e instanceof Submitted) throw e.inner;
        if (rejected(e) || (pm === null && noGas(e))) throw e;
      }
    }
  }
  return sendSequential(account, txs, onStep);
}

export async function signTyped(from: string, typedData: unknown): Promise<string> {
  return (await (await raw(from as Address)).request({ method: "eth_signTypedData_v4", params: [from, JSON.stringify(typedData)] })) as string;
}

const usd = (v: unknown) => Number(v ?? 0).toLocaleString("en-US", { maximumFractionDigits: 2 });

export function errorText(e: unknown): string {
  if (e instanceof ApiRefusal && e.code === "insufficient_balance") {
    return `This wallet holds ${usd(e.details?.balance)} test USDC and this needs ${usd(e.details?.required)}. A new wallet starts empty: get test USDC first, and VouchMarket covers the gas where your wallet allows it.`;
  }
  const m = e instanceof Error ? e.message : String(e);
  if (rejected(e)) return "You cancelled in the wallet. Nothing was sent.";
  if (noGas(e)) return "This wallet needs Sepolia ETH for gas, which VouchMarket couldn't cover here. Nothing was sent.";
  return m.split("\n")[0]!;
}
