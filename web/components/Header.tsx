import Link from "next/link";
import { api } from "@/lib/api";
import { Nav } from "./Nav";
import { ThemeToggle } from "./ThemeToggle";
import { WalletButton } from "./Wallet";

export async function Header() {
  const m = await api.market().catch(() => null);
  const open = m?.data.marketOpen ?? false;
  return (
    <header className="sticky top-0 z-30 border-b border-line bg-nav backdrop-blur-xl">
      <div className="mx-auto flex h-14 w-full max-w-[1200px] items-center gap-3 px-4 sm:px-8">
        <Link href="/" className="flex shrink-0 items-center gap-2 text-[16px] font-semibold tracking-tight">
          <svg width="22" height="22" viewBox="0 0 22 22" aria-hidden>
            <rect x="1" y="1" width="20" height="20" rx="6" fill="var(--ink)" />
            <path d="M6.5 11.2 9.6 14.3 15.5 7.7" stroke="var(--bg)" strokeWidth="2.2" fill="none" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          VouchMarket
        </Link>
        <div className="ml-4 hidden md:block"><Nav /></div>
        <div className="ml-auto flex min-w-0 items-center gap-2">
          <span className="hidden items-center gap-1.5 rounded-full border border-line px-2.5 py-1 text-[12px] text-muted sm:inline-flex" title="Every write is on Sepolia">
            <span className="h-1.5 w-1.5 rounded-full bg-up" /> Sepolia
          </span>
          <span className="hidden items-center gap-1.5 rounded-full border border-line px-2.5 py-1 text-[12px] text-muted lg:inline-flex" title="US equity market hours pick the charter's price band">
            US market {open ? "open" : "closed"}
          </span>
          <ThemeToggle />
          <WalletButton />
        </div>
      </div>
      <div className="mx-auto w-full max-w-[1200px] px-3 pb-2 md:hidden"><Nav /></div>
    </header>
  );
}
