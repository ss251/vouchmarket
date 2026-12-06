import type { History, HistoryPoint } from "@/lib/api-types";

// Test fixtures shaped like production on 6 Dec 2026. momentum listed at 14:40:36 UTC on 4 Dec, held its NAV at the
// IPO price, slid under its charter floor (1.084234) by 17:21 and was delisted at 17:22:24; the history API went on
// returning the closed pool's NAV with no share price. ai-bull is live: 300 points, every one priced.
const listedAt = Date.parse("2026-12-04T14:40:36Z");
const at = (seconds: number) => new Date(listedAt + seconds * 1000).toISOString().replace(".000Z", "Z");
const point = (seconds: number, nav: number, price: number | null, spy: number): HistoryPoint => ({
  time: at(seconds),
  navPerShareUsd: nav.toFixed(6),
  sharePriceUsd: price === null ? null : price.toFixed(6),
  spyIndex: spy.toFixed(6),
});

export const history = (range: History["range"], points: HistoryPoint[]): History => ({ range, points });

export const IPO_PRICE = 1.086407;
export const NAV_FLOOR = 1.084234;
export const DELISTED_AT = "2026-12-04T17:22:24Z";

export const traded = Array.from({ length: 42 }, (_, i) => point(i * 235, i < 30 ? IPO_PRICE : IPO_PRICE - ((i - 29) / 12) * 0.002179, 1.299999, 1.0835 + 0.002907 * Math.cos(i / 6)));
export const afterHalt = Array.from({ length: 258 }, (_, i) => point(9720 + i * 555, 1.08398, null, 1.0744 - (i % 7) * 0.0006));

export const momentum = {
  histories: { all: history("all", [...traded, ...afterHalt]), "7d": history("7d", [...traded, ...afterHalt]), "1d": history("1d", afterHalt.slice(-160)) },
  ipoPrice: IPO_PRICE,
  halted: true,
  tradingEndedAt: DELISTED_AT,
  navFloor: NAV_FLOOR,
};

const stepped = (i: number) => (i < 20 ? 1.17839 : i < 200 ? 1.280199 : i < 215 ? 1.3116 : 1.33693);
export const livePoints = Array.from({ length: 300 }, (_, i) => point(i * 572, 1.124999 + Math.sin(i / 23) * 0.012 + i * 0.00006, stepped(i), 1.124999 - i * 0.00003 + Math.cos(i / 17) * 0.004));

export const live = {
  histories: { all: history("all", livePoints), "1d": history("1d", livePoints.slice(-150)) },
  ipoPrice: 1.124999,
  halted: false,
};
