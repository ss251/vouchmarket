import { describe, expect, it } from "vitest";
import { compare, dnsEncode, erc7930, registrationKey, scanUrl } from "./ens-live";

describe("live ENS reads", () => {
  it("DNS-encodes a name the way the Universal Resolver expects", () => {
    expect(dnsEncode("vouchmarket.eth")).toBe("0x0b766f7563686d61726b65740365746800");
  });
  it("builds the ENSIP-25 key the agents' names carry on Sepolia", () => {
    expect(erc7930(11155111, "0x8004A818BFB912233c491871b3d84c89A494BD9e")).toBe("0x0001000003aa36a7148004a818bfb912233c491871b3d84c89a494bd9e");
    expect(erc7930(1, "0x8004A818BFB912233c491871b3d84c89A494BD9e")).toBe("0x000100000101148004a818bfb912233c491871b3d84c89a494bd9e");
    expect(registrationKey({ registry: "0x8004A818BFB912233c491871b3d84c89A494BD9e", agentId: "11581" })).toBe("agent-registration[0x0001000003aa36a7148004a818bfb912233c491871b3d84c89a494bd9e][11581]");
    expect(scanUrl("11581")).toBe("https://www.8004scan.io/agents/sepolia/11581");
  });
  it("compares API and chain values case-insensitively and treats empty as unset", () => {
    expect(compare("0xABc", "0xabc")).toBe("match");
    expect(compare("a", "b")).toBe("differs");
    expect(compare("a", "")).toBe("unset");
    expect(compare("a", "0x")).toBe("unset");
  });
});
