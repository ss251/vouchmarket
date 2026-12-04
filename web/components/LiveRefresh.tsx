"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import type { MarketEvent } from "@/lib/api-types";

const POLL_MS = 5000;
const MIN_REFRESH_GAP_MS = 1500;
const FAILURES_BEFORE_POLLING = 2;

type Mode = "connecting" | "stream" | "polling";

export function LiveRefresh({ base, types, agent }: { base: string; types: string; agent?: string }) {
  const router = useRouter();
  const [mode, setMode] = useState<Mode>("connecting");
  const routerRef = useRef(router);
  routerRef.current = router;

  useEffect(() => {
    if (!base) return;
    let closed = false;
    let last = 0;
    let lastRefresh = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let poller: ReturnType<typeof setTimeout> | undefined;
    let es: EventSource | null = null;

    const refresh = () => {
      if (timer) return;
      timer = setTimeout(() => {
        timer = undefined;
        lastRefresh = Date.now();
        routerRef.current.refresh();
      }, Math.max(0, lastRefresh + MIN_REFRESH_GAP_MS - Date.now()));
    };
    const query = (extra: Record<string, string>) => {
      const q = new URLSearchParams({ types, ...extra });
      if (agent) q.set("agent", agent);
      return q;
    };

    const poll = async () => {
      if (closed) return;
      try {
        const q = query(last ? { after: String(last), limit: "200" } : { limit: "1" });
        const res = await fetch(new URL(`/v1/events?${q}`, base), { cache: "no-store" });
        if (res.ok) {
          const { data } = (await res.json()) as { data: { events: MarketEvent[]; last: number } };
          if (last && (data.events.length || data.last < last)) refresh();
          last = data.events.at(-1)?.seq ?? data.last;
        }
      } catch {}
      if (!closed) poller = setTimeout(poll, POLL_MS);
    };

    const startPolling = () => {
      es?.close();
      es = null;
      setMode("polling");
      poll();
    };

    if (typeof EventSource === "undefined") {
      startPolling();
    } else {
      let failures = 0;
      es = new EventSource(new URL(`/v1/stream?${query({})}`, base));
      es.onopen = () => {
        failures = 0;
        setMode("stream");
      };
      es.onerror = () => {
        failures += 1;
        if (es?.readyState === EventSource.CLOSED || failures >= FAILURES_BEFORE_POLLING) startPolling();
        else setMode("connecting");
      };
      const onEvent = (e: MessageEvent) => {
        const seq = Number(e.lastEventId);
        if (seq > last) last = seq;
        refresh();
      };
      for (const t of [...types.split(","), "reset"]) es.addEventListener(t, onEvent);
    }

    return () => {
      closed = true;
      es?.close();
      clearTimeout(timer);
      clearTimeout(poller);
    };
  }, [base, types, agent]);

  if (!base) return null;
  const text = mode === "stream" ? "Live" : mode === "polling" ? "Live, checked every 5 s" : "Connecting";
  return (
    <div role="status" data-live={mode} className="fixed bottom-4 right-4 z-30 hidden items-center gap-2 rounded-full border border-line bg-surface px-3 py-1.5 text-[12px] font-medium text-muted shadow-sm sm:inline-flex">
      <span className={`h-1.5 w-1.5 rounded-full ${mode === "connecting" ? "bg-muted" : "bg-up"}`} aria-hidden />
      {text}
    </div>
  );
}
