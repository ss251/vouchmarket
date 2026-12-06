"use client";

import { type ReactNode, useEffect, useRef } from "react";

// The rail of a two-column page. While it fits the window it pins under the header. A taller rail pinned by its top
// would keep its lower cards under the window's edge for most of the page, so it scrolls with the page until the
// bottom of its last card reaches the bottom of the window and is held there: every card passes through the window,
// and the two columns still end together. CSS cannot name the rail's height, so the offset is set here.
export function StickyRail({ label, children }: { label: string; children: ReactNode }) {
  const rail = useRef<HTMLElement>(null);
  useEffect(() => {
    const el = rail.current;
    if (!el) return;
    let underHeader = 0;
    const place = () => {
      el.style.removeProperty("--vm-rail-top");
      underHeader = parseFloat(getComputedStyle(el).top) || 0;
      el.style.setProperty("--vm-rail-top", `${Math.min(underHeader, window.innerHeight - el.offsetHeight - 24)}px`);
    };
    // A stop near the top of a held rail lies above the window, and the browser's own scroll to a focused element cannot
    // reach it, because the rail stays held while the page moves. The page goes to where that stop sits when the rail
    // is back in its own place.
    const reveal = (e: FocusEvent) => {
      const stop = e.target as HTMLElement;
      requestAnimationFrame(() => {
        if (document.activeElement !== stop || getComputedStyle(el).position !== "sticky") return;
        const box = stop.getBoundingClientRect();
        if (box.top >= underHeader && box.bottom <= window.innerHeight) return;
        const row = el.parentElement!;
        const home = row.getBoundingClientRect().top + window.scrollY + parseFloat(getComputedStyle(row).paddingTop);
        window.scrollTo({ top: home + box.top - el.getBoundingClientRect().top - underHeader - 12 });
      });
    };
    place();
    const resized = new ResizeObserver(place);
    resized.observe(el);
    window.addEventListener("resize", place);
    el.addEventListener("focusin", reveal);
    return () => {
      resized.disconnect();
      window.removeEventListener("resize", place);
      el.removeEventListener("focusin", reveal);
    };
  }, []);
  return <aside ref={rail} className="vm-rail-col" aria-label={label}>{children}</aside>;
}
