import { describe, expect, it } from "vitest";
import { compare, dnsEncode } from "./ens-live";

describe("live ENS reads", () => {
  it("DNS-encodes a name the way the Universal Resolver expects", () => {
    expect(dnsEncode("vouchmarket.eth")).toBe("0x0b766f7563686d61726b65740365746800");
  });
  it("compares API and chain values case-insensitively and treats empty as unset", () => {
    expect(compare("0xABc", "0xabc")).toBe("match");
    expect(compare("a", "b")).toBe("differs");
    expect(compare("a", "")).toBe("unset");
    expect(compare("a", "0x")).toBe("unset");
  });
});
