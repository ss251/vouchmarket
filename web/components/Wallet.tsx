"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { primaryNames } from "@/lib/ens-live";
import { shortHex } from "@/lib/format";
import { connect, provider } from "@/lib/wallet-api";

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
  return [account, async () => setAccount(await connect().catch(() => null)), has];
}

export function WalletButton() {
  const [account, doConnect, has] = useAccount();
  const [name, setName] = useState<string | null>(null);
  useEffect(() => {
    setName(null);
    if (account) primaryNames([account], process.env.NEXT_PUBLIC_SEPOLIA_RPC).then((n) => setName(n[account.toLowerCase()] ?? null)).catch(() => {});
  }, [account]);
  if (account) {
    return (
      <Link href={`/portfolio?address=${account}`} title={account} className="inline-flex h-9 min-w-0 max-w-[16rem] items-center rounded-full border border-line px-3 font-mono text-[12px] font-medium">
        <span className="truncate">{name ?? shortHex(account)}</span>
      </Link>
    );
  }
  return (
    <button type="button" onClick={doConnect} disabled={!has} title={has ? "Connect a wallet on Sepolia" : "No browser wallet found"} className="inline-flex h-9 items-center rounded-full bg-accent px-4 text-[13px] font-semibold text-accent-ink disabled:opacity-50">
      Connect
    </button>
  );
}
