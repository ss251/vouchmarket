"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { shortHex } from "@/lib/format";

type Eip1193 = { request: (a: { method: string; params?: unknown[] }) => Promise<unknown>; on?: (e: string, f: (x: unknown) => void) => void };
export const SEPOLIA_HEX = "0xaa36a7";

export function provider(): Eip1193 | null {
  return typeof window !== "undefined" && (window as unknown as { ethereum?: Eip1193 }).ethereum ? (window as unknown as { ethereum: Eip1193 }).ethereum : null;
}

export async function connect(): Promise<string | null> {
  const p = provider();
  if (!p) return null;
  const accounts = (await p.request({ method: "eth_requestAccounts" })) as string[];
  try {
    await p.request({ method: "wallet_switchEthereumChain", params: [{ chainId: SEPOLIA_HEX }] });
  } catch {}
  return accounts[0] ?? null;
}

export function useAccount(): [string | null, () => Promise<void>, boolean] {
  const [account, setAccount] = useState<string | null>(null);
  const [has, setHas] = useState(false);
  useEffect(() => {
    const p = provider();
    setHas(!!p);
    if (!p) return;
    p.request({ method: "eth_accounts" }).then((a) => setAccount((a as string[])[0] ?? null)).catch(() => {});
    p.on?.("accountsChanged", (a) => setAccount((a as string[])[0] ?? null));
  }, []);
  return [account, async () => setAccount(await connect()), has];
}

export function WalletButton() {
  const [account, doConnect, has] = useAccount();
  if (account) {
    return (
      <Link href={`/portfolio?address=${account}`} className="num inline-flex h-9 items-center rounded-full border border-line px-3 text-[13px] font-medium">
        {shortHex(account)}
      </Link>
    );
  }
  return (
    <button type="button" onClick={doConnect} disabled={!has} title={has ? "Connect a wallet on Sepolia" : "No browser wallet found"} className="inline-flex h-9 items-center rounded-full bg-accent px-4 text-[13px] font-semibold text-accent-ink disabled:opacity-50">
      Connect
    </button>
  );
}
