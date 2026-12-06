"use client";

import { useEffect, useState } from "react";
import { fmtCountdown } from "@/lib/format";

// The server renders the time left as of the request, so the figure is there before the script runs and without it.
export function Countdown({ to, className = "", suffix = "" }: { to: string; className?: string; suffix?: string }) {
  const target = Date.parse(to);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  return (
    <time dateTime={to} className={`num ${className}`} suppressHydrationWarning>
      {fmtCountdown(target - now) + (target > now ? suffix : "")}
    </time>
  );
}
