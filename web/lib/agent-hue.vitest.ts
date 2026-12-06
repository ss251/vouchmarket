import { describe, expect, it } from "vitest";
import { DELISTED_HUE, agentHue } from "./agent-hue";

describe("agentHue", () => {
  it("gives each agent the colour its sphere has in the landing scene", () => {
    expect(agentHue("ai-bull")).toBe("#b7ff50");
    expect(agentHue("fedwatch.vouchmarket.eth")).toBe("#4b9eef");
    expect(agentHue("momentum-v2")).toBe("#ff8038");
  });

  it("turns a delisted agent red, whatever its own colour was", () => {
    expect(agentHue("ai-bull", true)).toBe(DELISTED_HUE);
    expect(agentHue("momentum")).toBe(DELISTED_HUE);
  });

  it("gives an agent it has never seen a stable colour that is none of the known ones", () => {
    const hue = agentHue("new-agent");
    expect(agentHue("new-agent.vouchmarket.eth")).toBe(hue);
    expect(["#b7ff50", "#4b9eef", "#ff8038", "#ff5c6c"]).not.toContain(hue);
  });
});
