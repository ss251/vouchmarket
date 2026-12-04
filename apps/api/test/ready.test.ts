import { describe, expect, test } from "bun:test";
import { startTestServer } from "./harness.ts";

describe("GET /v1/ready", () => {
  test("answers 503 until the indexer's first pass, then 200 with the block", async () => {
    const t = startTestServer({ seed: false });
    const before = await t.get("/v1/ready");
    expect(before.status).toBe(503);
    expect((await before.json()).error.code).toBe("unavailable");
    t.store.setHealth({ ok: false, block: 12269500, sources: { sepolia: "degraded" } });
    const after = await t.get("/v1/ready");
    expect(after.status).toBe(200);
    expect(await after.json()).toEqual({ ready: true, block: 12269500 });
    t.stop();
  });
});
