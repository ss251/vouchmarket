"use client";

import { useEffect, useState } from "react";
import { timeAgo } from "@/lib/format";

export function TimeAgo({ iso, className = "" }: { iso: string; className?: string }) {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(id);
  }, []);
  return (
    <time dateTime={iso} title={new Date(iso).toUTCString()} className={className} suppressHydrationWarning>
      {now === null ? "" : timeAgo(iso, now)}
    </time>
  );
}
