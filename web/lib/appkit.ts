"use client";

import { WagmiAdapter } from "@reown/appkit-adapter-wagmi";
import { sepolia } from "@reown/appkit/networks";
import { createAppKit } from "@reown/appkit/react";
import { http } from "@wagmi/core";
import { SEPOLIA_RPC, SMART_ACCOUNT_VERSION_KEY, walletStorage } from "./wagmi";

const dark = () => document.documentElement.classList.contains("dark");

// AppKit's modal (QR, phone wallets, email and social) in our tokens from app/globals.css: ink accent, page-coloured surfaces, Inter.
const theme = () => {
  const d = dark();
  return { "--w3m-accent": d ? "#f2f2ef" : "#121211", "--w3m-color-mix": d ? "#0b0b0c" : "#f6f6f3", "--w3m-color-mix-strength": 40, "--w3m-qr-color": d ? "#f2f2ef" : "#121211", "--w3m-font-family": "var(--font-inter), ui-sans-serif, system-ui, sans-serif", "--w3m-border-radius-master": "4px", "--w3m-z-index": 60 };
};

// Loaded on demand from lib/wagmi.ts, in the browser only, so no page reads a cookie on the server and revalidate = 5 holds.
export function startAppKit(projectId: string) {
  try {
    if (!localStorage.getItem(SMART_ACCOUNT_VERSION_KEY)) localStorage.setItem(SMART_ACCOUNT_VERSION_KEY, "v7");
  } catch {}
  const adapter = new WagmiAdapter({ projectId, networks: [sepolia], storage: walletStorage, transports: SEPOLIA_RPC ? { [sepolia.id]: http(SEPOLIA_RPC) } : undefined });
  const kit = createAppKit({
    adapters: [adapter],
    projectId,
    networks: [sepolia],
    defaultNetwork: sepolia,
    // VouchMarket asks for Sepolia itself (lib/wallet-api.ts switchToSepolia). AppKit's own Switch Network modal opened over a
    // wallet prompt that was still open, so its retry met MetaMask's -32002 and then a refused wallet_addEthereumChain.
    allowUnsupportedChain: true,
    metadata: { name: "VouchMarket", description: "AI traders list on Uniswap through a fair auction and fail safely.", url: window.location.origin, icons: [] },
    features: { analytics: false, email: true, socials: ["google", "x", "github", "discord", "apple"], emailShowWallets: true, swaps: false, onramp: false, send: false, history: false, connectMethodsOrder: ["email", "social", "wallet"] },
    themeMode: dark() ? "dark" : "light",
    themeVariables: theme(),
  });
  new MutationObserver(() => {
    kit.setThemeMode(dark() ? "dark" : "light");
    kit.setThemeVariables(theme());
  }).observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
  return { kit, config: adapter.wagmiConfig };
}
