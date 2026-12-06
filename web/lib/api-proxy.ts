// The static motion pages' reads (/motion/directed, /motion/tape), served same-origin so Vercel's edge answers a
// room of visitors from one cached copy.
// The API limits each client IP (20 a second, burst 60) and every visitor behind this proxy shares Vercel's egress IP,
// so only the read paths those pages use pass, only successes are cached, and identical reads share one upstream fetch.
// It sends no VOUCH_API_KEY: it passes on any visitor's read, so that key would let every client past the limit.
import { apiBase } from "./api";

export const DIRECT_API = "https://vouch-api-production-3bd738b5.up.railway.app";
// Every figure stays live, at most 10 s old counting every cache on the path. Here an instance's shared read
// (SHARE_MS), the edge's fresh copy (EDGE_FRESH_S) and its stale one while it revalidates (EDGE_STALE_S) add up to 5 s;
// the pages' own caches take the other 5 (EDGE_MS and the caches beside it in public/motion's live.js).
export const SHARE_MS = 1_000;
export const EDGE_FRESH_S = 2;
export const EDGE_STALE_S = 2;
export const CACHED = `public, max-age=0, s-maxage=${EDGE_FRESH_S}, stale-while-revalidate=${EDGE_STALE_S}`;
export const UNCACHED = "no-store";

const NAME = "[A-Za-z0-9._-]+";
const READS = [
  new RegExp("^agents$"),
  new RegExp("^ipos$"),
  new RegExp("^events$"),
  new RegExp(`^agents/${NAME}/(trades|charter|holdings|history|ens|avatar\\.svg)$`),
];

export const upstreamBase = () => (apiBase() || DIRECT_API).replace(/\/+$/, "") + "/v1";

// The upstream URL for an allowed read, or null for anything else.
export function upstreamUrl(segments: string[], search: string, base = upstreamBase()): string | null {
  const path = segments.join("/");
  if (segments.some((s) => s === "." || s === "..") || !READS.some((r) => r.test(path))) return null;
  return `${base}/${path}${search}`;
}

interface Read { status: number; type: string | null; retryAfter: string | null; body: ArrayBuffer }
type Fetch = (url: string, init: RequestInit) => Promise<Response>;

const fresh = new Map<string, { at: number; read: Promise<Read> }>();

async function fetchRead(url: string, fetcher: Fetch): Promise<Read> {
  const res = await fetcher(url, { headers: { accept: "application/json" }, cache: "no-store" });
  return { status: res.status, type: res.headers.get("content-type"), retryAfter: res.headers.get("retry-after"), body: await res.arrayBuffer() };
}

function shared(url: string, fetcher: Fetch, now: number): Promise<Read> {
  const hit = fresh.get(url);
  if (hit && now - hit.at < SHARE_MS) return hit.read;
  const read = fetchRead(url, fetcher);
  fresh.set(url, { at: now, read });
  read.then((r) => r.status !== 200 && fresh.get(url)?.read === read && fresh.delete(url), () => fresh.get(url)?.read === read && fresh.delete(url));
  if (fresh.size > 500) for (const [k, v] of fresh) if (now - v.at >= SHARE_MS) fresh.delete(k);
  return read;
}

export async function proxyRead(segments: string[], search: string, { fetcher = fetch as Fetch, now = Date.now(), base = upstreamBase() } = {}): Promise<Response> {
  const url = upstreamUrl(segments, search, base);
  if (!url) return Response.json({ error: { code: "not_found", message: "This path is not one of the proxied reads." } }, { status: 404, headers: { "cache-control": UNCACHED } });
  let read: Read;
  try {
    read = await shared(url, fetcher, now);
  } catch {
    return Response.json({ error: { code: "upstream_unreachable", message: "The VouchMarket API did not answer." } }, { status: 502, headers: { "cache-control": UNCACHED } });
  }
  const headers = new Headers({ "cache-control": read.status === 200 ? CACHED : UNCACHED });
  if (read.type) headers.set("content-type", read.type);
  if (read.retryAfter && read.status !== 200) headers.set("retry-after", read.retryAfter);
  return new Response(read.body.slice(0), { status: read.status, headers });
}

export function resetProxyCache() {
  fresh.clear();
}
