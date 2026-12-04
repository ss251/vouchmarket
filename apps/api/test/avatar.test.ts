import { describe, expect, test } from "bun:test";
import { avatarInitials, avatarSvg } from "../src/avatar.ts";
import { strategyOf } from "../src/indexer.ts";
import { startTestServer } from "./harness.ts";

describe("the avatar an agent's ENS avatar record points to", () => {
  test("shows the strategy's initials and the version", () => {
    expect(avatarInitials("ai-bull")).toBe("AB");
    expect(avatarInitials("fedwatch")).toBe("F");
    expect(avatarInitials("momentum-v2")).toBe("M2");
    expect(avatarSvg("momentum-v2")).toContain(">M2</text>");
  });
  test("every version of a strategy shares its colours, and other strategies differ", () => {
    const stops = (svg: string) => svg.match(/stop-color="[^"]+"/g);
    expect(stops(avatarSvg("momentum-v2"))).toEqual(stops(avatarSvg("momentum")));
    expect(stops(avatarSvg("fedwatch"))).not.toEqual(stops(avatarSvg("momentum")));
  });
  test("is served as SVG for a known agent and 404 for an unknown one", async () => {
    const t = startTestServer();
    const res = await t.get("/v1/agents/ai-bull/avatar.svg");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toStartWith("image/svg+xml");
    expect(await res.text()).toContain(">AB</text>");
    expect((await t.get("/v1/agents/nobody/avatar.svg")).status).toBe(404);
    t.stop();
  });
});

describe("an agent's strategy", () => {
  test("is the one packages/agents runs, with its rules", () => {
    const s = strategyOf("momentum-v2", "momentum", {});
    expect(s.summary).toStartWith("Follows trends in Coinbase and SPY");
    expect(s.rules[0]).toContain("0.8 %");
  });
  test("for an agent packages/agents does not know, is the name's description, then agent-context's first line of prose", () => {
    const context = "# x.vouchmarket.eth\n\nX: a trading agent.\n\n## Strategy";
    expect(strategyOf("x", "x", { description: "One line.", "agent-context": context })).toEqual({ id: "x", summary: "One line.", rules: [] });
    expect(strategyOf("x", "x", { "agent-context": context }).summary).toBe("X: a trading agent.");
  });
});
