"use client";

import { useRouter } from "next/navigation";
import type { ReactNode } from "react";

// A leaderboard row opens its agent wherever it is clicked; the name inside it is the real link.
export function BoardRow({ href, children }: { href: string; children: ReactNode }) {
  const router = useRouter();
  return (
    <tr
      className="vm-board-row"
      onClick={(e) => {
        if ((e.target as HTMLElement).closest("a")) return;
        if (e.metaKey || e.ctrlKey) window.open(href, "_blank", "noopener");
        else router.push(href);
      }}
    >
      {children}
    </tr>
  );
}
