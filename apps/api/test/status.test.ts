import { describe, expect, test } from "bun:test";
import { AGENT_STATUSES, IPO_STATUSES } from "@agentic-markets/api-types";
import { agentStatus } from "../src/indexer.ts";

describe("agentStatus", () => {
  const open = { delisted: false, redemption: null, redeemed: 0n };
  test("is the IPO status until the agent is delisted, for every IPO status", () => {
    for (const ipoStatus of IPO_STATUSES) expect(agentStatus({ ...open, ipoStatus })).toBe(ipoStatus);
  });
  test("an auction that is over but not yet migrated is ended, as /v1/ipos says", () => {
    expect(agentStatus({ ...open, ipoStatus: "ended" })).toBe("ended");
    expect(AGENT_STATUSES).toContain("ended");
  });
  test("delisting, redemption and closure follow the treasury, not the IPO", () => {
    expect(agentStatus({ ...open, ipoStatus: "listed", delisted: true })).toBe("delisting");
    expect(agentStatus({ ipoStatus: "listed", delisted: true, redemption: { outstanding: 100n }, redeemed: 40n })).toBe("redeemable");
    expect(agentStatus({ ipoStatus: "listed", delisted: true, redemption: { outstanding: 100n }, redeemed: 100n })).toBe("closed");
  });
});

test("every agent status is an agent route filter and a market count", async () => {
  const { startTestServer } = await import("./harness.ts");
  const t = startTestServer();
  const market = (await (await t.get("/v1/market")).json()).data;
  expect(Object.keys(market.counts).sort()).toEqual([...AGENT_STATUSES].sort());
  expect((await t.get("/v1/agents?status=ended")).status).toBe(200);
  t.stop();
});
