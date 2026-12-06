"use client";

import Link from "next/link";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { connect as connectWith, disconnect, getConnection, getConnectors, watchConnectors } from "@wagmi/core";
import { type Address, erc20Abi, formatEther, formatUnits } from "viem";
import { useBalance, useConfig, useConnection, useReadContract } from "wagmi";
import deployments from "../../deployments/sepolia.json";
import { shortHex } from "@/lib/format";
import { browserWallets, errorText, registerSheet, rememberDisconnect, settleSheet, switchToSepolia } from "@/lib/wallet-api";
import { REOWN_PROJECT_ID, loadAppKit, sepolia, walletConfig } from "@/lib/wagmi";
import "../app/vm-wallet.css";

const TUSDC = deployments.market.tUSDC as Address;
const row = "vm-wallet-row";
const arrow = <span className="vm-wallet-row-arrow" aria-hidden>→</span>;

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
  const [leaving, setLeaving] = useState(false);
  const shown = useRef(false);

  // The sheet leaves the way it came. Closing is immediate for everything that waits on it; only the picture stays, for
  // the length of the slide back, and not at all under reduced motion.
  useLayoutEffect(() => {
    if (open) {
      shown.current = true;
      setLeaving(false);
      return;
    }
    if (!shown.current) return;
    shown.current = false;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    setLeaving(true);
    const t = setTimeout(() => setLeaving(false), 170);
    return () => clearTimeout(t);
  }, [open]);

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

  if (!open && !leaving) return null;
  const account = address && opened.current === "account";
  return (
    <div className={`vm-live-backdrop${open ? "" : " vm-is-leaving"}`} inert={!open} onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div ref={panel} role="dialog" aria-modal="true" aria-labelledby="wallet-sheet-title" className="vm-live-sheet">
        <div className="vm-sheet-head">
          <div>
            <h2 id="wallet-sheet-title" className="vm-sheet-title">{account ? "Your wallet" : "Connect a wallet"}</h2>
            {account ? null : <p className="vm-sheet-sub">Every write is on Sepolia with test tokens.</p>}
          </div>
          <button type="button" onClick={close} className="vm-close-btn">Close</button>
        </div>
        {account ? (
          <AccountPanel address={address} onDone={close} />
        ) : (
          <>
            <div>
              <h3 className="vm-group-label">In this browser</h3>
              <div className="vm-wallet-list" data-wallet-list>
                {wallets.length === 0 ? <p className="vm-sheet-sub">No browser wallet found{REOWN_PROJECT_ID ? ". Use a phone wallet or your email below." : ". Install one and switch it to Sepolia."}</p> : null}
                {wallets.map((w) => (
                  <button key={w.id} type="button" className={row} disabled={!!connecting} onClick={() => pick(w)}>
                    <span className="vm-wallet-row-left">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <span className="vm-wallet-icon" aria-hidden>{w.icon ? <img src={w.icon} alt="" width={14} height={14} /> : null}</span>
                      <span className="vm-wallet-row-name">{w.name}</span>
                    </span>
                    {connecting === w.id ? <span className="vm-wallet-row-arrow">Check your wallet</span> : arrow}
                  </button>
                ))}
              </div>
            </div>
            {REOWN_PROJECT_ID ? <ReownEntries onError={setError} onHide={() => setOpen(false)} onModalClosed={() => {
              const c = getConnection(walletConfig());
              if (!c.address) settleSheet(new Error("You closed the wallet picker. Nothing was sent."));
              else if (c.chainId !== sepolia.id) switchToSepolia().catch((e) => settleSheet(new Error(errorText(e))));
            }} /> : null}
          </>
        )}
        {error ? <p className="vm-error-msg" role="alert">{error}</p> : null}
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
      <div>
        <h3 className="vm-group-label">Other ways in</h3>
        <div className="vm-wallet-list">
          <button type="button" className={row} disabled={!!loading} onClick={() => open("ConnectingWalletConnectBasic")}>
            <span className="vm-wallet-row-left">
              <span className="vm-wallet-icon" aria-hidden>
                <svg width="10" height="10" viewBox="0 0 10 10"><rect x="1" y="1" width="3" height="3" fill="#e9e7e9" /><rect x="6" y="1" width="3" height="3" fill="#e9e7e9" /><rect x="1" y="6" width="3" height="3" fill="#e9e7e9" /><rect x="6" y="6" width="3" height="3" fill="#b7ff50" /></svg>
              </span>
              <span className="vm-wallet-row-name">{loading === "ConnectingWalletConnectBasic" ? "Loading" : "Phone wallet or QR code"}</span>
            </span>
            {arrow}
          </button>
          <button type="button" className={row} disabled={!!loading} onClick={() => open("Connect")}>
            <span className="vm-wallet-row-left">
              <span className="vm-wallet-icon" aria-hidden>
                <svg width="10" height="10" viewBox="0 0 10 10"><circle cx="5" cy="5" r="3" fill="none" stroke="#e9e7e9" strokeWidth="1.2" /></svg>
              </span>
              <span className="vm-wallet-row-name">{loading === "Connect" ? "Loading" : "Email, Google, X, GitHub, Discord or Apple"}</span>
            </span>
            {arrow}
          </button>
        </div>
      </div>
      <p className="vm-sheet-note">Email and social wallets start empty on Sepolia. VouchMarket covers their gas, and once you&apos;re in, your wallet chip offers test USDC.</p>
    </>
  );
}

// The frame's Copy control beside the address.
function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="vm-copy-btn"
      aria-label="Copy address"
      onClick={() => navigator.clipboard?.writeText(text).then(() => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      }, () => {})}
    >
      {copied ? "Copied" : "Copy"}
    </button>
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
    <>
      <div className="vm-addr-bar">
        <span className="vm-addr-left vm-mono" title={address}>
          <span className="vm-chip-sphere" aria-hidden />
          <span>{shortHex(address)}</span>
        </span>
        <CopyButton text={address} />
      </div>
      {onSepolia ? null : (
        <>
          <p className="vm-error-msg" role="alert">{switching.error ?? "Your wallet is on another network. VouchMarket trades only on Sepolia."}</p>
          <button type="button" onClick={toSepolia} disabled={switching.busy} className={`vm-primary-btn ${switching.busy ? "vm-is-busy" : ""}`}>{switching.busy ? "Check your wallet" : "Switch to Sepolia"}</button>
        </>
      )}
      <div className="vm-balances-box">
        <div className={`vm-balance-row ${drip.kind === "done" ? "vm-flash" : ""}`}><span className="vm-balance-label">Test USDC</span><span className={`vm-balance-val vm-mono ${usdc.data ? "vm-val-lime" : ""}`}>{usdc.data === undefined ? "—" : Number(formatUnits(usdc.data, 6)).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span></div>
        <div className="vm-balance-row"><span className="vm-balance-label">Sepolia ETH</span><span className="vm-balance-val vm-mono">{eth.data === undefined ? "—" : Number(formatEther(eth.data.value)).toLocaleString("en-US", { minimumFractionDigits: 4, maximumFractionDigits: 5 })}</span></div>
      </div>
      {drip.kind === "done" ? <p className="vm-confirm-msg" role="status">{drip.text} {drip.hash ? <a className="vm-link-lime" href={`https://sepolia.etherscan.io/tx/${drip.hash}`} target="_blank" rel="noreferrer">{drip.hash.slice(0, 10)}…</a> : null}</p> : null}
      {faucet?.enabled ? (
        <button type="button" onClick={getUsdc} disabled={drip.kind === "busy"} className={`vm-primary-btn ${drip.kind === "busy" ? "vm-is-busy" : drip.kind === "done" ? "vm-is-quiet" : ""}`}>
          <span>{drip.kind === "busy" ? "Sending test USDC" : `Get ${faucet.amount ?? "1,000"} test USDC`}</span>
          {drip.kind === "busy" ? <span className="vm-btn-progress" aria-hidden /> : null}
        </button>
      ) : null}
      {drip.kind === "error" ? <p className="vm-error-msg" role="alert">{drip.text}</p> : null}
      <p className="vm-sheet-note">A new wallet starts empty. Bids need test USDC; VouchMarket covers the gas when your wallet takes a paymaster.</p>
      <div className="vm-sheet-links">
        <Link href={`/portfolio?address=${address}`} onClick={onDone} className="vm-link-lime">Your portfolio</Link>
        <button type="button" onClick={() => { rememberDisconnect(true); disconnect(walletConfig()); onDone(); }} className="vm-quiet-btn">Disconnect</button>
      </div>
    </>
  );
}
