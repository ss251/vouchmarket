"use client";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { type ReactNode, useEffect, useState, useSyncExternalStore } from "react";
import { WagmiProvider } from "wagmi";
import { resumeAuthorized } from "@/lib/wallet-api";
import { appKitNeededAtLoad, loadAppKit, subscribeWallet, walletConfig } from "@/lib/wagmi";
import { WalletSheet } from "./WalletSheet";

// A client-only provider: wagmi restores the session from its cookie in the browser after mount, so no page reads
// cookies() or headers() on the server and every page keeps its revalidate = 5.
export function WalletProvider({ children }: { children: ReactNode }) {
  const [queryClient] = useState(() => new QueryClient());
  const config = useSyncExternalStore(subscribeWallet, walletConfig, walletConfig);
  useEffect(() => {
    if (appKitNeededAtLoad()) loadAppKit();
    else resumeAuthorized();
  }, []);
  return (
    <WagmiProvider config={config} reconnectOnMount>
      <QueryClientProvider client={queryClient}>
        {children}
        <WalletSheet />
      </QueryClientProvider>
    </WagmiProvider>
  );
}
