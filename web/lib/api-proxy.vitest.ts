import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CACHED, DIRECT_API, SHARE_MS, UNCACHED, proxyRead, resetProxyCache, upstreamUrl } from "./api-proxy";

const BASE = "https://api.test/v1";
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", ...headers } });
const read = (path: string, search = "", fetcher = vi.fn(async () => json({ data: [] })), now = 1_000) =>
  proxyRead(path.split("/"), search, { fetcher, now, base: BASE });

beforeEach(() => resetProxyCache());

describe("upstreamUrl", () => {
  it("passes the reads the motion pages make, with their query", () => {
    for (const [path, search] of [
      ["agents", "?status=listed"],
      ["agents", "?status=delisting,redeemable,closed"],
      ["ipos", "?status=listed"],
      ["events", "?after=0&types=delisting&limit=200"],
      ["events", "?types=delisting&agent=momentum.vouchmarket.eth&limit=200"],
      ["agents/ai-bull.vouchmarket.eth/trades", "?limit=50"],
      ["agents/ai-bull.vouchmarket.eth/charter", ""],
      ["agents/ai-bull/holdings", ""],
      ["agents/ai-bull/history", "?range=1d"],
      ["agents/ai-bull/ens", ""],
      ["agents/ai-bull.vouchmarket.eth/avatar.svg", ""],
    ]) expect(upstreamUrl(path.split("/"), search, BASE)).toBe(`${BASE}/${path}${search}`);
  });

  it("refuses the stream, writes and every path the page does not read", () => {
    for (const path of ["stream", "market", "prices", "portfolio/0xabc", "agents/ai-bull", "agents/ai-bull/trades/1", "permissions/config", "agents/../market", "agents/ai bull/charter", "faucet", ""]) {
      expect(upstreamUrl(path.split("/"), "", BASE), path).toBeNull();
    }
  });
});

describe("proxyRead", () => {
  it("answers an allowed read with the upstream body, status, type and the edge cache header", async () => {
    const fetcher = vi.fn(async () => json({ data: [{ name: "ai-bull.vouchmarket.eth" }] }));
    const res = await read("agents", "?status=listed", fetcher);
    expect(fetcher).toHaveBeenCalledWith(`${BASE}/agents?status=listed`, expect.objectContaining({ cache: "no-store" }));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe(CACHED);
    expect(CACHED).toBe("public, max-age=0, s-maxage=2, stale-while-revalidate=2");
    expect(res.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(await res.json()).toEqual({ data: [{ name: "ai-bull.vouchmarket.eth" }] });
  });

  it("passes an avatar's SVG through with its own content type", async () => {
    const fetcher = vi.fn(async () => new Response("<svg/>", { headers: { "content-type": "image/svg+xml" } }));
    const res = await read("agents/ai-bull.vouchmarket.eth/avatar.svg", "", fetcher);
    expect(res.headers.get("content-type")).toBe("image/svg+xml");
    expect(await res.text()).toBe("<svg/>");
  });

  it("answers 404 without calling upstream for a path off the allowlist", async () => {
    const fetcher = vi.fn(async () => json({}));
    const res = await read("stream", "?types=nav", fetcher);
    expect(res.status).toBe(404);
    expect(res.headers.get("cache-control")).toBe(UNCACHED);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("passes an upstream error through with its status and never caches it", async () => {
    const fetcher = vi.fn(async () => json({ error: { code: "not_found" } }, 404));
    const res = await read("agents/nobody/charter", "", fetcher);
    expect(res.status).toBe(404);
    expect(res.headers.get("cache-control")).toBe(UNCACHED);
    expect(await res.json()).toEqual({ error: { code: "not_found" } });
    await read("agents/nobody/charter", "", fetcher);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("passes a 429 through with its Retry-After, uncached", async () => {
    const res = await read("ipos", "", vi.fn(async () => json({ error: { code: "rate_limited" } }, 429, { "retry-after": "2" })));
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("2");
    expect(res.headers.get("cache-control")).toBe(UNCACHED);
  });

  it("answers 502, uncached, when upstream cannot be reached", async () => {
    const res = await read("ipos", "", vi.fn(async () => { throw new TypeError("fetch failed"); }));
    expect(res.status).toBe(502);
    expect(res.headers.get("cache-control")).toBe(UNCACHED);
  });

  it("shares one upstream fetch among identical reads for one second, and only for that URL", async () => {
    const fetcher = vi.fn(async () => json({ data: [] }));
    const loads = await Promise.all(Array.from({ length: 30 }, () => read("agents", "?status=listed", fetcher, 1_000)));
    expect(loads.every((r) => r.status === 200)).toBe(true);
    expect(new Set(await Promise.all(loads.map((r) => r.text())))).toEqual(new Set(['{"data":[]}']));
    expect(fetcher).toHaveBeenCalledTimes(1);
    await read("agents", "?status=listed", fetcher, 1_999);
    expect(fetcher).toHaveBeenCalledTimes(1);
    await read("agents", "?status=closed", fetcher, 1_999);
    expect(fetcher).toHaveBeenCalledTimes(2);
    await read("agents", "?status=listed", fetcher, 2_000);
    expect(fetcher).toHaveBeenCalledTimes(3);
  });
});

describe("the motion pages behind the proxy", () => {
  const root = path.resolve(import.meta.dirname, "..");
  const file = (f: string) => readFileSync(path.join(root, "public/motion", f), "utf8");

  it("read through /api/v1 and keep the stream on the API itself", () => {
    for (const page of ["directed/index.html", "tape/index.html"]) {
      const html = file(page);
      expect(html, page).toContain('<meta name="vouch-api" content="/api/v1">');
      expect(html, page).toContain(`<meta name="vouch-stream" content="${DIRECT_API}/v1">`);
    }
    for (const live of ["directed/live.js", "lib/live.js"]) {
      const js = file(live);
      expect(js, live).toContain('export const STREAM = (meta("vouch-stream") || DEFAULT_API)');
      expect(js, live).toContain('new EventSource(STREAM + "/stream?types="');
      expect(js, live).not.toContain('new EventSource(API');
    }
  });

  it("allow every read path those pages request", () => {
    const src = ["directed/live.js", "directed/data.js", "directed/motion.js", "lib/live.js", "tape/motion.js"].map(file).join("\n");
    const top = [...src.matchAll(/get\("\/([a-z]+)[?"]/g)].map((m) => m[1]!);
    const perAgent = [...src.matchAll(/get\("\/agents\/" \+ [\w.?]+ \+ "\/([a-z.]+)/g)].map((m) => m[1]!);
    expect(top.length).toBeGreaterThan(5);
    expect(perAgent.length).toBeGreaterThan(5);
    for (const p of new Set(top)) expect(upstreamUrl([p], "", BASE), p).not.toBeNull();
    for (const p of new Set(perAgent)) expect(upstreamUrl(["agents", "ai-bull.vouchmarket.eth", p], "", BASE), p).not.toBeNull();
    expect(upstreamUrl(["agents", "ai-bull.vouchmarket.eth", "avatar.svg"], "", BASE)).not.toBeNull();
  });
});

describe("every figure stays live: nothing a page shows is older than 10 s", () => {
  const root = path.resolve(import.meta.dirname, "..");
  const file = (f: string) => readFileSync(path.join(root, "public/motion", f), "utf8");
  const seconds = (directive: string) => Number(new RegExp(`(?:^|,\\s*)${directive}=(\\d+)`).exec(CACHED)?.[1] ?? NaN);
  const edgeMs = () => SHARE_MS + (seconds("s-maxage") + seconds("stale-while-revalidate")) * 1000;
  // The value of a numeric constant in a page module, e.g. "5 * 1000" or "EDGE_MS + 1000".
  const constant = (src: string, name: string, known: Record<string, number> = {}): number => {
    const m = new RegExp(`const ${name} = ([^;]+);`).exec(src);
    if (!m) throw new Error(`no ${name}`);
    const expr = m[1]!.replace(/[A-Z_]{3,}/g, (k) => String(known[k] ?? constant(src, k, known))).replace(/_/g, "");
    if (!/^[\d\s+*]+$/.test(expr)) throw new Error(`${name} is not a plain number: ${m[1]}`);
    return expr.split("+").reduce((sum, term) => sum + term.split("*").reduce((p, x) => p * Number(x), 1), 0);
  };
  const pages = ["directed/live.js", "lib/live.js"].map((f) => {
    const src = file(f);
    return { f, edge: constant(src, "EDGE_MS"), refresh: constant(src, "EVENT_REFRESH_MS"), snapshot: constant(src, "SNAPSHOT_MS"), detail: constant(src, "DETAIL_MS") };
  });

  it("the proxy's path (instance share, edge fresh, edge stale) is 5 s at most, with no stale-if-error", () => {
    expect(Number.isFinite(edgeMs())).toBe(true);
    expect(edgeMs()).toBeLessThanOrEqual(5_000);
    expect(CACHED).toContain("max-age=0");
    expect(CACHED).not.toContain("stale-if-error");
  });

  it("the proxy's path plus the page's own caches (snapshot, detail) is 10 s at most", () => {
    for (const p of pages) {
      expect(p.edge, p.f).toBeGreaterThanOrEqual(edgeMs());
      expect(edgeMs() + Math.max(p.snapshot, p.detail), p.f).toBeLessThanOrEqual(10_000);
      expect(p.edge + Math.max(p.snapshot, p.detail), p.f).toBeLessThanOrEqual(10_000);
    }
  });

  it("every refresh a live event asks for waits past the proxy's path plus 1 s", () => {
    for (const p of pages) expect(p.refresh, p.f).toBeGreaterThanOrEqual(edgeMs() + 1_000);
    const refresh = pages[0]!.refresh;
    const ok = (arg: string) => arg.trim() === "EVENT_REFRESH_MS" || arg.trim() === "L.EVENT_REFRESH_MS" || Number(arg) >= refresh;

    const directed = file("directed/motion.js");
    const calls = [...directed.matchAll(/scheduleRefresh\(([^)]*)\)/g)].map((m) => m[1]!).filter((a) => !/^ms = |^wait$/.test(a));
    const interval = /setInterval\(\(\) => scheduleRefresh\(0\), 5 \* 60 \* 1000\)/.test(directed);
    expect(interval).toBe(true);
    const eventCalls = calls.filter((a, i) => !(a === "0" && i === calls.lastIndexOf("0")));
    expect(eventCalls.length).toBeGreaterThanOrEqual(2);
    for (const a of eventCalls) expect(ok(a), `directed scheduleRefresh(${a})`).toBe(true);
    expect(directed).toMatch(/const wait = lastEventAt \+ EVENT_REFRESH_MS - Date\.now\(\);\s+if \(wait > 0\) return scheduleRefresh\(wait\);/);

    const tape = file("tape/motion.js");
    const sched = /function scheduleRefresh\(\) \{[\s\S]*?\n\}/.exec(tape)?.[0] ?? "";
    const delay = /\}\),? ([\w.]+)\);\n\}$/.exec(sched)?.[1] ?? /\}, ([\w.]+)\);\n\}$/.exec(sched)?.[1];
    expect(delay && ok(delay), `tape scheduleRefresh delay ${delay}`).toBe(true);
    const onEvent = /function onStreamEvent\(ev\) \{[\s\S]*?\n\}/.exec(tape)?.[0] ?? "";
    const reloads = onEvent.split("\n").filter((l) => /reload\b/.test(l));
    expect(reloads.length).toBeGreaterThanOrEqual(2);
    for (const l of reloads) expect(l, "tape reload waits for afterEvents").toMatch(/afterEvents\(/);
    expect(tape).toMatch(/const wait = \(S\.lastEventAt \?\? 0\) \+ L\.EVENT_REFRESH_MS - Date\.now\(\);/);
  });
});

describe("the proxy's upstream reads", () => {
  it("send no VOUCH_API_KEY: the proxy passes on any visitor's read, so the API keeps limiting them per address", async () => {
    vi.stubEnv("VOUCH_API_KEY", "k".repeat(40));
    const fetcher = vi.fn(async (_url: string, _init: RequestInit) => json({ data: [] }));
    try {
      expect((await proxyRead(["agents"], "?status=listed", { fetcher, now: 1_000, base: BASE })).status).toBe(200);
    } finally {
      vi.unstubAllEnvs();
    }
    expect(fetcher).toHaveBeenCalledOnce();
    expect(new Headers(fetcher.mock.calls[0]?.[1]?.headers).has("x-vouch-web-key")).toBe(false);
  });
});
