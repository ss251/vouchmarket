"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const items = [
  { href: "/", label: "Market" },
  { href: "/safety", label: "Refusals" },
  { href: "/portfolio", label: "Portfolio" },
];

export function Nav({ label = "Main" }: { label?: string }) {
  const path = usePathname();
  return (
    <nav aria-label={label} className="vm-nav-links">
      {items.map((i) => {
        const active = i.href === "/" ? path === "/" || path.startsWith("/agents/") : path.startsWith(i.href);
        return (
          <Link key={i.href} href={i.href} aria-current={active ? "page" : undefined} className={active ? "vm-active" : undefined}>
            {i.label}
          </Link>
        );
      })}
    </nav>
  );
}
