import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DOC_RESOURCES } from "../src/mcp.ts";
import { matchRoute } from "../src/routes.ts";

const root = join(import.meta.dir, "../../..");
const settings = JSON.parse(readFileSync(join(root, "deploy/railway/service.json"), "utf8")) as {
  workspaceId: string;
  service: string;
  instance: { dockerfilePath: string; healthcheckPath: string; healthcheckTimeout: number; numReplicas: number };
};
const dockerfile = readFileSync(join(root, settings.instance.dockerfilePath), "utf8");

describe("Railway service settings", () => {
  test("target the owner's own workspace and build from a Dockerfile that exists", () => {
    expect(settings.workspaceId).toBe("6d2963c5-6012-4b66-9a98-df59719c1ae4");
    expect(settings.service).toBe("vouch-api");
    expect(existsSync(join(root, settings.instance.dockerfilePath))).toBe(true);
  });

  test("waits an hour for the health check: an rpc rollback re-reads 12,369 blocks in one pass (300 more an hour, 2.4% an hour, so 42 hours to the ceiling) before /v1/ready is 200", () => {
    expect(settings.instance.healthcheckTimeout).toBe(3600);
  });

  test("health-check a real GET route, with one replica so the in-memory index and the stream stay in one place", () => {
    expect(matchRoute("GET", settings.instance.healthcheckPath).kind).toBe("route");
    expect(settings.instance.numReplicas).toBe(1);
  });

  test("the image carries what the API imports and listens on every interface behind Railway's edge", () => {
    for (const dir of ["packages", "apps", "deployments"]) expect(dockerfile).toContain(`COPY ${dir} ${dir}`);
    for (const doc of DOC_RESOURCES) {
      expect(dockerfile, doc.file).toContain(`COPY ${doc.file} ${doc.file}`);
      expect(existsSync(join(root, doc.file)), doc.file).toBe(true);
    }
    expect(dockerfile).toContain("bun install --frozen-lockfile --production");
    expect(dockerfile).toContain("API_HOST=0.0.0.0");
    expect(dockerfile).toContain("API_TRUST_PROXY=1");
    expect(dockerfile).toContain('CMD ["bun", "apps/api/src/main.ts"]');
    expect(existsSync(join(root, "apps/api/src/main.ts"))).toBe(true);
    expect(existsSync(join(root, "deployments/sepolia.json"))).toBe(true);
  });

  test("neither the image nor the settings hold keys or env files", () => {
    expect(dockerfile).not.toMatch(/KEY|SECRET|TOKEN|\.env|RPC_URL=/);
    expect(JSON.stringify(settings)).not.toMatch(/KEY|SECRET|TOKEN|RPC_URL/i);
  });
});
