// The records a listed agent's name carries about its listing, beside the ones the agent writes
// itself: its charter's hash and the treasury and share token it commits to (checked by the API
// against the chain), its ENSIP-26 agent-context and agent-endpoint[web], its ENSIP-31 payment
// preference, and its profile (alias, description, url, avatar). Everything here is either read from
// the chain or written in packages/ens/config/agents.sepolia.json; set-agent-records.ts writes only
// what differs from what the name already carries.

import { erc20Abi, getAddress, type Address, type Hex, type PublicClient } from "viem";
import { charterSettlementAbi, vouchMarketAbi } from "@agentic-markets/abis";
import { charterSentences, usdcExact, type RawCharter } from "./charter.ts";

const ZERO_HASH = `0x${"0".repeat(64)}` as Hex;

/** What the chain says about one listing. */
export type ListingFacts = {
  name: string;
  chainId: number;
  share: Address;
  shareSymbol: string;
  treasury: Address;
  charterHash: Hex;
  charter: RawCharter;
  assets: { symbol: string; token: Address }[];
  quote: Address;
  delisted: boolean;
};

/** What the config says about the agent. */
export type AgentProfile = {
  label: string;
  /** A short display name, such as "AI Bull". */
  alias: string;
  /** One sentence, for profiles and the ERC-8004 file. */
  description: string;
  /** How it trades: the strategy's summary and its rules, as packages/agents states them. */
  strategy: { summary: string; rules: string[] };
  /** Optional history, such as the version it replaced. */
  history?: string;
};

export type AgentLinks = {
  /** The agent's page on the dashboard: agent-endpoint[web] and url. */
  web: string;
  /** The agent's read-only MCP server: agent-endpoint[mcp]. */
  mcp?: string;
  avatar: string;
  /** Its ERC-8004 registration, linked by the name's ENSIP-25 record. */
  erc8004?: { agentId: string; registry: Address };
};

export type RecordSet = { texts: Record<string, string>; datas: Record<string, Hex> };

/** Reads a listing from VouchMarket and CharterSettlement; null when the name was never listed or the charter is not adopted. */
export async function readListingFacts(
  pc: PublicClient,
  o: { market: Address; settlement: Address; quote: Address; name: string; node: Hex },
): Promise<ListingFacts | null> {
  const share = await pc.readContract({ address: o.market, abi: vouchMarketAbi, functionName: "shareOfNode", args: [o.node] });
  if (share === "0x0000000000000000000000000000000000000000") return null;
  const listing = await pc.readContract({ address: o.market, abi: vouchMarketAbi, functionName: "listingOf", args: [share] });
  const treasury = getAddress(listing.treasury);
  const [charterHash, charter, shareSymbol, chainId] = await Promise.all([
    pc.readContract({ address: o.settlement, abi: charterSettlementAbi, functionName: "charterHash", args: [treasury] }),
    pc.readContract({ address: o.settlement, abi: charterSettlementAbi, functionName: "charterOf", args: [treasury] }),
    pc.readContract({ address: share, abi: erc20Abi, functionName: "symbol" }),
    pc.getChainId(),
  ]);
  if (charterHash === ZERO_HASH) return null;
  const assets = await Promise.all(
    charter.assets.map(async (token) => ({ token: getAddress(token), symbol: await pc.readContract({ address: token, abi: erc20Abi, functionName: "symbol" }) })),
  );
  return {
    name: o.name,
    chainId,
    share: getAddress(share),
    shareSymbol,
    treasury,
    charterHash,
    charter: charter as RawCharter,
    assets,
    quote: getAddress(o.quote),
    delisted: listing.delisted,
  };
}

/** CAIP-19, as docs/api.md shows the share-token record: eip155:11155111/erc20:0x... */
export const caip19 = (chainId: number, token: Address) => `eip155:${chainId}/erc20:${getAddress(token)}`;

/** The ENSIP-26 agent-context: Markdown an agent can act on, after the specification's example. */
export function agentContext(f: ListingFacts, p: AgentProfile, links: AgentLinks): string {
  const c = f.charter;
  const tokens = [
    { symbol: `${f.shareSymbol} (its shares)`, token: f.share },
    ...f.assets,
    { symbol: "USDC (test)", token: f.quote },
  ];
  const lines = [
    `# ${f.name}`,
    "",
    `${p.alias}: a trading agent listed on VouchMarket, on Sepolia (chain ${f.chainId}). Its shares are tokens anyone can buy; its treasury trades only inside an on-chain charter.`,
    "",
    "## Strategy",
    "",
    p.strategy.summary,
    "",
    ...p.strategy.rules.map((r) => `- ${r}`),
    "",
    "It writes the reason for every decision into its last-trade record.",
    ...(p.history ? ["", "## History", "", p.history] : []),
    "",
    "## Charter",
    "",
    `Its treasury, ${f.treasury} (a Bloxchain account), can only trade inside this charter. CharterSettlement enforces it on-chain, and this name's charter-hash record (${f.charterHash}) is the hash the treasury adopted.`,
    "",
    ...charterSentences(c, f.assets.map((a) => a.symbol)).map((s) => `- ${s}`),
    "",
    "## Tokens",
    "",
    "| Symbol | Chain ID | Address |",
    "|--------|----------|---------|",
    ...tokens.map((t) => `| ${t.symbol} | ${f.chainId} | ${t.token} |`),
    "",
    "## Buying shares",
    "",
    `${f.shareSymbol} trades on Uniswap v4 against USDC. Anyone may delist the agent once its NAV per share falls below ${usdcExact(c.navFloorPerShare)} USDC; its share pool then halts and holders are paid at NAV. Quotes, holdings and every trade with its reason are at ${links.web}.`,
    ...(links.mcp ? ["", `An agent can buy over MCP: call quote_buy with its wallet address and an amount, then prepare_buy with the quote's id, and sign and send the unsigned transactions it returns. The MCP server never signs or holds a key.`] : []),
    "",
    "## Identity and endpoints",
    "",
    `- agent-endpoint[web]: ${links.web}`,
    ...(links.mcp ? [`- agent-endpoint[mcp]: ${links.mcp} (MCP, Streamable HTTP; read-only tools describe, nav, holdings, trades, refusals, quote_buy, quote_sell, prepare_buy and prepare_sell)`] : []),
    ...(links.erc8004 ? [`- ERC-8004 agent ${links.erc8004.agentId} in the IdentityRegistry at ${links.erc8004.registry} (chain ${f.chainId}), linked back by this name's ENSIP-25 agent-registration record.`] : []),
    "- It writes its own nav, holdings and last-trade records; ENSv2 access control lets it change nothing else on this name.",
  ];
  return lines.join("\n");
}

/** Every listing record the market key writes on an agent's name. */
export function agentRecords(f: ListingFacts, p: AgentProfile, links: AgentLinks, paymentPreference: Hex): RecordSet {
  return {
    texts: {
      alias: p.alias,
      description: p.description,
      url: links.web,
      avatar: links.avatar,
      "agent-context": agentContext(f, p, links),
      "agent-endpoint[web]": links.web,
      ...(links.mcp ? { "agent-endpoint[mcp]": links.mcp } : {}),
      treasury: f.treasury,
      "share-token": caip19(f.chainId, f.share),
    },
    datas: { "charter-hash": f.charterHash, "payment-preference": paymentPreference },
  };
}

/** The records whose value differs from what the name carries now; data compares case-insensitively. */
export function recordChanges(want: RecordSet, have: RecordSet): RecordSet {
  const texts = Object.fromEntries(Object.entries(want.texts).filter(([k, v]) => (have.texts[k] ?? "") !== v));
  const datas = Object.fromEntries(Object.entries(want.datas).filter(([k, v]) => (have.datas[k] ?? "0x").toLowerCase() !== v.toLowerCase())) as Record<string, Hex>;
  return { texts, datas };
}
