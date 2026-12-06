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
    const place = () => {
      el.style.removeProperty("--vm-rail-top");
      const underHeader = parseFloat(getComputedStyle(el).top) || 0;
      el.style.setProperty("--vm-rail-top", `${Math.min(underHeader, window.innerHeight - el.offsetHeight - 24)}px`);
    };
    place();
    const resized = new ResizeObserver(place);
    resized.observe(el);
    window.addEventListener("resize", place);
    return () => {
      resized.disconnect();
      window.removeEventListener("resize", place);
    };
  }, []);
  return <aside ref={rail} className="vm-rail-col" aria-label={label}>{children}</aside>;
}
