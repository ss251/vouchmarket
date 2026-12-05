"use client";

import { IconMoon, IconSun } from "./Icons";

export function ThemeToggle() {
  const toggle = () => {
    const d = document.documentElement;
    const next = d.classList.contains("dark") ? "light" : "dark";
    d.classList.toggle("dark", next === "dark");
    d.style.colorScheme = next;
    localStorage.setItem("vm-theme", next);
  };
  return (
    <button type="button" onClick={toggle} aria-label="Switch light or dark" className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-line text-muted hover:text-ink">
      <IconSun className="hidden h-4 w-4 dark:block" />
      <IconMoon className="h-4 w-4 dark:hidden" />
    </button>
  );
}
