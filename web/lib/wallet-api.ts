"use client";

import type { PreparedTransactions } from "./api-types";

type Eip1193 = { request: (a: { method: string; params?: unknown[] }) => Promise<unknown>; on?: (e: string, f: (x: unknown) => void) => void };
export const SEPOLIA_HEX = "0xaa36a7";

export function provider(): Eip1193 | null {
  if (typeof window === "undefined") return null;
  return (window as unknown as { ethereum?: Eip1193 }).ethereum ?? null;
}

export async function connect(): Promise<string> {
  const p = provider();
  if (!p) throw new Error("No browser wallet found. Install one and switch it to Sepolia.");
  const accounts = (await p.request({ method: "eth_requestAccounts" })) as string[];
  if (!accounts[0]) throw new Error("The wallet did not share an account.");
  const chain = (await p.request({ method: "eth_chainId" })) as string;
  if (chain !== SEPOLIA_HEX) await p.request({ method: "wallet_switchEthereumChain", params: [{ chainId: SEPOLIA_HEX }] });
  return accounts[0];
}

export async function post<T>(base: string, path: string, body: unknown): Promise<T> {
  const res = await fetch(new URL(path, base), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const json = await res.json().catch(() => null);
  if (!res.ok) throw new Error(json?.error?.message ?? `The API answered ${res.status}.`);
  return json.data as T;
}

async function waitReceipt(hash: string, timeoutMs = 180_000): Promise<void> {
  const p = provider()!;
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const r = (await p.request({ method: "eth_getTransactionReceipt", params: [hash] })) as { status?: string } | null;
    if (r) {
      if (r.status === "0x0") throw new Error(`Transaction ${hash.slice(0, 10)}… reverted on Sepolia.`);
      return;
    }
    await new Promise((ok) => setTimeout(ok, 2000));
  }
  throw new Error(`Transaction ${hash.slice(0, 10)}… is still pending after three minutes.`);
}

// Sends each prepared transaction in order and waits for it to land before the next.
export async function sendAll(from: string, txs: PreparedTransactions["transactions"], onStep: (s: string) => void): Promise<string[]> {
  const p = provider()!;
  const hashes: string[] = [];
  for (const tx of txs) {
    onStep(tx.description);
    const hash = (await p.request({ method: "eth_sendTransaction", params: [{ from, to: tx.to, data: tx.data, value: "0x" + BigInt(tx.value).toString(16) }] })) as string;
    hashes.push(hash);
    onStep("Waiting for Sepolia to confirm");
    await waitReceipt(hash);
  }
  return hashes;
}

export async function signTyped(from: string, typedData: unknown): Promise<string> {
  return (await provider()!.request({ method: "eth_signTypedData_v4", params: [from, JSON.stringify(typedData)] })) as string;
}

export function errorText(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e);
  if (/user rejected|denied/i.test(m)) return "You cancelled in the wallet. Nothing was sent.";
  return m.split("\n")[0];
}
