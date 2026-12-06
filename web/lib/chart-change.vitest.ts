import { describe, expect, it } from "vitest";
import { changeLabel, changeSinceStart } from "./chart-change";

// momentum's all-range history: listed at 1.299999 a share with NAV 1.086407, then delisted; the closed pool has no
// price, and its last NAV is 1.083980.
const momentum = { price: [1.299999, 1.21, Number.NaN], nav: [1.086407, 1.0843, 1.08398] };

describe("changeSinceStart", () => {
  it("compares NAV with listing NAV when the pool has no price, not with the opening share price", () => {
    const c = changeSinceStart(momentum.price, momentum.nav, 2);
    expect(c?.basis).toBe("NAV");
    expect(c?.pct).toBeCloseTo(-0.2234, 3);
    expect(changeLabel(c!.basis, "all", "All")).toBe("NAV since listing");
  });

  it("compares the share price with its first quote while the pool trades", () => {
    const c = changeSinceStart(momentum.price, momentum.nav, 1);
    expect(c?.basis).toBe("share price");
    expect(c?.pct).toBeCloseTo((1.21 / 1.299999 - 1) * 100, 6);
    expect(changeLabel(c!.basis, "all", "All")).toBe("share price since listing");
  });

  it("starts the share price at the pool's first quote when the series opens before the pool does", () => {
    const c = changeSinceStart([Number.NaN, 1.1, 1.21], [1.0, 1.0, 1.0], 2);
    expect(c).toEqual({ pct: expect.closeTo(10, 6), basis: "share price" });
  });

  it("names the series in shorter ranges too", () => {
    expect(changeLabel("NAV", "1d", "1D")).toBe("NAV, past 1D");
    expect(changeLabel("share price", "7d", "1W")).toBe("share price, past 1W");
  });

  it("returns nothing when the series has no usable start", () => {
    expect(changeSinceStart([Number.NaN], [Number.NaN], 0)).toBeNull();
  });
});
