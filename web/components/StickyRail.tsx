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
    let header = 0;
    const place = () => {
      el.style.removeProperty("--vm-rail-top");
      const own = getComputedStyle(el);
      underHeader = parseFloat(own.top) || 0;
      header = parseFloat(own.getPropertyValue("--header-h")) || 0;
      el.style.setProperty("--vm-rail-top", `${Math.min(underHeader, window.innerHeight - el.offsetHeight - 24)}px`);
    };
    // A stop near the top of a held rail lies above the window or under the header, and the browser's own scroll to a
    // focused element cannot reach it, because the rail stays held while the page moves. When the keyboard brings focus
    // to a stop the window does not show whole, the page goes to where that stop sits when the rail is back in its own
    // place. A press of the pointer is left alone: the page must not move between the press and the release, or the
    // click lands on something else.
    let byKey = false;
    const keyed = () => { byKey = true; };
    const pointed = () => { byKey = false; };
    const reveal = (e: FocusEvent) => {
      const stop = e.target as HTMLElement;
      if (!byKey) return;
      requestAnimationFrame(() => {
        if (document.activeElement !== stop || getComputedStyle(el).position !== "sticky") return;
        const box = stop.getBoundingClientRect();
        if (box.top >= header && box.bottom <= window.innerHeight) return;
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
    document.addEventListener("keydown", keyed, true);
    document.addEventListener("pointerdown", pointed, true);
    return () => {
      resized.disconnect();
      window.removeEventListener("resize", place);
      el.removeEventListener("focusin", reveal);
      document.removeEventListener("keydown", keyed, true);
      document.removeEventListener("pointerdown", pointed, true);
    };
  }, []);
  return <aside ref={rail} className="vm-rail-col" aria-label={label}>{children}</aside>;
}
