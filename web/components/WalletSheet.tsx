"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { connect as connectWith, disconnect, getConnection, getConnectors, watchConnectors } from "@wagmi/core";
import { type Address, erc20Abi, formatEther, formatUnits } from "viem";
import { useBalance, useConfig, useConnection, useReadContract } from "wagmi";
import deployments from "../../deployments/sepolia.json";
import { shortHex } from "@/lib/format";
import { browserWallets, errorText, registerSheet, rememberDisconnect, settleSheet, switchToSepolia } from "@/lib/wallet-api";
import { REOWN_PROJECT_ID, loadAppKit, sepolia, walletConfig } from "@/lib/wagmi";

const TUSDC = deployments.market.tUSDC as Address;
const row = "flex h-12 w-full items-center gap-3 rounded-xl border border-line bg-bg px-3 text-left text-[14px] font-semibold hover:border-ink disabled:opacity-40";

type Wallet = { id: string; name: string; icon?: string; connector: ReturnType<typeof getConnectors>[number] };

function useBrowserWallets(): Wallet[] {
  const config = useConfig();
  const [list, setList] = useState<Wallet[]>([]);
  useEffect(() => {
    const read = () => setList(browserWallets(getConnectors(config)).map((c) => ({ id: c.uid, name: c.id === "injected" ? "Browser wallet" : c.name, icon: c.icon, connector: c })));
    read();
    return watchConnectors(config, { onChange: read });
  }, [config]);
  return list;
}

export function WalletSheet() {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [connecting, setConnecting] = useState<string | null>(null);
  const { address, chainId } = useConnection();
  const onSepolia = chainId === sepolia.id;
  const wallets = useBrowserWallets();
  const opened = useRef<"connect" | "account">("connect");
  const panel = useRef<HTMLDivElement>(null);

  useEffect(() => {
    registerSheet({
      open: () => {
        setError(null);
        opened.current = "connect";
        setOpen(true);
      },
      close: () => setOpen(false),
    });
    const showAccount = () => {
      setError(null);
      opened.current = "account";
      setOpen(true);
    };
    window.addEventListener("vm-wallet-account", showAccount);
    return () => {
      registerSheet(null);
      window.removeEventListener("vm-wallet-account", showAccount);
    };
  }, []);

  useEffect(() => {
    if (!address || !onSepolia) return;
    rememberDisconnect(false);
    settleSheet(address);
    if (opened.current === "connect") setOpen(false);
  }, [address, onSepolia]);

  useEffect(() => {
    if (!open) return;
    panel.current?.querySelector<HTMLElement>("button, a, input")?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  function close() {
    setOpen(false);
    setConnecting(null);
    if (!address) settleSheet(new Error("You closed the wallet picker. Nothing was sent."));
    else if (!onSepolia) settleSheet(new Error("Your wallet is still on another network, so nothing was sent. Connect again and approve the switch to Sepolia."));
  }

  async function pick(w: Wallet) {
    setError(null);
    setConnecting(w.id);
    try {
      if (getConnection(walletConfig()).connector?.uid !== w.connector.uid) await connectWith(walletConfig(), { connector: w.connector });
      await switchToSepolia();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setConnecting(null);
    }
  }

  if (!open) return null;
  const account = address && opened.current === "account";
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 sm:items-center" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div ref={panel} role="dialog" aria-modal="true" aria-labelledby="wallet-sheet-title" className="max-h-[90dvh] w-full overflow-y-auto rounded-t-2xl border border-line bg-surface p-5 sm:max-w-[400px] sm:rounded-2xl">
        <div className="flex items-start justify-between gap-4">
          <h2 id="wallet-sheet-title" className="text-[17px] font-semibold tracking-tight">{account ? "Your wallet" : "Connect a wallet"}</h2>
          <button type="button" onClick={close} className="h-8 rounded-full border border-line px-3 text-[13px] font-semibold">Close</button>
        </div>
        {account ? (
          <AccountPanel address={address} onDone={close} />
        ) : (
          <>
            <p className="mt-1 text-[13px] text-muted">Every write is on Sepolia with test tokens.</p>
            <h3 className="mt-4 text-[13px] font-medium">In this browser</h3>
            <div className="mt-2 space-y-2" data-wallet-list>
              {wallets.length === 0 ? <p className="text-[13px] text-muted">No browser wallet found{REOWN_PROJECT_ID ? ". Use a phone wallet or your email below." : ". Install one and switch it to Sepolia."}</p> : null}
              {wallets.map((w) => (
                <button key={w.id} type="button" className={row} disabled={!!connecting} onClick={() => pick(w)}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  {w.icon ? <img src={w.icon} alt="" width={24} height={24} className="h-6 w-6 rounded-md" /> : <span className="h-6 w-6 rounded-md bg-surface-2" />}
                  <span className="flex-1">{w.name}</span>
                  {connecting === w.id ? <span className="text-[12px] font-medium text-muted">Check your wallet</span> : null}
                </button>
              ))}
            </div>
            {REOWN_PROJECT_ID ? <ReownEntries onError={setError} onHide={() => setOpen(false)} onModalClosed={() => {
              const c = getConnection(walletConfig());
              if (!c.address) settleSheet(new Error("You closed the wallet picker. Nothing was sent."));
              else if (c.chainId !== sepolia.id) switchToSepolia().catch((e) => settleSheet(new Error(errorText(e))));
            }} /> : null}
          </>
        )}
        {error ? <p className="mt-3 rounded-xl bg-guard-bg px-3 py-2 text-[13px] text-guard" role="alert">{error}</p> : null}
      </div>
    </div>
  );
}

// Phone wallets over WalletConnect, and email or social sign-in, open AppKit's own modal in our colours.
function ReownEntries({ onHide, onModalClosed, onError }: { onHide: () => void; onModalClosed: () => void; onError: (m: string) => void }) {
  const [loading, setLoading] = useState<string | null>(null);
  useEffect(() => {
    loadAppKit();
  }, []);
  async function open(view: "ConnectingWalletConnectBasic" | "Connect") {
    setLoading(view);
    const kit = await loadAppKit();
    setLoading(null);
    if (!kit) return onError("Phone and email sign-in did not load. Check your connection and try again.");
    onHide();
    let seen = false;
    const stop = kit.subscribeState((st) => {
      if (st.open) seen = true;
      else if (seen) {
        stop();
        onModalClosed();
      }
    });
    kit.open({ view });
  }
  return (
    <>
      <h3 className="mt-4 text-[13px] font-medium">Other ways in</h3>
      <div className="mt-2 space-y-2">
        <button type="button" className={row} disabled={!!loading} onClick={() => open("ConnectingWalletConnectBasic")}>{loading === "ConnectingWalletConnectBasic" ? "Loading" : "Phone wallet or QR code"}</button>
        <button type="button" className={row} disabled={!!loading} onClick={() => open("Connect")}>{loading === "Connect" ? "Loading" : "Email, Google, X, GitHub, Discord or Apple"}</button>
      </div>
      <p className="mt-4 text-[12px] text-muted">Email and social wallets start empty on Sepolia. VouchMarket covers their gas, and once you&apos;re in, your wallet chip offers test USDC.</p>
    </>
  );
}

function AccountPanel({ address, onDone }: { address: Address; onDone: () => void }) {
  const onSepolia = useConnection().chainId === sepolia.id;
  const [switching, setSwitching] = useState<{ busy: boolean; error?: string }>({ busy: false });
  async function toSepolia() {
    setSwitching({ busy: true });
    try {
      await switchToSepolia();
      setSwitching({ busy: false });
    } catch (e) {
      setSwitching({ busy: false, error: errorText(e) });
    }
  }
  const eth = useBalance({ address, chainId: sepolia.id });
  const usdc = useReadContract({ address: TUSDC, abi: erc20Abi, functionName: "balanceOf", args: [address], chainId: sepolia.id });
  const [faucet, setFaucet] = useState<{ enabled: boolean; amount?: string } | null>(null);
  const [drip, setDrip] = useState<{ kind: "idle" | "busy" | "error" | "done"; text?: string; hash?: string }>({ kind: "idle" });
  useEffect(() => {
    fetch("/api/faucet").then((r) => (r.ok ? r.json() : null)).then(setFaucet).catch(() => setFaucet(null));
  }, []);
  async function getUsdc() {
    setDrip({ kind: "busy" });
    try {
      const res = await fetch("/api/faucet", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ address }) });
      const json = await res.json().catch(() => null);
      if (!res.ok) throw new Error(json?.error ?? `The faucet answered ${res.status}.`);
      setDrip({ kind: "done", text: `Sent ${json.amount} test USDC.`, hash: json.hash });
      usdc.refetch();
    } catch (e) {
      setDrip({ kind: "error", text: errorText(e) });
    }
  }
  return (
    <div className="mt-3">
      <p className="font-mono text-[13px]" title={address}>{shortHex(address)}</p>
      {onSepolia ? null : (
        <>
          <p className="mt-3 rounded-xl bg-guard-bg px-3 py-2 text-[13px] text-guard" role="alert">{switching.error ?? "Your wallet is on another network. VouchMarket trades only on Sepolia."}</p>
          <button type="button" onClick={toSepolia} disabled={switching.busy} className="mt-2 h-11 w-full rounded-full bg-accent text-[14px] font-semibold text-accent-ink disabled:opacity-40">{switching.busy ? "Check your wallet" : "Switch to Sepolia"}</button>
        </>
      )}
      <div className="mt-3 space-y-1.5 rounded-xl bg-surface-2 px-3 py-3 text-[14px]">
        <div className="flex justify-between"><span className="text-muted">Test USDC</span><span className="num font-medium">{usdc.data === undefined ? "—" : Number(formatUnits(usdc.data, 6)).toLocaleString("en-US", { maximumFractionDigits: 2 })}</span></div>
        <div className="flex justify-between"><span className="text-muted">Sepolia ETH</span><span className="num font-medium">{eth.data === undefined ? "—" : Number(formatEther(eth.data.value)).toLocaleString("en-US", { maximumFractionDigits: 5 })}</span></div>
      </div>
      {faucet?.enabled ? (
        <button type="button" onClick={getUsdc} disabled={drip.kind === "busy"} className="mt-3 h-11 w-full rounded-full bg-accent text-[14px] font-semibold text-accent-ink disabled:opacity-40">{drip.kind === "busy" ? "Sending test USDC" : `Get ${faucet.amount ?? "1,000"} test USDC`}</button>
      ) : null}
      {drip.kind === "done" ? <p className="mt-2 rounded-xl bg-up-bg px-3 py-2 text-[13px] text-up" role="status">{drip.text} {drip.hash ? <a className="num underline" href={`https://sepolia.etherscan.io/tx/${drip.hash}`} target="_blank" rel="noreferrer">{drip.hash.slice(0, 10)}…</a> : null}</p> : null}
      {drip.kind === "error" ? <p className="mt-2 rounded-xl bg-guard-bg px-3 py-2 text-[13px] text-guard" role="alert">{drip.text}</p> : null}
      <p className="mt-3 text-[12px] text-muted">A new wallet starts empty. Bids need test USDC; VouchMarket covers the gas when your wallet takes a paymaster.</p>
      <div className="mt-4 flex gap-2">
        <Link href={`/portfolio?address=${address}`} onClick={onDone} className="inline-flex h-10 flex-1 items-center justify-center rounded-full border border-line text-[14px] font-semibold">Your portfolio</Link>
        <button type="button" onClick={() => { rememberDisconnect(true); disconnect(walletConfig()); onDone(); }} className="h-10 flex-1 rounded-full border border-line text-[14px] font-semibold">Disconnect</button>
      </div>
    </div>
  );
}
