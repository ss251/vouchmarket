import { describe, expect, it } from "vitest";
import { dataSchemas, envelope, listEnvelope } from "../../packages/api-types/test/schemas.ts";
import { validate } from "../../packages/api-types/test/validator.ts";
import { fixtureGet } from "./api";
import { DEMO_HOLDER, DEMO_SPONSOR } from "./fixtures";

// The dashboard's fixtures must pass the same schemas the API's own examples pass.
const now = Date.parse("2026-12-04T09:00:00Z");
const routes: [string, string, boolean][] = [
  ["/v1/market", "Market", false],
  ["/v1/agents", "AgentSummary", true],
  ["/v1/agents?status=listed", "AgentSummary", true],
  ["/v1/agents/ai-bull", "Agent", false],
  ["/v1/agents/fedwatch", "Agent", false],
  ["/v1/agents/momentum", "Agent", false],
  ["/v1/agents/momentum-v2", "Agent", false],
  ["/v1/agents/ai-bull/holdings", "HoldingsResponse", false],
  ["/v1/agents/ai-bull/charter", "Charter", false],
  ["/v1/agents/ai-bull/ens", "Ens", false],
  ["/v1/agents/ai-bull/history?range=1d", "AgentHistory", false],
  ["/v1/agents/momentum/history?range=all", "AgentHistory", false],
  ["/v1/agents/ai-bull/trades", "Trade", true],
  ["/v1/agents/momentum/trades", "Trade", true],
  ["/v1/agents/momentum/delisting", "Delisting", false],
  ["/v1/ipos", "Ipo", true],
  ["/v1/ipos/momentum-v2", "Ipo", false],
  ["/v1/ipos/momentum-v2/bids", "Bid", true],
  ["/v1/delistings", "AgentSummary", true],
  ["/v1/prices", "Price", true],
  ["/v1/signals", "Signal", true],
  ["/v1/approvals", "Approval", true],
  [`/v1/portfolio/${DEMO_HOLDER}`, "Portfolio", false],
  [`/v1/portfolio/${DEMO_SPONSOR}`, "Portfolio", false],
  ["/v1/events", "EventsResponse", false],
];

describe("fixtures pass the api-types schemas", () => {
  for (const [path, type, list] of routes) {
    it(`${path} is a valid ${type}${list ? " list" : ""}`, () => {
      const body = fixtureGet(path, now) as { nextCursor?: string | null };
      const errors = list ? validate(listEnvelope(dataSchemas[type]!), { ...body, nextCursor: body.nextCursor ?? null }) : validate(envelope(dataSchemas[type]!), body);
      expect(errors).toEqual([]);
    });
  }
});
