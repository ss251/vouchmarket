"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { useAccount } from "./Wallet";

export function AddressForm({ initial = "" }: { initial?: string }) {
  const router = useRouter();
  const [value, setValue] = useState(initial);
  const [account, doConnect, has] = useAccount();
  const ok = /^0x[0-9a-fA-F]{40}$/.test(value.trim());
  return (
    <div className="flex flex-col gap-2 sm:flex-row">
      <form
        className="flex flex-1 gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (ok) router.push(`/portfolio?address=${value.trim()}`);
        }}
      >
        <input value={value} onChange={(e) => setValue(e.target.value)} placeholder="0x… address" aria-label="Wallet address" className="num h-11 min-w-0 flex-1 rounded-full border border-line bg-surface px-4 font-mono text-[14px] outline-none focus:border-ink" />
        <button disabled={!ok} className="h-11 rounded-full border border-line px-4 text-[14px] font-semibold disabled:opacity-40">View</button>
      </form>
      <button
        type="button"
        disabled={!has}
        onClick={async () => {
          if (account) return router.push(`/portfolio?address=${account}`);
          await doConnect();
        }}
        className="h-11 rounded-full bg-accent px-5 text-[14px] font-semibold text-accent-ink disabled:opacity-40"
      >
        {account ? "Use my wallet" : "Connect wallet"}
      </button>
    </div>
  );
}
