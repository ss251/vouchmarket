import Link from "next/link";
import { Nav } from "./Nav";
import { WalletButton } from "./Wallet";

// The same header as the landing scene (public/motion/directed), so the site reads as one product.
export function Header() {
  return (
    <div className="vm-header-wrap">
      <header className="vm-site-header">
        <Link href="/" className="vm-brand">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <rect x="2" y="2" width="9" height="9" fill="#e9e7e9" />
            <rect x="13" y="2" width="9" height="9" fill="none" stroke="#e9e7e9" strokeWidth="1.5" />
            <rect x="2" y="13" width="9" height="9" fill="none" stroke="#e9e7e9" strokeWidth="1.5" />
            <rect x="13" y="13" width="9" height="9" fill="#b7ff50" />
          </svg>
          <span>VouchMarket</span>
        </Link>
        <Nav />
        <WalletButton />
      </header>
      <div className="vm-nav-phone"><Nav label="Main, phone" /></div>
    </div>
  );
}
