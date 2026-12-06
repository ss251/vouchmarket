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

// On a full page load, a figure marked data-count counts up to its server-rendered value once (never under reduced motion).
// It runs from the head so the count starts before the figure is first painted; React hydrates around it.
const countScript = `(function(){try{if(matchMedia("(prefers-reduced-motion: reduce)").matches)return;var seen=new WeakSet(),els=[],t0=0,fmt={};function put(e,k){var d=Number(e.dataset.digits||0);(fmt[d]||(fmt[d]=new Intl.NumberFormat("en-US",{minimumFractionDigits:d,maximumFractionDigits:d})));var v=Number(e.dataset.count)*k;e.textContent=fmt[d].format(d?v:Math.round(v))+(e.dataset.suffix||"")}function ease(now){var t=Math.min(1,(now-t0)/560);return 1-Math.pow(1-t,3)}function tick(now){var k=ease(now);for(var i=0;i<els.length;i++)put(els[i],k);if(k<1)requestAnimationFrame(tick)}var mo=new MutationObserver(function(){var f=document.querySelectorAll("[data-count]");for(var i=0;i<f.length;i++){if(seen.has(f[i]))continue;seen.add(f[i]);els.push(f[i]);if(!t0){t0=performance.now();requestAnimationFrame(tick)}put(f[i],ease(performance.now()))}});mo.observe(document.documentElement,{childList:true,subtree:true});addEventListener("DOMContentLoaded",function(){mo.disconnect()})}catch(e){}})();`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`dark ${inter.variable} ${jbm.variable}`}>
      <head>
        <script dangerouslySetInnerHTML={{ __html: siteScript }} />
        <script dangerouslySetInnerHTML={{ __html: countScript }} />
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
              <Link href="/agents">For agents</Link>
            </nav>
            <div className="vm-mono">Every write is on Sepolia · test stocks and test USDC</div>
            <p className="vm-footer-note">Prices are read from Robinhood Chain&apos;s Uniswap pools and checked against Hyperliquid. Nothing here is an offer of securities.</p>
          </div>
        </footer>
      </body>
    </html>
  );
}
