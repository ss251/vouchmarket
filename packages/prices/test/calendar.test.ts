import { describe, expect, test } from "bun:test";
import { marketState } from "../src/calendar.ts";
import { defaultSettings } from "../src/config.ts";

const at = (iso: string) => marketState(new Date(iso), defaultSettings);

describe("US market calendar", () => {
  test("a weekday at 10:00 New York time is open and uses the open band", () => {
    expect(at("2026-12-02T15:00:00Z")).toEqual({ open: true, bandBps: 50, reason: "open" });
  });

  test("a weekday before the bell and at the close is closed with the wide band", () => {
    expect(at("2026-12-02T14:29:00Z")).toEqual({ open: false, bandBps: 200, reason: "before-open" });
    expect(at("2026-12-02T14:30:00Z").open).toBe(true);
    expect(at("2026-12-02T20:59:59Z").open).toBe(true);
    expect(at("2026-12-02T21:00:00Z")).toEqual({ open: false, bandBps: 200, reason: "after-close" });
  });

  test("a weekend is closed even at midday", () => {
    expect(at("2026-12-05T16:00:00Z")).toEqual({ open: false, bandBps: 200, reason: "weekend" });
    expect(at("2026-12-06T16:00:00Z").reason).toBe("weekend");
  });

  test("an exchange holiday is closed on a weekday", () => {
    expect(at("2026-12-25T16:00:00Z")).toEqual({ open: false, bandBps: 200, reason: "holiday" });
    expect(at("2026-11-26T16:00:00Z").reason).toBe("holiday");
    expect(at("2026-07-03T16:00:00Z").reason).toBe("holiday");
    expect(at("2027-03-26T16:00:00Z").reason).toBe("holiday");
    expect(at("2027-12-24T16:00:00Z").reason).toBe("holiday");
  });

  test("the day after a holiday trades", () => {
    expect(at("2026-12-28T16:00:00Z").open).toBe(true);
  });

  test("an early-close day shuts at 13:00", () => {
    expect(at("2026-11-27T17:59:00Z").open).toBe(true);
    expect(at("2026-11-27T18:00:00Z").reason).toBe("after-close");
  });

  describe("daylight saving changeover", () => {
    test("autumn: the bell is 13:30 UTC before 1 Nov 2026 and 14:30 UTC after it", () => {
      expect(at("2026-10-30T13:29:00Z").open).toBe(false);
      expect(at("2026-10-30T13:30:00Z").open).toBe(true);
      expect(at("2026-11-02T13:30:00Z").open).toBe(false);
      expect(at("2026-11-02T14:29:00Z").open).toBe(false);
      expect(at("2026-11-02T14:30:00Z").open).toBe(true);
      expect(at("2026-11-02T20:59:00Z").open).toBe(true);
      expect(at("2026-11-02T21:00:00Z").open).toBe(false);
    });

    test("spring: the bell is 14:30 UTC before 14 Mar 2027 and 13:30 UTC after it", () => {
      expect(at("2027-03-12T13:30:00Z").open).toBe(false);
      expect(at("2027-03-12T14:30:00Z").open).toBe(true);
      expect(at("2027-03-15T13:29:00Z").open).toBe(false);
      expect(at("2027-03-15T13:30:00Z").open).toBe(true);
      expect(at("2027-03-15T19:59:00Z").open).toBe(true);
      expect(at("2027-03-15T20:00:00Z").open).toBe(false);
    });
  });
});
