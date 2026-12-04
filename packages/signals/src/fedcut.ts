export type Signal = {
  id: "polymarket-fed-cut";
  source: "polymarket";
  title: string;
  url: string;
  probability: number;
  change24h: number | null;
  time: string;
};

export type FetchLike = (url: string) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

export type ReadOptions = {
  fetch?: FetchLike;
  now?: Date;
  gammaUrl?: string;
  clobUrl?: string;
};

type GammaMarket = {
  question?: string;
  groupItemTitle?: string;
  outcomes?: string;
  outcomePrices?: string;
  oneDayPriceChange?: number | null;
  clobTokenIds?: string;
  active?: boolean;
  closed?: boolean;
};

export type GammaEvent = {
  slug: string;
  title: string;
  endDate?: string;
  active?: boolean;
  closed?: boolean;
  markets?: GammaMarket[];
};

export const GAMMA_URL = "https://gamma-api.polymarket.com";
export const CLOB_URL = "https://clob.polymarket.com";

const MONTHS = "january|february|march|april|may|june|july|august|september|october|november|december";
// One event per FOMC meeting is named "Fed Decision in <Month>?" and its slug is fed-decision-in-<month>, optionally followed by a numeric suffix or the year.
const MEETING_SLUG = new RegExp(`^fed-decision-in-(${MONTHS})(-\\d+)?$`);
const CUT_QUESTION = /\bdecrease\b.*\binterest rates\b|\bcut\b.*\brates?\b/i;

async function getJson(fetchFn: FetchLike, url: string): Promise<unknown> {
  const res = await fetchFn(url);
  if (!res.ok) throw new Error(`Polymarket answered ${res.status} for ${url.split("?")[0]}`);
  return res.json();
}

// The next meeting is the open event with a meeting slug whose end date is earliest and still ahead; once it closes, the next one takes its place.
export function pickMeetingEvent(events: GammaEvent[], now: Date): GammaEvent | null {
  const open = events.filter((e) => MEETING_SLUG.test(e.slug) && /^fed decision in/i.test(e.title) && e.active !== false && !e.closed && e.endDate && new Date(e.endDate) > now);
  open.sort((a, b) => new Date(a.endDate as string).getTime() - new Date(b.endDate as string).getTime());
  return open[0] ?? null;
}

export function cutMarkets(event: GammaEvent): GammaMarket[] {
  return (event.markets ?? []).filter((m) => !m.closed && CUT_QUESTION.test(m.question ?? "") && !/\bincrease\b/i.test(m.question ?? ""));
}

function yesPrice(market: GammaMarket): number {
  const outcomes = JSON.parse(market.outcomes ?? "[]") as string[];
  const prices = JSON.parse(market.outcomePrices ?? "[]") as string[];
  const price = Number(prices[outcomes.indexOf("Yes")]);
  if (!Number.isFinite(price)) throw new Error(`No Yes price for "${market.question}"`);
  return price;
}

function yesTokenId(market: GammaMarket): string | null {
  const outcomes = JSON.parse(market.outcomes ?? "[]") as string[];
  return (JSON.parse(market.clobTokenIds ?? "[]") as string[])[outcomes.indexOf("Yes")] ?? null;
}

// Gamma's own one-day change when every cut market has one; otherwise the CLOB price history of each market over the last day. Null when neither answers.
async function dayChange(markets: GammaMarket[], fetchFn: FetchLike, clobUrl: string): Promise<number | null> {
  let total = 0;
  for (const market of markets) {
    if (typeof market.oneDayPriceChange === "number") {
      total += market.oneDayPriceChange;
      continue;
    }
    const token = yesTokenId(market);
    if (!token) return null;
    try {
      const body = (await getJson(fetchFn, `${clobUrl}/prices-history?market=${token}&interval=1d&fidelity=60`)) as { history?: { t: number; p: number }[] };
      const first = body.history?.[0];
      if (!first) return null;
      total += yesPrice(market) - first.p;
    } catch {
      return null;
    }
  }
  return Math.round(total * 10_000) / 10_000;
}

// Probability that the Fed cuts at its next meeting: the sum of the Yes prices of the mutually exclusive "decrease" brackets (25 bps, 50+ bps) in Polymarket's Fed Decision event.
export async function readFedCut(options: ReadOptions = {}): Promise<Signal> {
  const fetchFn = options.fetch ?? ((url: string) => fetch(url, { signal: AbortSignal.timeout(10_000) }));
  const now = options.now ?? new Date();
  const gamma = options.gammaUrl ?? GAMMA_URL;
  const clob = options.clobUrl ?? CLOB_URL;

  const search = (await getJson(fetchFn, `${gamma}/public-search?q=${encodeURIComponent("fed decision")}&events_status=active&limit_per_type=20`)) as { events?: GammaEvent[] };
  const event = pickMeetingEvent(search.events ?? [], now);
  if (!event) throw new Error("No open Polymarket event named Fed Decision in <month> was found");
  const markets = cutMarkets(event);
  if (markets.length === 0) throw new Error(`The event ${event.slug} has no rate-cut market`);

  const meeting = markets.map((m) => /after the (\w+ \d{4}) meeting/.exec(m.question ?? "")?.[1]).find(Boolean);
  const probability = Math.round(markets.reduce((sum, m) => sum + yesPrice(m), 0) * 10_000) / 10_000;
  return {
    id: "polymarket-fed-cut",
    source: "polymarket",
    title: meeting ? `Fed decreases interest rates after the ${meeting} meeting?` : event.title,
    url: `https://polymarket.com/event/${event.slug}`,
    probability,
    change24h: await dayChange(markets, fetchFn, clob),
    time: now.toISOString(),
  };
}
