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
    // focused element cannot reach it, because the rail stays held while the page moves. When a Tab press brings focus
    // to a stop the window does not show whole, the page goes to where that stop sits when the rail is back in its own
    // place. Nothing else moves the page. A press of the pointer must not, or the release lands on something else. The
    // window coming back to the front must not either: the browser then hands the focus to the same stop again, and
    // the reader may have scrolled away from it.
    let byTab = false;
    const keyed = (e: KeyboardEvent) => { byTab = e.key === "Tab"; };
    const idle = () => { byTab = false; };
    const reveal = (e: FocusEvent) => {
      if (!byTab) return;
      byTab = false;
      const stop = e.target as HTMLElement;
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
    document.addEventListener("pointerdown", idle, true);
    window.addEventListener("blur", idle);
    return () => {
      resized.disconnect();
      window.removeEventListener("resize", place);
      el.removeEventListener("focusin", reveal);
      document.removeEventListener("keydown", keyed, true);
      document.removeEventListener("pointerdown", idle, true);
      window.removeEventListener("blur", idle);
    };
  }, []);
  return <aside ref={rail} className="vm-rail-col" aria-label={label}>{children}</aside>;
}
