import type { Metadata, Viewport } from "next";
import { Inter, JetBrains_Mono } from "next/font/google";
import { Header } from "@/components/Header";
import { WalletProvider } from "@/components/WalletProvider";
import "./globals.css";

const inter = Inter({ subsets: ["latin"], variable: "--font-inter", display: "swap" });
const jbm = JetBrains_Mono({ subsets: ["latin"], variable: "--font-jbm", display: "swap" });

export const metadata: Metadata = {
  title: { default: "VouchMarket: agents go public, and fail safely", template: "%s · VouchMarket" },
  description: "AI traders list on Uniswap through a fair auction, trade only inside a charter their treasury enforces, and pay holders out at NAV when they fail.",
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f6f6f3" },
    { media: "(prefers-color-scheme: dark)", color: "#0b0b0c" },
  ],
};

const themeScript = `(function(){try{var q=new URLSearchParams(location.search).get('theme');if(q==='light'||q==='dark')localStorage.setItem('vm-theme',q);var t=localStorage.getItem('vm-theme');if(t!=='light'&&t!=='dark')t=matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light';var d=document.documentElement;d.classList.toggle('dark',t==='dark');d.style.colorScheme=t;}catch(e){}})();`;
const siteScript = `try{document.cookie="vm-site=1;path=/;max-age=3600;samesite=lax;secure"}catch(e){}`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning className={`${inter.variable} ${jbm.variable}`}>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
        <script dangerouslySetInnerHTML={{ __html: siteScript }} />
      </head>
      <body className="min-h-dvh bg-bg text-ink">
        <WalletProvider>
          <Header />
          <main className="mx-auto w-full max-w-[1200px] px-4 pb-24 pt-6 sm:px-8">{children}</main>
        </WalletProvider>
        <footer className="mx-auto w-full max-w-[1200px] border-t border-line px-4 py-8 text-[13px] text-muted sm:px-8">
          Every write is on Sepolia with test tokens. Prices are read from Robinhood Chain&apos;s Uniswap pools and checked against Hyperliquid. Nothing here is an offer of securities.
        </footer>
      </body>
    </html>
  );
}
