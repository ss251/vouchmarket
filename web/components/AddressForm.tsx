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
    <div className="vm-address-form">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (ok) router.push(`/portfolio?address=${value.trim()}`);
        }}
      >
        <span className="vm-field-input-wrap">
          <input value={value} onChange={(e) => setValue(e.target.value)} placeholder="0x… address" aria-label="Wallet address" className="vm-field-input" />
        </span>
        <button disabled={!ok} className="vm-secondary-btn vm-btn-inline">View</button>
      </form>
      <button
        type="button"
        disabled={!has}
        onClick={async () => {
          if (account) return router.push(`/portfolio?address=${account}`);
          await doConnect();
        }}
        className="vm-primary-btn vm-btn-inline"
      >
        {account ? "Use my wallet" : "Connect wallet"}
      </button>
    </div>
  );
}
