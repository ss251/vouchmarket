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
    const redemption = { outstanding: 100n * 10n ** 18n, payoutPerShare: 1_083_980n };
    expect(agentStatus({ ipoStatus: "listed", delisted: true, redemption, redeemed: 40n * 10n ** 18n })).toBe("redeemable");
    expect(agentStatus({ ipoStatus: "listed", delisted: true, redemption, redeemed: 100n * 10n ** 18n })).toBe("closed");
  });
  test("a redemption whose only remainder is a few wei of shares, worth nothing, is closed", () => {
    const redemption = { outstanding: 8000n * 10n ** 18n + 1n, payoutPerShare: 1_083_980n };
    expect(agentStatus({ ipoStatus: "listed", delisted: true, redemption, redeemed: 8000n * 10n ** 18n - 2n })).toBe("closed");
    expect(agentStatus({ ipoStatus: "listed", delisted: true, redemption, redeemed: 7999n * 10n ** 18n })).toBe("redeemable");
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
