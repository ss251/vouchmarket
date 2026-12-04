import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { matchRoute } from "../src/routes.ts";

const root = join(import.meta.dir, "../../..");
const config = JSON.parse(readFileSync(join(root, "railway.json"), "utf8")) as { build: { builder: string; dockerfilePath: string }; deploy: { healthcheckPath: string; numReplicas: number } };
const dockerfile = readFileSync(join(root, config.build.dockerfilePath), "utf8");

describe("Railway deploy config", () => {
  test("railway.json builds from a Dockerfile that exists", () => {
    expect(config.build.builder).toBe("DOCKERFILE");
    expect(existsSync(join(root, config.build.dockerfilePath))).toBe(true);
  });

  test("the health check is a real GET route, and one replica keeps the in-memory index and stream in one place", () => {
    expect(matchRoute("GET", config.deploy.healthcheckPath).kind).toBe("route");
    expect(config.deploy.numReplicas).toBe(1);
  });

  test("the image carries what the API imports and starts the API on every interface behind Railway's edge", () => {
    for (const dir of ["packages", "apps", "deployments"]) expect(dockerfile).toContain(`COPY ${dir} ${dir}`);
    expect(dockerfile).toContain("bun install --frozen-lockfile --production");
    expect(dockerfile).toContain("API_HOST=0.0.0.0");
    expect(dockerfile).toContain("API_TRUST_PROXY=1");
    expect(dockerfile).toContain('CMD ["bun", "apps/api/src/main.ts"]');
    expect(existsSync(join(root, "apps/api/src/main.ts"))).toBe(true);
    expect(existsSync(join(root, "deployments/sepolia.json"))).toBe(true);
  });

  test("the image holds no keys or env files", () => {
    expect(dockerfile).not.toMatch(/KEY|SECRET|TOKEN|\.env|RPC_URL=/);
  });
});
