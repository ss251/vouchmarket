"use client";

import { useEffect, useState } from "react";
import { fmtCountdown } from "@/lib/format";

export function Countdown({ to, className = "" }: { to: string; className?: string }) {
  const target = Date.parse(to);
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  return (
    <time dateTime={to} className={`num ${className}`} suppressHydrationWarning>
      {now === null ? " " : fmtCountdown(target - now)}
    </time>
  );
}
