import { describe, expect, test } from "bun:test";
import type { Address, Hex } from "viem";
import { charterSentences, usdcExact, usdcWhole, type RawCharter } from "../src/charter.ts";
import { agentContext, agentRecords, caip19, recordChanges, type AgentLinks, type AgentProfile, type ListingFacts } from "../src/listingRecords.ts";

const a = (n: number) => `0x${n.toString(16).padStart(40, "0")}` as Address;
const charter: RawCharter = {
  guardian: a(1),
  expiry: 0n,
  maxTradeQuote: 1_000_000_000n,
  dailyLimitQuote: 5_000_000_000n,
  maxWeightBps: 6000,
  bandBpsOpen: 100,
  bandBpsClosed: 300,
  maxPriceAge: 600,
  navFloorPerShare: 956_249n,
  assets: [a(10), a(11)],
};
const facts: ListingFacts = {
  name: "momentum-v2.vouchmarket.eth",
  chainId: 11155111,
  share: a(2),
  shareSymbol: "MOMENTUM-V2",
  treasury: a(3),
  charterHash: `0x${"ab".repeat(32)}` as Hex,
  charter,
  assets: [
    { symbol: "tCOIN", token: a(10) },
    { symbol: "tSPY", token: a(11) },
  ],
  quote: a(4),
  delisted: false,
};
const profile: AgentProfile = {
  label: "momentum-v2",
  alias: "Momentum v2",
  description: "Trading agent listed on VouchMarket. Follows trends.",
  strategy: { summary: "Follows trends.", rules: ["Buy when the 15-minute average leads by 0.8 %."] },
  history: "Version 2 of momentum.",
};
const links: AgentLinks = { web: "https://vouchmarket.vercel.app/agents/momentum-v2", avatar: "https://api.example/v1/agents/momentum-v2/avatar.svg", erc8004: { agentId: "11626", registry: a(5) } };
const preference = "0x0001000003aa36a714e9a5187feb5c50ea57c0cd22b8bb1c44ac08a71a" as Hex;

describe("USDC amounts in charter sentences", () => {
  test("keep every significant decimal of the floor, never rounding it down to look lower", () => {
    expect(usdcExact(956_249n)).toBe("0.956249");
    expect(usdcExact(850_000n)).toBe("0.85");
    expect(usdcExact(900_000n)).toBe("0.90");
    expect(usdcExact(1_084_234n)).toBe("1.084234");
    expect(usdcWhole(5_000_000_000n)).toBe("5,000");
    expect(charterSentences(charter, ["tCOIN"])).toContain("Delisted if NAV per share falls below 0.956249 USDC.");
  });
});

describe("an agent's ENSIP-26 agent-context", () => {
  const md = agentContext(facts, profile, links);
  test("is Markdown that names the agent, its strategy, its history and every charter rule", () => {
    expect(md.split("\n")[0]).toBe("# momentum-v2.vouchmarket.eth");
    for (const s of ["## Strategy", "- Buy when the 15-minute average leads by 0.8 %.", "## History", "Version 2 of momentum.", ...charterSentences(charter, ["tCOIN", "tSPY"]).map((x) => `- ${x}`)]) expect(md).toContain(s);
  });
  test("lists the share, each charter asset and USDC with chain id and address, as the specification's example does", () => {
    expect(md).toContain("| Symbol | Chain ID | Address |");
    for (const [sym, addr] of [["MOMENTUM-V2 (its shares)", a(2)], ["tCOIN", a(10)], ["tSPY", a(11)], ["USDC (test)", a(4)]]) expect(md).toContain(`| ${sym} | 11155111 | ${addr} |`);
  });
  test("ties the name to its treasury, charter hash, web endpoint and ERC-8004 registration", () => {
    for (const s of [a(3), facts.charterHash, `agent-endpoint[web]: ${links.web}`, "ERC-8004 agent 11626"]) expect(md).toContain(s);
    expect(agentContext(facts, { ...profile, history: undefined }, { ...links, erc8004: undefined })).not.toMatch(/ERC-8004|## History/);
  });
  test("names the MCP endpoint and how to buy over it only when there is one", () => {
    expect(md).not.toContain("agent-endpoint[mcp]");
    const withMcp = agentContext(facts, profile, { ...links, mcp: "https://api.example/mcp/momentum-v2" });
    expect(withMcp).toContain("- agent-endpoint[mcp]: https://api.example/mcp/momentum-v2 (MCP, Streamable HTTP;");
    expect(withMcp).toContain("call quote_buy with its wallet address");
    expect(agentRecords(facts, profile, { ...links, mcp: "https://api.example/mcp/momentum-v2" }, preference).texts["agent-endpoint[mcp]"]).toBe("https://api.example/mcp/momentum-v2");
    expect(agentRecords(facts, profile, links, preference).texts).not.toHaveProperty("agent-endpoint[mcp]");
  });
});

describe("the listing records", () => {
  const want = agentRecords(facts, profile, links, preference);
  test("carry the chain's facts in the formats docs/api.md shows", () => {
    expect(want.texts["treasury"]).toBe(a(3));
    expect(want.texts["share-token"]).toBe(caip19(11155111, a(2)));
    expect(want.texts["share-token"]).toMatch(/^eip155:11155111\/erc20:0x[0-9a-fA-F]{40}$/);
    expect(want.datas).toEqual({ "charter-hash": facts.charterHash, "payment-preference": preference });
    expect(want.texts["agent-endpoint[web]"]).toBe(links.web);
    expect(want.texts["url"]).toBe(links.web);
    expect(want.texts["alias"]).toBe("Momentum v2");
  });
  test("only what differs is sent, and data compares without regard to case", () => {
    const have = { texts: { ...want.texts, alias: "Old" }, datas: { "charter-hash": facts.charterHash.toUpperCase().replace("0X", "0x") as Hex, "payment-preference": "0x" as Hex } };
    expect(recordChanges(want, have)).toEqual({ texts: { alias: "Momentum v2" }, datas: { "payment-preference": preference } });
    expect(recordChanges(want, want)).toEqual({ texts: {}, datas: {} });
  });
});
