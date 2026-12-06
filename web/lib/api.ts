import type { Agent, AgentSummary, Approval, AsOf, Bid, Envelope, History, Ipo, Market, MarketEvent, Portfolio, Price, Signal, Trade } from "./api-types";
import { fxAgents, fxApprovals, fxBids, fxEvents, fxHistory, fxIpos, fxMarket, fxPortfolio, fxPrices, fxSignals, fxTrades, toSummary } from "./fixtures";

export type Source = "live" | "demo";
export interface Loaded<T> { data: T; asOf: AsOf; source: Source }

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: Record<string, unknown>) {
    super(message);
  }
}

export function apiBase(): string {
  return process.env.VOUCH_API_URL ?? process.env.NEXT_PUBLIC_VOUCH_API_URL ?? "";
}

const label = (name: string) => name.replace(/\.vouchmarket\.eth$/, "");
const full = (name: string) => (name.endsWith(".eth") ? name : `${name}.vouchmarket.eth`);

function notFound(resource: string): never {
  throw new ApiError(404, "not_found", `No such ${resource}.`, { resource });
}

// Answers a GET path from the fixtures, in the same envelope the server uses.
export function fixtureGet(path: string, now = Date.now()): Envelope<unknown> {
  const url = new URL(path, "http://fixture");
  const p = url.pathname.replace(/^\/v1/, "").split("/").filter(Boolean);
  const q = url.searchParams;
  const asOf: AsOf = { block: 12270011, time: new Date(now).toISOString().replace(/\.\d{3}Z$/, "Z"), stale: false };
  const env = <T,>(data: T, nextCursor?: string | null): Envelope<T> => (nextCursor === undefined ? { data, asOf } : ({ data, asOf, nextCursor } as Envelope<T>));
  const agents = fxAgents(now);
  const byName = (n: string) => agents.find((a) => a.name === full(decodeURIComponent(n))) ?? notFound("agent");

  if (p[0] === "market") return env(fxMarket(now));
  if (p[0] === "agents" && p.length === 1) {
    const statuses = (q.get("status") ?? "scheduled,auction,ended,listed,delisting,redeemable,failed").split(",");
    const sort = q.get("sort") ?? "return";
    const key: Record<string, (a: AgentSummary) => number> = {
      return: (a) => a.returnPct ?? -Infinity,
      alpha: (a) => a.alphaPct ?? -Infinity,
      nav: (a) => Number(a.navUsd ?? -Infinity),
      premium: (a) => a.premiumPct ?? -Infinity,
      listed: (a) => (a.listedAt ? Date.parse(a.listedAt) : -Infinity),
    };
    const k = key[sort] ?? key.return;
    return env(agents.filter((a) => statuses.includes(a.status)).map(toSummary).sort((a, b) => k(b) - k(a)), null);
  }
  if (p[0] === "agents") {
    const a = byName(p[1]);
    if (p.length === 2) return env(a);
    if (p[2] === "holdings") return env({ cashUsd: a.nav?.cashUsd ?? "0", holdings: a.holdings });
    if (p[2] === "charter") return env(a.charter);
    if (p[2] === "ens") return env(a.ens);
    if (p[2] === "history") return env(fxHistory(now, a, (q.get("range") as History["range"]) ?? "1d"));
    if (p[2] === "delisting") return env(a.delisting ?? notFound("delisting"));
    if (p[2] === "trades") {
      const st = q.get("status")?.split(",");
      return env(fxTrades(now).filter((t) => t.agent === a.name && (!st || st.includes(t.status))), null);
    }
  }
  if (p[0] === "ipos" && p.length === 1) {
    const st = (q.get("status") ?? "scheduled,auction,ended").split(",");
    return env(fxIpos(now).filter((i) => st.includes(i.status)), null);
  }
  if (p[0] === "ipos") {
    const ipo = fxIpos(now).find((i) => i.agent === full(decodeURIComponent(p[1]))) ?? notFound("ipo");
    if (p.length === 2) return env(ipo);
    if (p[2] === "bids") {
      const bidder = q.get("bidder")?.toLowerCase();
      return env(fxBids(now).filter((b) => b.agent === ipo.agent && (!bidder || b.bidder.toLowerCase() === bidder)), null);
    }
  }
  if (p[0] === "delistings") return env(agents.filter((a) => a.delisting).map(toSummary), null);
  if (p[0] === "prices" && p.length === 1) return env(fxPrices(now));
  if (p[0] === "prices") return env(fxPrices(now).find((x) => x.symbol.toLowerCase() === p[1].toLowerCase()) ?? notFound("price"));
  if (p[0] === "signals") return env(fxSignals(now));
  if (p[0] === "approvals" && p.length === 1) {
    const approver = q.get("approver")?.toLowerCase();
    const agent = q.get("agent");
    const st = (q.get("status") ?? "pending").split(",");
    return env(fxApprovals(now).filter((x) => st.includes(x.status) && (!approver || x.approvers.some((a) => a.toLowerCase() === approver)) && (!agent || x.agent === full(agent))), null);
  }
  if (p[0] === "approvals") return env(fxApprovals(now).find((x) => x.id === p[1]) ?? notFound("approval"));
  if (p[0] === "portfolio") return env(fxPortfolio(decodeURIComponent(p[1]), now));
  if (p[0] === "events") {
    const types = q.get("types")?.split(",");
    const agent = q.get("agent");
    const after = Number(q.get("after") ?? 0);
    const limit = Math.min(200, Number(q.get("limit") ?? 50));
    const all = fxEvents(now).filter((e) => (!types || types.includes(e.type)) && (!agent || e.agent === full(agent)) && e.seq > after);
    const events = all.slice(-limit);
    return env({ events, last: events.at(-1)?.seq ?? after });
  }
  return notFound("route");
}

/** Headers for the server's own reads of the API (page renders, the paymaster's IPO list; never the /api/v1 proxy). VOUCH_API_KEY is server-only; it exempts these reads from the API's per-IP rate limit, which every visitor's page render would otherwise share through Vercel's outbound addresses. */
export function apiHeaders(): Record<string, string> {
  const key = process.env.VOUCH_API_KEY?.trim();
  return key ? { accept: "application/json", "x-vouch-web-key": key } : { accept: "application/json" };
}

async function get<T>(path: string, base = apiBase()): Promise<Loaded<T>> {
  if (base) {
    try {
      const res = await fetch(new URL(path, base), { cache: "no-store", headers: apiHeaders() });
      const body = await res.json();
      if (!res.ok) {
        const e = body?.error ?? {};
        throw new ApiError(res.status, e.code ?? "upstream_error", e.message ?? `HTTP ${res.status}`, e.details);
      }
      return { ...(body as Envelope<T>), source: "live" };
    } catch (err) {
      if (err instanceof ApiError && err.status < 500 && err.status !== 429) throw err;
    }
  }
  return { ...(fixtureGet(path) as Envelope<T>), source: "demo" };
}

export async function getOrNull<T>(load: Promise<Loaded<T>>): Promise<Loaded<T> | null> {
  try {
    return await load;
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) return null;
    throw err;
  }
}

export const api = {
  market: (base?: string) => get<Market>("/v1/market", base),
  agents: (q: { status?: string; sort?: string } = {}, base?: string) => get<AgentSummary[]>(`/v1/agents?${new URLSearchParams(q as Record<string, string>)}`, base),
  agent: (name: string, base?: string) => get<Agent>(`/v1/agents/${encodeURIComponent(label(name))}`, base),
  trades: (name: string, status?: string, base?: string) => get<Trade[]>(`/v1/agents/${encodeURIComponent(label(name))}/trades?limit=50${status ? `&status=${status}` : ""}`, base),
  history: (name: string, range: History["range"] = "1d", base?: string) => get<History>(`/v1/agents/${encodeURIComponent(label(name))}/history?range=${range}`, base),
  ipos: (status?: string, base?: string) => get<Ipo[]>(`/v1/ipos${status ? `?status=${status}` : ""}`, base),
  ipo: (name: string, base?: string) => get<Ipo>(`/v1/ipos/${encodeURIComponent(label(name))}`, base),
  bids: (name: string, bidder?: string, base?: string) => get<Bid[]>(`/v1/ipos/${encodeURIComponent(label(name))}/bids?limit=100${bidder ? `&bidder=${bidder}` : ""}`, base),
  delistings: (base?: string) => get<AgentSummary[]>("/v1/delistings", base),
  prices: (base?: string) => get<Price[]>("/v1/prices", base),
  signals: (base?: string) => get<Signal[]>("/v1/signals", base),
  approvals: (q: { approver?: string; agent?: string; status?: string } = {}, base?: string) => get<Approval[]>(`/v1/approvals?${new URLSearchParams(q as Record<string, string>)}`, base),
  portfolio: (address: string, base?: string) => get<Portfolio>(`/v1/portfolio/${encodeURIComponent(address)}`, base),
  events: (q: { types?: string; agent?: string; limit?: string } = {}, base?: string) => get<{ events: MarketEvent[]; last: number }>(`/v1/events?${new URLSearchParams(q as Record<string, string>)}`, base),
};

export { label as agentLabel, full as agentName };
