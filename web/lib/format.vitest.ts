import { describe, expect, it } from "vitest";
import { fmtCountdown, fmtPct, fmtSharePrice, fmtUsd, premiumPct, shortHex, timeAgo } from "./format";

describe("format", () => {
  it("formats dollars and share prices", () => {
    expect(fmtUsd(12440)).toBe("$12,440.00");
    expect(fmtSharePrice(1.271)).toBe("$1.2710");
    expect(fmtSharePrice(150.12)).toBe("$150.12");
  });
  it("signs percentages with a real minus", () => {
    expect(fmtPct(3.4211)).toBe("+3.42%");
    expect(fmtPct(-1.8)).toBe("\u22121.80%");
    expect(fmtPct(0)).toBe("0.00%");
  });
  it("computes premium and discount to NAV", () => {
    expect(premiumPct(1.271, 1.244)).toBeCloseTo(2.17, 2);
    expect(premiumPct(1.031, 1.0453)).toBeCloseTo(-1.368, 2);
    expect(premiumPct(1, 0)).toBe(0);
  });
  it("counts down", () => {
    expect(fmtCountdown(0)).toBe("Ended");
    expect(fmtCountdown(65_000)).toBe("1m 05s");
    expect(fmtCountdown((1 * 3600 + 42 * 60 + 3) * 1000)).toBe("1h 42m 03s");
    expect(fmtCountdown((2 * 86400 + 3 * 3600) * 1000)).toBe("2d 3h 00m");
  });
  it("shortens hex and ages times", () => {
    expect(shortHex("0x01117Ff5e3Af4379AFabCD10c576484bc60b7db2")).toBe("0x0111\u20267db2");
    const now = Date.parse("2026-12-04T06:00:00Z");
    expect(timeAgo("2026-12-04T05:58:00Z", now)).toBe("2m ago");
    expect(timeAgo("2026-12-04T03:00:00Z", now)).toBe("3h ago");
  });
});
