"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

export function LiveRefresh({ base, every = 15_000 }: { base: string; every?: number }) {
  const router = useRouter();
  useEffect(() => {
    let last = 0;
    const refresh = () => {
      if (Date.now() - last < 2000) return;
      last = Date.now();
      router.refresh();
    };
    const id = setInterval(refresh, every);
    let es: EventSource | null = null;
    if (base) {
      es = new EventSource(new URL("/v1/stream?types=trade,nav,ipo,agent,delisting,price", base));
      es.onmessage = refresh;
      for (const t of ["trade", "nav", "ipo", "agent", "delisting", "price", "approval", "reset"]) es.addEventListener(t, refresh);
    }
    return () => {
      clearInterval(id);
      es?.close();
    };
  }, [base, every, router]);
  return null;
}
