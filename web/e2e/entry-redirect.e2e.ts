import { request as httpRequest } from "node:http";
import { expect, test } from "@playwright/test";

const HOSTS = ["vouchmarket.xyz", "vouchmarket.vercel.app"];

function get(baseURL: string | undefined, path: string, headers: Record<string, string>): Promise<{ status: number; location?: string }> {
  const { hostname, port } = new URL(baseURL ?? "http://localhost");
  return new Promise((resolve, reject) => {
    const req = httpRequest({ hostname, port, path, headers }, (res) => {
      res.resume();
      resolve({ status: res.statusCode ?? 0, location: res.headers.location });
    });
    req.on("error", reject);
    req.end();
  });
}

for (const PROD of HOSTS) {
  test(`a visitor arriving at / on ${PROD} lands on the entry's motion page`, async ({ baseURL }) => {
    const entry = await get(baseURL, "/motion", { host: PROD });
    expect(entry.status).toBe(307);
    expect(entry.location).toMatch(/^\/motion\/[a-z]+$/);
    const arrivals: Record<string, string>[] = [
      {},
      { "sec-fetch-site": "none" },
      { "sec-fetch-site": "cross-site", referer: "https://ethglobal.com/showcase/vouchmarket" },
      { "sec-fetch-site": "cross-site", referer: "https://github.com/" },
      { "sec-fetch-site": "cross-site", referer: `https://${PROD}.example.com/` },
      { "sec-fetch-site": "none", cookie: "vm-theme=dark" },
    ];
    for (const headers of arrivals) {
      const res = await get(baseURL, "/", { host: PROD, ...headers });
      expect(res, JSON.stringify(headers)).toEqual({ status: 307, location: entry.location });
    }
  });

  test(`inside the site on ${PROD}, / stays the market page: links, reloads and Back`, async ({ baseURL }) => {
    const inside: Record<string, string>[] = [
      { "sec-fetch-site": "same-origin" },
      { referer: `https://${PROD}/agents` },
      { "sec-fetch-site": "none", cookie: "vm-site=1" },
      { cookie: "vm-theme=dark; vm-site=1" },
    ];
    for (const headers of inside) {
      const res = await get(baseURL, "/", { host: PROD, ...headers });
      expect(res.status, JSON.stringify(headers)).toBe(200);
    }
    expect((await get(baseURL, "/", {})).status).toBe(200);
  });
}

test("a page of the site marks the browser as inside it for an hour", async ({ page, context }) => {
  await page.goto("/agents");
  const cookie = (await context.cookies()).find((c) => c.name === "vm-site");
  expect(cookie?.path).toBe("/");
  expect(cookie?.sameSite).toBe("Lax");
  const left = (cookie?.expires ?? 0) - Date.now() / 1000;
  expect(left).toBeGreaterThan(3500);
  expect(left).toBeLessThanOrEqual(3600);
});
