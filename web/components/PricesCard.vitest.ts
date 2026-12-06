import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Price } from "@/lib/api-types";
import { PricesCard } from "./PricesCard";

const price = (over: Partial<Price>): Price => ({
  symbol: "tNVDA",
  name: "NVIDIA (test token)",
  token: "0xc8935A28bB7fCfcC589B74cdbB9Ae366Da83Ba48",
  priceUsd: "150.120000",
  sources: {
    robinhood: { priceUsd: "150.090000", kind: "twap-5m", pool: "0xd4EB21209C4D6093f80B5b84f5C45cc093EA14a3", time: "2026-12-04T11:40:00Z" },
    hyperliquid: { priceUsd: "150.150000", time: "2026-12-04T11:40:05Z" },
  },
  divergenceBps: 4,
  stale: false,
  marketOpen: false,
  bandBps: 200,
  onChain: null,
  pool: null,
  ...over,
});
const render = (p: Price) => renderToStaticMarkup(createElement(PricesCard, { prices: [p] }));

describe("PricesCard shows what the reporter read", () => {
  it("names Hyperliquid's price and the distance between the sources", () => {
    expect(render(price({}))).toContain("· 4 bps");
  });

  it("gives a stale price's distance when the reporter measured one", () => {
    expect(render(price({ stale: true, divergenceBps: 120 }))).toContain("Stale · 1.20% apart");
  });

  it("claims no distance when one source went unread, stale or not", () => {
    const stale = render(price({ stale: true, divergenceBps: null, sources: { robinhood: null, hyperliquid: { priceUsd: "151.900000", time: "2026-12-04T11:41:05Z" } } }));
    expect(stale).toContain("Stale");
    expect(stale).not.toContain("apart");
    const fresh = render(price({ divergenceBps: null, sources: { robinhood: null, hyperliquid: { priceUsd: "151.900000", time: "2026-12-04T11:41:05Z" } } }));
    expect(fresh).toContain("HL ");
    expect(fresh).not.toMatch(/bps|null/);
  });
});
