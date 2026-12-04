import type { Settings } from "./config.ts";

export type MarketState = { open: boolean; bandBps: number; reason: "open" | "before-open" | "after-close" | "weekend" | "holiday" };

const formatterCache = new Map<string, Intl.DateTimeFormat>();

function newYork(date: Date, timeZone: string) {
  let f = formatterCache.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", weekday: "short" });
    formatterCache.set(timeZone, f);
  }
  const parts = Object.fromEntries(f.formatToParts(date).map((p) => [p.type, p.value]));
  return { day: `${parts.year}-${parts.month}-${parts.day}`, minutes: Number(parts.hour) * 60 + Number(parts.minute), weekday: parts.weekday as string };
}

function toMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(":").map(Number) as [number, number];
  return h * 60 + m;
}

// NYSE regular session: weekdays 09:30-16:00 New York time, closed on listed holidays, 13:00 close on listed early-close days.
export function marketState(at: Date, settings: Settings): MarketState {
  const { market, bandBps } = settings;
  const ny = newYork(at, market.timeZone);
  const closed = (reason: MarketState["reason"]): MarketState => ({ open: false, bandBps: bandBps.closed, reason });
  if (ny.weekday === "Sat" || ny.weekday === "Sun") return closed("weekend");
  if (market.holidays.includes(ny.day)) return closed("holiday");
  const closeAt = toMinutes(market.earlyCloseDays.includes(ny.day) ? market.earlyClose : market.close);
  if (ny.minutes < toMinutes(market.open)) return closed("before-open");
  if (ny.minutes >= closeAt) return closed("after-close");
  return { open: true, bandBps: bandBps.open, reason: "open" };
}
