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
    expect(CACHED).toBe("public, max-age=0, s-maxage=4, stale-while-revalidate=5");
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
  const seconds = (directive: string) => Number(new RegExp(`(?:^|,\\s*)${directive}=(\\d+)`).exec(CACHED)?.[1] ?? NaN);

  it("the instance's shared read, the edge's fresh copy and its stale copy add up to 10 s at most", () => {
    const sMaxAge = seconds("s-maxage");
    const swr = seconds("stale-while-revalidate");
    expect(Number.isFinite(sMaxAge) && Number.isFinite(swr)).toBe(true);
    expect(swr).toBeLessThanOrEqual(10);
    expect(SHARE_MS / 1000 + sMaxAge + swr).toBeLessThanOrEqual(10);
    expect(CACHED).toContain("max-age=0");
    expect(CACHED).not.toContain("stale-if-error");
  });

  it("a reload paints no saved snapshot older than 10 s", () => {
    for (const f of ["directed/live.js", "lib/live.js"]) {
      const m = /const SNAPSHOT_MS = ([\d_\s*]+);/.exec(readFileSync(path.join(root, "public/motion", f), "utf8"));
      expect(m, f).not.toBeNull();
      const ms = m![1]!.split("*").reduce((p, x) => p * Number(x.replace(/[_\s]/g, "")), 1);
      expect(ms, f).toBeGreaterThan(0);
      expect(ms, f).toBeLessThanOrEqual(10_000);
    }
  });
});
