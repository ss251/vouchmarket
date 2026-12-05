import { expect, test } from "@playwright/test";

const MOCK = "http://localhost:18791";

test.beforeEach(async ({ request }) => {
  await request.post(`${MOCK}/__reset`);
});

test("the read proxy serves the motion pages' reads with the edge cache header, refuses the rest and passes errors through", async ({ request }) => {
  const ok = await request.get("/api/v1/agents?status=listed");
  expect(ok.status()).toBe(200);
  expect(ok.headers()["cache-control"]).toBe("public, max-age=0, s-maxage=2, stale-while-revalidate=2");
  expect(ok.headers()["content-type"]).toContain("application/json");
  const names = (b: { data: { name: string }[] }) => b.data.map((a) => a.name);
  const got = names(await ok.json());
  expect(got.length).toBeGreaterThan(0);
  expect(got).toEqual(names(await (await request.get(`${MOCK}/v1/agents?status=listed`)).json()));
  for (const path of ["/api/v1/stream?types=nav", "/api/v1/market", "/api/v1/permissions/config"]) {
    const off = await request.get(path);
    expect(off.status(), path).toBe(404);
    expect(off.headers()["cache-control"]).toBe("no-store");
  }
  expect((await request.post("/api/v1/agents", { data: {} })).status()).toBe(405);
  const missing = await request.get("/api/v1/agents/nobody/charter");
  expect(missing.status()).toBe(404);
  expect(missing.headers()["cache-control"]).toBe("no-store");
});
