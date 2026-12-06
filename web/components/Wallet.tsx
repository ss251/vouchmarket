"use client";

import { useEffect, useState } from "react";
import { useConnection, useConnectors } from "wagmi";
import { primaryNames } from "@/lib/ens-live";
import { shortHex } from "@/lib/format";
import { browserWallets, connect } from "@/lib/wallet-api";
import { REOWN_PROJECT_ID } from "@/lib/wagmi";

export function useAccount(): [string | null, () => Promise<void>, boolean] {
  const { address } = useConnection();
  const connectors = useConnectors();
  const [has, setHas] = useState(false);
  useEffect(() => setHas(!!REOWN_PROJECT_ID || browserWallets(connectors).length > 0), [connectors]);
  return [address ?? null, async () => void (await connect().catch(() => null)), has];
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
      <button type="button" onClick={() => window.dispatchEvent(new Event("vm-wallet-account"))} title={account} aria-label={`Your wallet ${name ?? account}`} className="vm-wallet-btn vm-connected vm-mono min-w-0 max-w-[16rem]">
        <span className="vm-chip-sphere" aria-hidden />
        <span className="truncate">{name ?? shortHex(account)}</span>
      </button>
    );
  }
  return (
    <button type="button" onClick={doConnect} disabled={!has} title={has ? "Connect a wallet on Sepolia" : "No browser wallet found"} className="vm-wallet-btn disabled:opacity-50">
      Connect wallet
    </button>
  );
}
