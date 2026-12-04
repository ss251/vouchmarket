import { describe, expect, test } from "bun:test";
import { loadConfig } from "../src/config.ts";
import { wildcardOrigin } from "../src/server.ts";
import { ORIGIN, example, examplePreparer, startTestServer } from "./harness.ts";

const PREVIEW = "https://vouchmarket-4n4tqsb4z-ss251s-projects.vercel.app";

describe("an allowed origin with a star", () => {
  const pattern = wildcardOrigin("https://vouchmarket-*-ss251s-projects.vercel.app");
  test("matches one DNS label of letters, digits and hyphens", () => {
    for (const origin of [PREVIEW, "https://vouchmarket-git-fix-cors-ss251s-projects.vercel.app", "https://vouchmarket-x-ss251s-projects.vercel.app", "https://vouchmarket-0-ss251s-projects.vercel.app"]) expect(pattern.test(origin)).toBe(true);
  });
  test("refuses another host, a path that imitates the host, a nested label and an empty one", () => {
    for (const origin of [
      "https://vouchmarket-x.evil.com",
      "https://evil.com/vouchmarket-x-ss251s-projects.vercel.app",
      "https://vouchmarket-a.b-ss251s-projects.vercel.app",
      "https://vouchmarket--ss251s-projects.vercel.app.evil.com",
      "https://vouchmarket--ss251s-projects.vercel.app/",
      "https://vouchmarket-x-ss251s-projects-vercel-app",
      "https://vouchmarket-x-ss251s-projects.vercelXapp",
      "http://vouchmarket-x-ss251s-projects.vercel.app",
      "https://VOUCHMARKET-X-ss251s-projects.vercel.app",
      "https://sub.vouchmarket-x-ss251s-projects.vercel.app",
      "https://vouchmarket-x-ss251s-projects.vercel.app:8443",
      "https://vouchmarket-x/y-ss251s-projects.vercel.app",
    ]) expect([origin, pattern.test(origin)]).toEqual([origin, false]);
  });
  test("takes the dots of the entry literally", () => {
    expect(wildcardOrigin("https://*.example.com").test("https://app.example.com")).toBe(true);
    expect(wildcardOrigin("https://*.example.com").test("https://app.exampleXcom")).toBe(false);
  });
  test("an entry may carry only one star", () => {
    expect(() => wildcardOrigin("https://*.*.example.com")).toThrow();
    expect(() => loadConfig({ API_ALLOWED_ORIGINS: "https://*.*.example.com" })).toThrow();
    expect(loadConfig({ API_ALLOWED_ORIGINS: "https://*.example.com, localhost" }).allowedOrigins).toEqual(["https://*.example.com", "localhost"]);
  });
});

describe("Vercel previews with the default origins", () => {
  const t = startTestServer({ allowedOrigins: loadConfig({}).allowedOrigins, preparer: examplePreparer() });
  const quote = example("agent-ai-bull-quote.request.json");
  const allowedHeader = async (origin: string) => (await t.post("/v1/agents/ai-bull/quote", quote, { Origin: origin })).headers.get("access-control-allow-origin");
  const preflight = async (origin: string) => (await fetch(t.base + "/v1/swaps/prepare", { method: "OPTIONS", headers: { Origin: origin, "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "content-type" } })).headers.get("access-control-allow-origin");

  test("a POST and its preflight from a preview deployment are allowed", async () => {
    expect(await allowedHeader(PREVIEW)).toBe(PREVIEW);
    expect(await preflight(PREVIEW)).toBe(PREVIEW);
  });
  test("lookalikes are refused on the POST and on the preflight", async () => {
    for (const origin of ["https://vouchmarket-x.evil.com", "https://evil.com/vouchmarket-x-ss251s-projects.vercel.app", "https://vouchmarket-a.b-ss251s-projects.vercel.app", ORIGIN]) {
      expect([origin, await allowedHeader(origin)]).toEqual([origin, null]);
      expect([origin, await preflight(origin)]).toEqual([origin, null]);
    }
  });
  test("the dashboard and localhost still work", async () => {
    expect(await allowedHeader("https://vouchmarket.vercel.app")).toBe("https://vouchmarket.vercel.app");
    expect(await allowedHeader("http://localhost:3000")).toBe("http://localhost:3000");
  });
  test("an operator list replaces the defaults and may carry its own star", async () => {
    const own = startTestServer({ allowedOrigins: loadConfig({ API_ALLOWED_ORIGINS: "https://app-*.example.com" }).allowedOrigins, preparer: examplePreparer() });
    const ask = async (origin: string) => (await own.post("/v1/agents/ai-bull/quote", quote, { Origin: origin })).headers.get("access-control-allow-origin");
    expect(await ask("https://app-pr7.example.com")).toBe("https://app-pr7.example.com");
    expect(await ask(PREVIEW)).toBeNull();
    own.stop();
    t.stop();
  });
});
