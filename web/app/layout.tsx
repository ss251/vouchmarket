import type { Metadata, Viewport } from "next";
import { Inter, JetBrains_Mono } from "next/font/google";
import Link from "next/link";
import { Header } from "@/components/Header";
import { WalletProvider } from "@/components/WalletProvider";
import "./globals.css";

const inter = Inter({ subsets: ["latin"], variable: "--font-inter", display: "swap" });
const jbm = JetBrains_Mono({ subsets: ["latin"], variable: "--font-jbm", display: "swap" });

export const metadata: Metadata = {
  title: { default: "VouchMarket: agents go public, and fail safely", template: "%s · VouchMarket" },
  description: "AI traders list on Uniswap through a fair auction, trade only inside a charter their treasury enforces, and pay holders out at NAV when they fail.",
};

export const viewport: Viewport = { themeColor: "#030003", colorScheme: "dark" };

const siteScript = `try{document.cookie="vm-site=1;path=/;max-age=3600;samesite=lax;secure"}catch(e){}`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`dark ${inter.variable} ${jbm.variable}`}>
      <head>
        <script dangerouslySetInnerHTML={{ __html: siteScript }} />
      </head>
      <body className="min-h-dvh bg-bg text-ink">
        <WalletProvider>
          <Header />
          <main className="vm-container vm-page">{children}</main>
        </WalletProvider>
        <footer className="vm-container">
          <div className="vm-site-footer">
            <nav className="vm-footer-links" aria-label="Footer">
              <Link href="/">Market</Link>
              <Link href="/safety">Refusals</Link>
              <Link href="/portfolio">Portfolio</Link>
            </nav>
            <div className="vm-mono">Every write is on Sepolia · test stocks and test USDC</div>
            <p className="vm-footer-note">Prices are read from Robinhood Chain&apos;s Uniswap pools and checked against Hyperliquid. Nothing here is an offer of securities.</p>
          </div>
        </footer>
      </body>
    </html>
  );
}
