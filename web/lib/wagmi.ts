import { type Config, cookieStorage, createConfig, createStorage, http, injected, reconnect } from "@wagmi/core";
import { sepolia } from "viem/chains";

/** Reown project id. Unset, the dashboard runs on wagmi alone and lists the browser wallets it discovers. */
export const REOWN_PROJECT_ID = process.env.NEXT_PUBLIC_REOWN_PROJECT_ID?.trim() ?? "";

export const SEPOLIA_RPC = process.env.NEXT_PUBLIC_SEPOLIA_RPC?.trim() || undefined;
export const STORAGE_KEY = "vm-wallet";
export const walletStorage = createStorage({ storage: cookieStorage, key: STORAGE_KEY });

// Reown's default email and social account (Safe 1.4.1 on EntryPoint v0.6) rewrites callGasLimit after the paymaster
// signs (reown-com/appkit#5559), which voids sponsorship. Its v7 account (Safe7579 on EntryPoint v0.7) does not. AppKit
// reads this key when it opens its wallet iframe and passes it on as smartAccountVersion.
export const SMART_ACCOUNT_VERSION_KEY = "@appkit-wallet/dapp_smart_account_version";

// Connectors only AppKit provides. A session that last used one of them needs AppKit at load to come back.
const APPKIT_CONNECTORS = ["walletConnect", "AUTH", "baseAccount", "coinbaseWalletSDK"];

export type AppKitHandle = { open: (o: { view: "ConnectingWalletConnectBasic" | "Connect" }) => Promise<unknown>; subscribeState: (cb: (s: { open: boolean }) => void) => () => void };

let active: Config | null = null;
let appkit: Promise<AppKitHandle | null> | null = null;
const listeners = new Set<() => void>();

// The wagmi config every hook and action reads. It starts as plain wagmi with EIP-6963 discovery, which is small and
// enough for every browser wallet; AppKit's wagmi adapter replaces it only when someone needs a phone wallet, email
// or social sign-in, or comes back to a session that used one, so its WalletConnect bundle stays off first load.
export function walletConfig(): Config {
  active ??= createConfig({ chains: [sepolia], connectors: [injected()], transports: { [sepolia.id]: http(SEPOLIA_RPC) }, ssr: true, storage: walletStorage });
  return active;
}

export function subscribeWallet(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function appKitNeededAtLoad(): boolean {
  if (!REOWN_PROJECT_ID || typeof document === "undefined") return false;
  const m = document.cookie.match(new RegExp(`(?:^|; )${STORAGE_KEY}\\.recentConnectorId=([^;]*)`));
  if (!m) return false;
  try {
    return APPKIT_CONNECTORS.includes(JSON.parse(decodeURIComponent(m[1]!)));
  } catch {
    return false;
  }
}

export function loadAppKit(): Promise<AppKitHandle | null> {
  if (!REOWN_PROJECT_ID || typeof window === "undefined") return Promise.resolve(null);
  appkit ??= import("./appkit")
    .then(async ({ startAppKit }) => {
      const { kit, config } = startAppKit(REOWN_PROJECT_ID);
      active = config;
      listeners.forEach((fn) => fn());
      await reconnect(config).catch(() => {});
      return kit as AppKitHandle;
    })
    .catch(() => {
      appkit = null;
      return null;
    });
  return appkit;
}

export { sepolia };
