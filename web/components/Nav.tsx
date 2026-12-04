"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const items = [
  { href: "/", label: "Market" },
  { href: "/safety", label: "Refusals" },
  { href: "/portfolio", label: "Portfolio" },
];

export function Nav() {
  const path = usePathname();
  return (
    <nav aria-label="Main" className="flex items-center gap-1">
      {items.map((i) => {
        const active = i.href === "/" ? path === "/" || path.startsWith("/agents") : path.startsWith(i.href);
        return (
          <Link key={i.href} href={i.href} aria-current={active ? "page" : undefined} className={`rounded-full px-3 py-1.5 text-[14px] font-medium transition-colors ${active ? "bg-surface-2 text-ink" : "text-muted hover:text-ink"}`}>
            {i.label}
          </Link>
        );
      })}
    </nav>
  );
}
