import { request as httpRequest } from "node:http";
import { expect, test } from "@playwright/test";

const PROD = "vouchmarket.vercel.app";

function getRoot(baseURL: string | undefined, headers: Record<string, string>, path = "/"): Promise<{ status: number; location?: string; cacheControl?: string }> {
  const { hostname, port } = new URL(baseURL ?? "http://localhost");
  return new Promise((resolve, reject) => {
    const req = httpRequest({ hostname, port, path, headers }, (res) => {
      res.resume();
      resolve({ status: res.statusCode ?? 0, location: res.headers.location, cacheControl: res.headers["cache-control"] });
    });
    req.on("error", reject);
    req.end();
  });
}

test("a visitor arriving at / on the production host lands on the entry's motion page", async ({ baseURL }) => {
  const arrivals: Record<string, string>[] = [
    {},
    { "sec-fetch-site": "none" },
    { "sec-fetch-site": "cross-site", referer: "https://ethglobal.com/showcase/vouchmarket" },
    { "sec-fetch-site": "cross-site", referer: "https://github.com/" },
    { "sec-fetch-site": "cross-site", referer: "https://vouchmarket.vercel.app.example.com/" },
    { "sec-fetch-site": "none", cookie: "vm-theme=dark" },
  ];
  for (const headers of arrivals) {
    const res = await getRoot(baseURL, { host: PROD, ...headers });
    expect(res, JSON.stringify(headers)).toEqual({ status: 307, location: "/motion/directed", cacheControl: "no-store" });
  }
});

test("the entry redirects are never cached, so Back to / asks the server again", async ({ baseURL }) => {
  expect(await getRoot(baseURL, { host: PROD }, "/motion")).toEqual({ status: 307, location: "/motion/directed", cacheControl: "no-store" });
  expect(await getRoot(baseURL, {}, "/motion")).toEqual({ status: 307, location: "/motion/directed", cacheControl: "no-store" });
});

test("inside the site, / stays the market page: links, reloads and Back", async ({ baseURL }) => {
  const inside: Record<string, string>[] = [
    { "sec-fetch-site": "same-origin" },
    { referer: "https://vouchmarket.vercel.app/agents" },
    { "sec-fetch-site": "none", cookie: "vm-site=1" },
    { cookie: "vm-theme=dark; vm-site=1" },
  ];
  for (const headers of inside) {
    const res = await getRoot(baseURL, { host: PROD, ...headers });
    expect(res.status, JSON.stringify(headers)).toBe(200);
  }
  expect((await getRoot(baseURL, {})).status).toBe(200);
});

test("a page of the site marks the browser as inside it for an hour", async ({ page, context }) => {
  await page.goto("/agents");
  const cookie = (await context.cookies()).find((c) => c.name === "vm-site");
  expect(cookie?.path).toBe("/");
  expect(cookie?.sameSite).toBe("Lax");
  const left = (cookie?.expires ?? 0) - Date.now() / 1000;
  expect(left).toBeGreaterThan(3500);
  expect(left).toBeLessThanOrEqual(3600);
});
