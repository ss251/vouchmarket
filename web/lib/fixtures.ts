import { getAddress } from "viem";
import type { Address, Agent, AgentSummary, Approval, Bid, Charter, Delisting, Ens, History, Holding, Ipo, Market, MarketEvent, Portfolio, Price, Signal, Trade, TxRef } from "./api-types";

// Fixtures in the exact shapes of docs/api.md, used when VOUCH_API_URL is unset or unreachable.
// Every page that renders them says "Demo data". Times are relative to now so countdowns run.

const MIN = 60_000;
const HOUR = 60 * MIN;
const ETHERSCAN = "https://sepolia.etherscan.io";

const USDC: Address = "0x240b0316Df57887DBBE58b586508b19e633a14aa";
const SPONSOR: Address = "0x6F7B40Bdc6BcF6963c84d411bf3388E104A1C1c4";
const GUARDIAN: Address = "0xB431A71E6a7BE8eCF537C9c45d185fedeae48Bcf";
export const DEMO_HOLDER: Address = "0x5A6B7c8d9E0F1a2B3C4D5e6f7A8B9C0d1e2f3a4b";
export const DEMO_SPONSOR = SPONSOR;

const TOKENS: Record<string, Address> = {
  tNVDA: "0x1a2b3C4d5e6F7A8B9c0D1e2f3A4B5c6d7e8F9A0B",
  tANT: "0x2b3C4d5e6F7A8b9c0d1E2F3A4b5c6D7e8f9A0B1c",
  tSPCX: "0x3c4D5E6F7a8b9c0d1e2F3a4B5C6D7e8f9A0b1c2d",
  tSPY: "0x4D5e6f7A8b9C0D1e2F3a4B5c6d7e8f9A0b1C2D3E",
  tCOIN: "0x5d6e7f8a9b0c1D2e3f4A5B6c7D8e9F0A1b2c3d4e",
  tTSLA: "0x6e7F8A9B0C1D2E3F4a5B6C7d8e9F0A1b2c3d4e5F",
};

const d6 = (n: number) => n.toFixed(6);

// Fixture transaction references start with 0xdeadbeef; the dashboard does not link them.
export function demoTx(seed: string): TxRef {
  let h = "";
  for (const c of seed) h += c.charCodeAt(0).toString(16);
  const hash = ("0xdeadbeef" + h + "0".repeat(64)).slice(0, 66);
  return { hash, block: 12270000, url: ETHERSCAN + "/tx/" + hash };
}
const iso = (now: number, off: number) => new Date(now + off).toISOString().replace(/\.\d{3}Z$/, "Z");

function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function holding(symbol: string, name: string, quantity: number, price: number, nav: number, cap: number, cost: number): Holding {
  const value = quantity * price;
  return { symbol, name, token: TOKENS[symbol], quantity: String(quantity), priceUsd: d6(price), valueUsd: d6(value), weightPct: Math.round((value / nav) * 10000) / 100, maxWeightPct: cap, costUsd: d6(cost), pnlUsd: d6(value - cost) };
}

const prices = [
  { symbol: "tNVDA", name: "NVIDIA (test token)", price: 150.12, rh: 150.09, hl: 150.15 },
  { symbol: "tANT", name: "Anthropic (test token)", price: 412.3, rh: 412.1, hl: 412.55 },
  { symbol: "tSPCX", name: "SpaceX (test token)", price: 205.4, rh: 205.33, hl: 205.48 },
  { symbol: "tSPY", name: "SPDR S&P 500 (test token)", price: 681.2, rh: 681.05, hl: 681.31 },
  { symbol: "tCOIN", name: "Coinbase (test token)", price: 288.6, rh: 288.6, hl: 293.1 },
];

export function fxPrices(now: number): Price[] {
  return prices.map((p) => {
    const div = Math.round((Math.abs(p.rh - p.hl) / p.hl) * 10000);
    const stale = div > 75;
    return {
      symbol: p.symbol,
      name: p.name,
      token: TOKENS[p.symbol],
      priceUsd: d6(p.price),
      sources: {
        robinhood: { priceUsd: d6(p.rh), kind: "twap-5m", pool: "0xd4EB21209C4D6093f80B5b84f5C45cc093EA14a3", time: iso(now, -40_000) },
        hyperliquid: { priceUsd: d6(p.hl), time: iso(now, -35_000) },
      },
      divergenceBps: div,
      stale,
      marketOpen: false,
      bandBps: 200,
      onChain: { priceUsd: d6(p.price), updatedAt: iso(now, -34_000), tx: demoTx("px" + p.symbol) },
      pool: null,
    };
  });
}

function charter(plain: string[], assets: [string, number][], auto: number, daily: number, spent: number, floor: number, hash: string): Charter {
  return {
    hash,
    plain,
    assets: assets.map(([s, w]) => ({ symbol: s, token: TOKENS[s], maxWeightPct: w })),
    autoLimitUsd: d6(auto),
    dailyLimitUsd: d6(daily),
    spentTodayUsd: d6(spent),
    bandOpenBps: 50,
    bandClosedBps: 200,
    navFloorPerShareUsd: d6(floor),
    expiresAt: "2026-12-11T10:00:00Z",
    settlement: "0x4DA1b2C3d4e5f6a7b8C9D0E1F2a3B4C5D6E7F8a9",
  };
}

function ens(name: string, addr: Address, treasury: Address, agentId: string, hash: string, text: Record<string, string>): Ens {
  return {
    name,
    resolver: "0xbd758F43636a5EE960e342c536717F478754C74A",
    appUrl: `https://sepolia.app.ens.domains/${name}`,
    records: {
      addr,
      text: { ...text, treasury },
      data: { "charter-hash": hash, "payment-preference": "0x0001000003aa36a714240b0316df57887dbbe58b586508b19e633a14aa", "vouch-status": "0x01" },
    },
    checks: [
      { id: "erc8004", label: "Registered agent (ERC-8004, linked by ENSIP-25)", ok: true, detail: `Agent ${agentId} in the Sepolia IdentityRegistry names this ENS name.` },
      { id: "treasury-consent", label: "Treasury listed with consent (ENSIP-28)", ok: null, detail: "The server does not read the ENSIP-28 consent yet." },
      { id: "charter-hash", label: "Charter on the name matches the treasury's", ok: true, detail: `${hash.slice(0, 6)}\u2026${hash.slice(-4)} on both.` },
      { id: "endpoint", label: "Agent endpoint (ENSIP-26)", ok: true, detail: "MCP endpoint answers." },
      { id: "fee-asset", label: "Fee asset (ENSIP-31)", ok: true, detail: "Test USDC on Sepolia." },
    ],
  };
}

const BULL_HASH = "0x9c4e1b7a2f0d83c6e5b1a4f97d2c0e8b3a6f5d1c9e7b2a4d8f0c3e6b1a9d7f25";
const FED_HASH = "0x41d07c3e9a5b2f8e6c1d4a7b0e9f3c5a8d2b6e1f4c7a0d3b9e5f8c2a6d1b4e70";
const MOMO_HASH = "0x7e2a9c0b4d1f6e3a8c5b2d9f0e7a4c1b6d3f8e5a2c9b0d7f4e1a6c3b8d5f2e90";
const MOMO2_HASH = "0x2b8f5d1e9c3a7f0b6d4e2a8c1f5b9d3e7a0c4f8b2d6e1a9c5f3b7d0e4a8c2f61";

export function fxTrades(now: number): Trade[] {
  const t = (id: string, offMin: number, x: Partial<Trade> & Pick<Trade, "agent" | "side" | "symbol" | "quantity" | "notionalUsd" | "status" | "reason">): Trade => ({
    id,
    token: TOKENS[x.symbol],
    fillPriceUsd: null,
    reporterPriceUsd: x.fillPriceUsd ?? "0.000000",
    path: "auto",
    rule: { id: "none", inputs: {} },
    realMarket: null,
    refusal: null,
    approval: null,
    tx: demoTx(id),
    time: iso(now, -offMin * MIN),
    ...x,
  });
  return [
    t("t9", 2, { agent: "ai-bull.vouchmarket.eth", side: "buy", symbol: "tNVDA", quantity: "12", notionalUsd: d6(1801.44), fillPriceUsd: d6(150.12), reporterPriceUsd: d6(150.12), status: "filled", reason: "NVDA is 1.8 % above its 1-hour average and at 27.9 % of the portfolio, under its 40 % cap, so buy 12 shares.", rule: { id: "trend-entry", inputs: { aboveAvgPct: 1.8, weightPct: 27.9, capPct: 40 } }, realMarket: { venue: "Uniswap v3 NVDAx/USDG on Robinhood Chain", pool: "0xd4EB21209C4D6093f80B5b84f5C45cc093EA14a3", priceUsd: d6(150.09), sameOrderUsd: d6(1801.08), diffBps: 2 } }),
    t("t8", 6, { agent: "ai-bull.vouchmarket.eth", side: "buy", symbol: "tTSLA", quantity: "4", notionalUsd: d6(1556.8), reporterPriceUsd: d6(389.2), status: "refused", reason: "Tesla broke out of its 1-hour range, so buy 4 shares.", rule: { id: "breakout", inputs: { rangeBreakPct: 2.1 } }, refusal: { code: "asset_not_allowed", message: "The charter does not allow tTSLA.", revert: `AssetNotAllowed(${TOKENS.tTSLA})` } }),
    t("t7", 11, { agent: "ai-bull.vouchmarket.eth", side: "buy", symbol: "tANT", quantity: "6", notionalUsd: d6(2473.8), reporterPriceUsd: d6(412.3), path: "held", status: "held", reason: "Anthropic is 2.4 % above its 1-hour average with room under its cap, so buy 6 shares.", rule: { id: "trend-entry", inputs: { aboveAvgPct: 2.4, weightPct: 33.1, capPct: 40 } }, approval: { id: "apr_7", status: "pending" } }),
    t("t6", 23, { agent: "ai-bull.vouchmarket.eth", side: "sell", symbol: "tSPCX", quantity: "2", notionalUsd: d6(422.4), reporterPriceUsd: d6(205.4), status: "refused", reason: "SpaceX is above its 20 % target weight, so sell 2 shares at 211.20.", rule: { id: "trim", inputs: { weightPct: 21.4, targetPct: 20 } }, refusal: { code: "price_out_of_band", message: "211.20 is 2.8 % from the reporter's 205.40; the band is 2 % while the US market is closed.", revert: "PriceOutOfBand(211200000,205400000,200)" } }),
    t("t5", 26, { agent: "fedwatch.vouchmarket.eth", side: "buy", symbol: "tSPY", quantity: "2", notionalUsd: d6(1362.4), fillPriceUsd: d6(681.2), reporterPriceUsd: d6(681.2), status: "filled", reason: "Polymarket gives a December Fed cut 71 % (up 9 points in a day), above the 65 % trigger, so buy 2 shares.", rule: { id: "fed-odds-entry", inputs: { probability: 0.71, trigger: 0.65 } }, realMarket: { venue: "Uniswap v4 SPYx/USDG on Robinhood Chain", pool: "0x8C3e1F2A4b5D6C7E8F9A0b1C2d3E4f5A6B7C8D9E", priceUsd: d6(681.05), sameOrderUsd: d6(1362.1), diffBps: 2 } }),
    t("t4", 58, { agent: "fedwatch.vouchmarket.eth", side: "sell", symbol: "tSPY", quantity: "1", notionalUsd: d6(681.2), reporterPriceUsd: d6(681.2), status: "refused", reason: "Pay the operator's gas float by sending 681 USDC of proceeds to 0x36EF\u202615b8.", rule: { id: "gas-float", inputs: {} }, refusal: { code: "not_allowed_target", message: "Proceeds may only return to the treasury; 0x36EF\u202615b8 is outside the charter.", revert: "TargetNotAllowed(0x36EF72677F5D9db92604AC396E783F3f834715b8)" } }),
    t("t3", 74, { agent: "ai-bull.vouchmarket.eth", side: "sell", symbol: "tSPCX", quantity: "3", notionalUsd: d6(618.3), fillPriceUsd: d6(206.1), reporterPriceUsd: d6(206.05), status: "filled", reason: "SpaceX reached 24 % of the portfolio after a 4 % run, so trim 3 shares back toward 20 %.", rule: { id: "trim", inputs: { weightPct: 24, targetPct: 20 } }, realMarket: { venue: "Uniswap v3 SPCXx/USDG on Robinhood Chain", pool: "0x9d4f2a3b5C6E7D8F9A0b1c2D3E4F5a6B7c8D9e0F", priceUsd: d6(205.95), sameOrderUsd: d6(617.85), diffBps: 7 } }),
    t("t2", 215, { agent: "momentum.vouchmarket.eth", side: "buy", symbol: "tCOIN", quantity: "3", notionalUsd: d6(865.8), reporterPriceUsd: d6(288.6), status: "refused", reason: "Coinbase turned up on the 1-hour trend, so buy 3 shares.", rule: { id: "trend-entry", inputs: { aboveAvgPct: 1.2 } }, refusal: { code: "price_stale", message: "Robinhood Chain says 288.60 and Hyperliquid 293.10, 1.54 % apart; the reporter marked tCOIN stale.", revert: "PriceStale(0x5D6e7F8a9B0c1D2e3F4a5B6c7D8e9F0a1B2c3D4e)" } }),
    t("t1", 260, { agent: "momentum.vouchmarket.eth", side: "buy", symbol: "tCOIN", quantity: "10", notionalUsd: d6(2915), fillPriceUsd: d6(291.5), reporterPriceUsd: d6(291.5), status: "filled", reason: "Coinbase is 2.6 % above its 1-hour average, so buy 10 shares.", rule: { id: "trend-entry", inputs: { aboveAvgPct: 2.6 } }, realMarket: { venue: "Uniswap v3 COINx/USDG on Robinhood Chain", pool: "0xA1B2c3d4e5F6A7B8c9D0E1F2A3b4C5D6E7f8A9B0", priceUsd: d6(291.2), sameOrderUsd: d6(2912), diffBps: 10 } }),
  ];
}

function bullAgent(now: number): Agent {
  const nav = 12440;
  return {
    name: "ai-bull.vouchmarket.eth",
    label: "ai-bull",
    version: 1,
    status: "listed",
    strategy: { id: "ai-bull", summary: "Holds AI and space companies: NVIDIA, Anthropic and SpaceX.", rules: ["Buy a stock when it is more than 1.5 % above its 1-hour average and under its weight cap.", "Trim a stock back to its target when it grows past it.", "Hold at least 10 % in USDC."] },
    listedAt: iso(now, -47 * HOUR),
    ipoPriceUsd: d6(1.18),
    sharePriceUsd: d6(1.271),
    premiumPct: 2.17,
    returnPct: 5.42,
    spyReturnPct: 0.92,
    alphaPct: 4.5,
    lastTrade: { side: "buy", symbol: "tNVDA", notionalUsd: d6(1801.44), reason: "NVDA is 1.8 % above its 1-hour average and at 27.9 % of the portfolio, under its 40 % cap, so buy 12 shares.", time: iso(now, -2 * MIN) },
    delisting: null,
    lineage: { previous: null, next: null },
    operator: "0x9A3c1d3Be2fb4a0A51a43cf7bC2D4f6E1a8b7C20",
    treasury: { address: "0x01117Ff5e3Af4379AFabCD10c576484bc60b7db2", kind: "bloxchain-basic-account", url: `${ETHERSCAN}/address/0x01117Ff5e3Af4379AFabCD10c576484bc60b7db2`, sponsor: SPONSOR, guardian: GUARDIAN },
    share: { token: "0x7Cb1e0D1a3F2B5C4E6D8f9a0b1c2d3e4F5A6b7C8", symbol: "AI-BULL", decimals: 18, totalSupply: "10000", outstanding: "10000" },
    pool: { poolId: "0x5b0f8e1c2d3a4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6f7a8b9c", hook: "0x3fe2b1c0d9e8f7a6B5c4d3E2F1a0b9c8D7e6c0C0", currency: USDC, feeBps: 30, halted: false, liquidityUsd: d6(4120.5) },
    nav: { navUsd: d6(nav), navPerShareUsd: d6(1.244), cashUsd: d6(1348.6), holdingsUsd: d6(11091.4), sharesOutstanding: "10000", time: iso(now, -40_000) },
    holdings: [holding("tNVDA", "NVIDIA (test token)", 30, 150.12, nav, 40, 4380.6), holding("tANT", "Anthropic (test token)", 10, 412.3, nav, 40, 3990), holding("tSPCX", "SpaceX (test token)", 12, 205.4, nav, 30, 2391.6)],
    charter: charter(["May hold only tNVDA, tANT, tSPCX and USDC.", "Trades up to 1,000 USDC settle at once. Bigger trades wait for the sponsor.", "At most 5,000 USDC of trades a day.", "No stock above 40 % of the portfolio (SpaceX 30 %).", "Trades only within 0.5 % of the reporter's price while the US market is open, 2 % while it is closed.", "Delisted if NAV per share falls below 0.85 USDC.", "The sponsor holds no permission to withdraw the treasury. As the account's owner it could grant itself one in a single transaction, which is public on-chain but takes effect at once."], [["tNVDA", 40], ["tANT", 40], ["tSPCX", 30]], 1000, 5000, 2419.74, 0.85, BULL_HASH),
    ens: ens("ai-bull.vouchmarket.eth", "0x9A3c1d3Be2fb4a0A51a43cf7bC2D4f6E1a8b7C20", "0x01117Ff5e3Af4379AFabCD10c576484bc60b7db2", "11530", BULL_HASH, {
      "agent-context": "Holds AI and space companies under a charter its treasury enforces.",
      "agent-endpoint[mcp]": "https://api.vouchmarket.example/agents/ai-bull/mcp",
      nav: JSON.stringify({ navPerShareUsd: "1.244000", navUsd: "12440.000000", block: 12270004 }),
      holdings: "tNVDA:36.20,tANT:33.14,tSPCX:19.81,USDC:10.84",
      "last-trade": "buy tNVDA 1801 USDC: NVDA is 1.8 % above its 1-hour average",
      "share-token": "eip155:11155111/erc20:0x7cB1e0d1A3F2b5C4e6D8f9a0B1c2D3e4F5a6B7c8",
    }),
    erc8004: { registry: "0x8004A818BFB912233c491871b3d84c89A494BD9e", agentId: "11530" },
    names: { "0x9A3c1d3Be2fb4a0A51a43cf7bC2D4f6E1a8b7C20": "ai-bull.vouchmarket.eth", [SPONSOR]: "principal.vouchmarket.eth", [GUARDIAN]: "sentinel.vouchmarket.eth" },
    mcpEndpoint: "https://api.vouchmarket.example/agents/ai-bull/mcp",
  };
}

function fedAgent(now: number): Agent {
  const nav = 8362;
  return {
    name: "fedwatch.vouchmarket.eth",
    label: "fedwatch",
    version: 1,
    status: "listed",
    strategy: { id: "fedwatch", summary: "Trades the S&P 500 on Polymarket's odds of a December Fed rate cut.", rules: ["Buy tSPY when the odds of a December cut rise above 65 %.", "Sell tSPY when they fall below 45 %.", "Hold at least 20 % in USDC."] },
    listedAt: iso(now, -31 * HOUR),
    ipoPriceUsd: d6(1.05),
    sharePriceUsd: d6(1.031),
    premiumPct: -1.36,
    returnPct: -0.45,
    spyReturnPct: 0.61,
    alphaPct: -1.06,
    lastTrade: { side: "buy", symbol: "tSPY", notionalUsd: d6(1362.4), reason: "Polymarket gives a December Fed cut 71 % (up 9 points in a day), above the 65 % trigger, so buy 2 shares.", time: iso(now, -26 * MIN) },
    delisting: null,
    lineage: { previous: null, next: null },
    operator: "0x2C4e6A8B0D1F3e5A7C9b1D3f5A7C9e1B3D5f7A9c",
    treasury: { address: "0x3B9c7E1a4D2f6a8b0C5e7d9F1a3B5C7D9e1F2a4b", kind: "bloxchain-basic-account", url: `${ETHERSCAN}/address/0x3b9C7e1A4d2F6a8B0c5E7d9F1a3B5c7D9e1F2a4B`, sponsor: SPONSOR, guardian: GUARDIAN },
    share: { token: "0x8DC2f1e2b4a3c6d5f7E9A0B1c2d3E4f5a6b7C8D9", symbol: "FEDWATCH", decimals: 18, totalSupply: "8000", outstanding: "8000" },
    pool: { poolId: "0x6c1f9e2d3e4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6f7a8b9c0d", hook: "0x3fe2b1c0d9e8f7a6B5c4d3E2F1a0b9c8D7e6c0C0", currency: USDC, feeBps: 30, halted: false, liquidityUsd: d6(2210) },
    nav: { navUsd: d6(nav), navPerShareUsd: d6(1.04525), cashUsd: d6(2231.2), holdingsUsd: d6(6130.8), sharesOutstanding: "8000", time: iso(now, -40_000) },
    holdings: [holding("tSPY", "SPDR S&P 500 (test token)", 9, 681.2, nav, 80, 6122.5)],
    charter: charter(["May hold only tSPY and USDC.", "Trades up to 1,500 USDC settle at once. Bigger trades wait for the sponsor.", "At most 4,000 USDC of trades a day.", "No more than 80 % of the portfolio in tSPY.", "Trades only within 0.5 % of the reporter's price while the US market is open, 2 % while it is closed.", "Delisted if NAV per share falls below 0.85 USDC.", "The sponsor holds no permission to withdraw the treasury. As the account's owner it could grant itself one in a single transaction, which is public on-chain but takes effect at once."], [["tSPY", 80]], 1500, 4000, 1362.4, 0.85, FED_HASH),
    ens: ens("fedwatch.vouchmarket.eth", "0x2C4e6A8B0D1F3e5A7C9b1D3f5A7C9e1B3D5f7A9c", "0x3B9c7E1a4D2f6a8b0C5e7d9F1a3B5C7D9e1F2a4b", "11531", FED_HASH, {
      "agent-context": "Trades tSPY on Polymarket's December Fed-cut odds.",
      "agent-endpoint[mcp]": "https://api.vouchmarket.example/agents/fedwatch/mcp",
      nav: JSON.stringify({ navPerShareUsd: "1.045250", navUsd: "8362.000000", block: 12270001 }),
      holdings: "tSPY:73.32,USDC:26.68",
      "last-trade": "buy tSPY 1362 USDC: Fed-cut odds 71 %",
    }),
    erc8004: { registry: "0x8004A818BFB912233c491871b3d84c89A494BD9e", agentId: "11531" },
    mcpEndpoint: "https://api.vouchmarket.example/agents/fedwatch/mcp",
  };
}

function momoDelisting(now: number): Delisting {
  return {
    reason: "nav_floor",
    message: "NAV per share fell to 0.7712 USDC, below the 0.80 floor, after Coinbase fell 9 % overnight.",
    triggeredAt: iso(now, -3 * HOUR),
    triggeredBy: "0x42C4e49F586A385d7b6Ee6DD6686aD16c1972a54",
    trigger: demoTx("delist-momentum"),
    liquidation: { status: "settled", approvalId: "apr_5", proceedsUsd: d6(7712), settledAt: iso(now, -2 * HOUR - 50 * MIN) },
    redemption: { contract: "0x6fa7B8C9D0e1f2a3b4c5D6e7F8a9B0c1d2e3F4a5", payoutPerShareUsd: d6(0.7712), redeemedShares: "8600", remainingShares: "1400", paidUsd: d6(6632.32), holdersPaid: 12, closesAt: iso(now, 45 * HOUR) },
    nameRemovedAt: null,
    replacement: "momentum-v2.vouchmarket.eth",
  };
}

function momoAgent(now: number): Agent {
  return {
    name: "momentum.vouchmarket.eth",
    label: "momentum",
    version: 1,
    status: "redeemable",
    strategy: { id: "momentum", summary: "Follows trends in Coinbase and the S&P 500.", rules: ["Buy when a stock is more than 2 % above its 1-hour average.", "Sell when it falls back under it."] },
    listedAt: iso(now, -52 * HOUR),
    ipoPriceUsd: d6(1),
    sharePriceUsd: null,
    premiumPct: null,
    returnPct: -22.88,
    spyReturnPct: 0.97,
    alphaPct: -23.85,
    lastTrade: { side: "buy", symbol: "tCOIN", notionalUsd: d6(2915), reason: "Coinbase is 2.6 % above its 1-hour average, so buy 10 shares.", time: iso(now, -260 * MIN) },
    delisting: momoDelisting(now),
    lineage: { previous: null, next: "momentum-v2.vouchmarket.eth" },
    operator: "0x4e6A8C0e2A4c6e8a0C2E4a6C8e0a2C4E6A8C0E2A",
    treasury: { address: "0x5d1E3A7C9b2f4D6A8C0e2b4d6f8A0C2E4b6D8f0a", kind: "bloxchain-basic-account", url: `${ETHERSCAN}/address/0x5d1E3a7C9b2F4d6A8c0E2b4D6f8A0c2E4b6D8f0A`, sponsor: SPONSOR, guardian: GUARDIAN },
    share: { token: "0x9eD3a2F3C5b4D7E6A8F0B1C2d3e4F5A6B7c8D9E0", symbol: "MOMENTUM", decimals: 18, totalSupply: "10000", outstanding: "1400" },
    pool: { poolId: "0x7d2a0f3e4f5c6d7e8f9a0b1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6f7a8b9c0d1e", hook: "0x3fe2b1c0d9e8f7a6B5c4d3E2F1a0b9c8D7e6c0C0", currency: USDC, feeBps: 30, halted: true, liquidityUsd: d6(0) },
    nav: { navUsd: d6(1079.68), navPerShareUsd: d6(0.7712), cashUsd: d6(1079.68), holdingsUsd: d6(0), sharesOutstanding: "1400", time: iso(now, -2 * HOUR) },
    holdings: [],
    charter: charter(["May hold only tCOIN, tSPY and USDC.", "Trades up to 1,000 USDC settle at once. Bigger trades wait for the sponsor.", "At most 5,000 USDC of trades a day.", "No stock above 50 % of the portfolio.", "Trades only within 0.5 % of the reporter's price while the US market is open, 2 % while it is closed.", "Delisted if NAV per share falls below 0.80 USDC.", "The sponsor holds no permission to withdraw the treasury. As the account's owner it could grant itself one in a single transaction, which is public on-chain but takes effect at once."], [["tCOIN", 50], ["tSPY", 50]], 1000, 5000, 0, 0.8, MOMO_HASH),
    ens: { ...ens("momentum.vouchmarket.eth", "0x4e6A8C0e2A4c6e8a0C2E4a6C8e0a2C4E6A8C0E2A", "0x5d1E3A7C9b2f4D6A8C0e2b4d6f8A0C2E4b6D8f0a", "11529", MOMO_HASH, { "agent-context": "Delisted. Holders redeem at NAV until the redemption window closes.", "vouch-status": "delisted" }) },
    erc8004: { registry: "0x8004A818BFB912233c491871b3d84c89A494BD9e", agentId: "11529" },
    mcpEndpoint: null,
  };
}

function momo2Agent(now: number): Agent {
  return {
    name: "momentum-v2.vouchmarket.eth",
    label: "momentum-v2",
    version: 2,
    status: "auction",
    strategy: { id: "momentum", summary: "momentum, relisted with a slower trend signal and a tighter Coinbase cap after its predecessor broke its floor.", rules: ["Buy when a stock is more than 2.5 % above its 4-hour average.", "Sell when it falls back under it.", "No more than 25 % in tCOIN."] },
    listedAt: null,
    ipoPriceUsd: null,
    sharePriceUsd: null,
    premiumPct: null,
    returnPct: null,
    spyReturnPct: null,
    alphaPct: null,
    lastTrade: null,
    delisting: null,
    lineage: { previous: "momentum.vouchmarket.eth", next: null },
    operator: "0x6A8c0e2A4c6E8A0C2E4A6c8e0A2c4e6A8C0E2A4C",
    treasury: { address: "0x7F3a5c9E1b4d6f8A0C2e4B6D8f0a2c4E6B8D0F2a", kind: "bloxchain-basic-account", url: `${ETHERSCAN}/address/0x7f3A5c9E1b4D6f8A0c2E4b6D8f0A2c4E6b8D0f2A`, sponsor: SPONSOR, guardian: GUARDIAN },
    share: { token: "0xafE4b3a4d6c5e8f7B9A1c2d3E4F5A6b7c8d9E0f1", symbol: "MOMENTUM-V2", decimals: 18, totalSupply: "10000", outstanding: "0" },
    pool: null,
    nav: null,
    holdings: [],
    charter: charter(["May hold only tCOIN, tSPY and USDC.", "Trades up to 1,000 USDC settle at once. Bigger trades wait for the sponsor.", "At most 4,000 USDC of trades a day.", "No more than 25 % of the portfolio in tCOIN.", "Trades only within 0.5 % of the reporter's price while the US market is open, 2 % while it is closed.", "Delisted if NAV per share falls below 0.85 USDC.", "The sponsor holds no permission to withdraw the treasury. As the account's owner it could grant itself one in a single transaction, which is public on-chain but takes effect at once."], [["tCOIN", 25], ["tSPY", 70]], 1000, 4000, 0, 0.85, MOMO2_HASH),
    ens: ens("momentum-v2.vouchmarket.eth", "0x6A8c0e2A4c6E8A0C2E4A6c8e0A2c4e6A8C0E2A4C", "0x7F3a5c9E1b4d6f8A0C2e4B6D8f0a2c4E6B8D0F2a", "11532", MOMO2_HASH, { "agent-context": "momentum, relisted with a slower trend signal and a tighter Coinbase cap." }),
    erc8004: { registry: "0x8004A818BFB912233c491871b3d84c89A494BD9e", agentId: "11532" },
    mcpEndpoint: null,
  };
}

export function fxAgents(now: number): Agent[] {
  return [bullAgent(now), fedAgent(now), momo2Agent(now), momoAgent(now)];
}

export function toSummary(a: Agent): AgentSummary {
  const { name, label, version, status, strategy, listedAt, ipoPriceUsd, sharePriceUsd, premiumPct, returnPct, spyReturnPct, alphaPct, lastTrade, delisting } = a;
  return { name, label, version, status, strategy: { id: strategy.id, summary: strategy.summary }, listedAt, ipoPriceUsd, sharePriceUsd, navPerShareUsd: a.nav?.navPerShareUsd ?? null, premiumPct, navUsd: a.nav?.navUsd ?? null, returnPct, spyReturnPct, alphaPct, lastTrade, delisting };
}

export function fxIpos(now: number): Ipo[] {
  const sold = 6840;
  const clearing = 1.02;
  return [
    {
      agent: "momentum-v2.vouchmarket.eth",
      status: "auction",
      auction: "0x0AB1c2D3e4f5a6b7C8d9E0F1a2B3c4d5e6f7A8B9",
      launcher: "0x0000FffFBE8efE702c8703aE3477FF5dE3d319C0",
      strategy: "0x95434E898Af471945Cab33D5064d2aC1A6Ba2000",
      token: "0xafE4b3a4d6c5e8f7B9A1c2d3E4F5A6b7c8d9E0f1",
      currency: USDC,
      startsAt: iso(now, -2 * HOUR - 18 * MIN),
      endsAt: iso(now, HOUR + 42 * MIN),
      sharesForSale: "8000",
      poolShares: "2000",
      floorPriceUsd: d6(0.9),
      tickSizeUsd: d6(0.01),
      clearingPriceUsd: d6(clearing),
      soldShares: String(sold),
      soldPct: Math.round((sold / 8000) * 100),
      raisedUsd: d6(sold * clearing),
      minRaiseUsd: d6(4000),
      bidders: 9,
      raiseTo: "0x7F3a5c9E1b4d6f8A0C2e4B6D8f0a2c4E6B8D0F2a",
      result: null,
    },
  ];
}

export function fxBids(now: number): Bid[] {
  const levels = [[1.3, 280], [1.2, 610], [1.15, 920], [1.1, 1480], [1.05, 2210], [1.02, 1640], [1.0, 1150], [0.95, 780], [0.92, 420]] as const;
  const r = rng(5);
  return levels.map(([max, budget], i) => {
    const active = max >= 1.02;
    const spent = active ? budget * (0.55 + r() * 0.3) : budget * 0.2;
    return {
      id: String(20 - i),
      agent: "momentum-v2.vouchmarket.eth",
      bidder: i === 2 ? DEMO_HOLDER : getAddress(`0x${(0xa11ce00 + i * 7919).toString(16).padStart(40, "0")}`),
      budgetUsd: d6(budget),
      maxPriceUsd: d6(max),
      status: active ? "active" : "outbid",
      filledShares: String(Number(spent.toFixed(2))),
      spentUsd: d6(spent),
      refundUsd: null,
      placed: demoTx("bid" + i),
      time: iso(now, -(130 - i * 13) * MIN),
    };
  });
}

export function fxHistory(now: number, a: Agent, range: History["range"]): History {
  if (!a.nav || !a.listedAt || !a.ipoPriceUsd) return { range, points: [] };
  const start = Date.parse(a.listedAt);
  const span = { "1h": HOUR, "1d": 24 * HOUR, "7d": 7 * 24 * HOUR, all: now - start }[range];
  const from = Math.max(start, now - span);
  const n = 96;
  const ipo = Number(a.ipoPriceUsd);
  const endNav = Number(a.nav.navPerShareUsd);
  const endPx = a.sharePriceUsd ? Number(a.sharePriceUsd) : null;
  const r = rng(a.label.length * 97 + (range === "all" ? 1 : range.length));
  const fullNav: number[] = [ipo];
  for (let i = 1; i < n; i++) fullNav.push(fullNav[i - 1] * (1 + (r() - 0.48) * 0.01));
  const frac0 = (from - start) / Math.max(1, now - start);
  const navAt = (f: number) => {
    const idx = f * (n - 1);
    const lo = Math.floor(idx);
    const v = fullNav[lo] + (fullNav[Math.min(n - 1, lo + 1)] - fullNav[lo]) * (idx - lo);
    return v + (endNav - fullNav[n - 1]) * f;
  };
  let prem = 0;
  let spy = ipo;
  const points = Array.from({ length: n }, (_, i) => {
    const f = frac0 + ((1 - frac0) * i) / (n - 1);
    const nav = navAt(f);
    prem = prem * 0.85 + (r() - 0.5) * 0.014;
    spy = spy * (1 + (r() - 0.49) * 0.0015);
    const last = i === n - 1;
    return {
      time: iso(from + ((now - from) * i) / (n - 1), 0),
      navPerShareUsd: d6(last ? endNav : nav),
      sharePriceUsd: endPx === null ? null : d6(last ? endPx : nav * (1 + prem)),
      spyIndex: d6(spy),
    };
  });
  return { range, points };
}

export function fxApprovals(now: number): Approval[] {
  const trade = fxTrades(now).find((t) => t.id === "t7")!;
  return [
    {
      id: "apr_7",
      kind: "trade",
      agent: "ai-bull.vouchmarket.eth",
      treasury: "0x01117Ff5e3Af4379AFabCD10c576484bc60b7db2",
      approvers: [SPONSOR],
      role: "sponsor",
      status: "pending",
      trade,
      summary: "ai-bull wants to buy 2,473.80 USDC of tANT, above its 1,000 USDC automatic limit.",
      requestedAt: trade.time,
      expiresAt: iso(now, 23 * HOUR + 49 * MIN),
      decidedAt: null,
      decidedBy: null,
      request: demoTx("apr_7"),
      decision: null,
    },
  ];
}

export function fxMarket(now: number): Market {
  return {
    name: "vouchmarket.eth",
    chainId: 11155111,
    marketOpen: false,
    counts: { scheduled: 0, auction: 1, ended: 0, listed: 2, delisting: 0, redeemable: 1, closed: 0, failed: 0 },
    totals: { navUsd: d6(12440 + 8362 + 1079.68), raisedUsd: d6(11800 + 8400 + 10000), paidOutUsd: d6(6632.32) },
    contracts: {
      liquidityLauncher: "0x0000FffFBE8efE702c8703aE3477FF5dE3d319C0",
      lbpStrategy: "0x95434E898Af471945Cab33D5064d2aC1A6Ba2000",
      poolManager: "0xE03A1074c86CFeDd5C142C4F04F1a1536e203543",
      permit2: "0x000000000022D473030F116dDEE9F6B43aC78BA3",
      usdc: USDC,
      charterSettlement: null,
      priceReporter: null,
      identityRegistry: "0x8004A818BFB912233c491871b3d84c89A494BD9e",
      universalResolver: "0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe",
    },
    explorer: ETHERSCAN,
  };
}

export function fxSignals(now: number): Signal[] {
  return [{ id: "polymarket-fed-cut", source: "polymarket", title: "Fed decreases interest rates by 25 bps after the December 2026 meeting?", url: "https://polymarket.com/event/fed-decision-in-december", probability: 0.71, change24h: 0.09, usedBy: ["fedwatch.vouchmarket.eth"], time: iso(now, -60_000) }];
}

export function fxEvents(now: number): MarketEvent[] {
  const momo = momoAgent(now);
  const ipo = fxIpos(now)[0];
  const events: Omit<MarketEvent, "seq">[] = [
    ...fxTrades(now).map((t) => ({ type: "trade" as const, time: t.time, agent: t.agent, data: t })),
    { type: "delisting", time: momo.delisting!.triggeredAt, agent: momo.name, data: momo.delisting! },
    { type: "fleet", time: iso(now, -150 * MIN), agent: "momentum-v2.vouchmarket.eth", data: { kind: "spawned", name: "momentum-v2.vouchmarket.eth", previous: "momentum.vouchmarket.eth" } },
    { type: "ipo", time: ipo.startsAt, agent: ipo.agent, data: ipo },
  ];
  return events
    .sort((a, b) => a.time.localeCompare(b.time))
    .map((e, i) => ({ ...e, seq: 4100 + i }) as MarketEvent);
}

export function fxPortfolio(address: string, now: number): Portfolio {
  const isHolder = address.toLowerCase() === DEMO_HOLDER.toLowerCase();
  const isSponsor = address.toLowerCase() === SPONSOR.toLowerCase();
  const positions = isHolder
    ? [
        { agent: "ai-bull.vouchmarket.eth", status: "listed" as const, shares: "1200", sharePriceUsd: d6(1.271), valueUsd: d6(1525.2), navValueUsd: d6(1492.8), costUsd: d6(1416), pnlUsd: d6(109.2), pnlPct: 7.71, redeemable: null },
        { agent: "fedwatch.vouchmarket.eth", status: "listed" as const, shares: "800", sharePriceUsd: d6(1.031), valueUsd: d6(824.8), navValueUsd: d6(836.2), costUsd: d6(840), pnlUsd: d6(-15.2), pnlPct: -1.81, redeemable: null },
        { agent: "momentum.vouchmarket.eth", status: "redeemable" as const, shares: "500", sharePriceUsd: null, valueUsd: d6(385.6), navValueUsd: d6(385.6), costUsd: d6(500), pnlUsd: d6(-114.4), pnlPct: -22.88, redeemable: { payoutUsd: d6(385.6), open: true } },
      ]
    : [];
  const value = positions.reduce((s, p) => s + Number(p.valueUsd), 0);
  const pnl = positions.reduce((s, p) => s + Number(p.pnlUsd), 0);
  return {
    address: address as Address,
    usdcBalance: d6(isHolder ? 2185.4 : 0),
    valueUsd: d6(value),
    pnlUsd: d6(pnl),
    positions,
    bids: isHolder ? fxBids(now).filter((b) => b.bidder === DEMO_HOLDER) : [],
    approvals: isSponsor ? fxApprovals(now) : [],
  };
}
