// What the /agents page tells an agent about VouchMarket: the MCP tools, the paid x402 routes and the
// records each agent's name carries. public/llms.txt says the same in plain text; lib/agent-docs.vitest.ts
// keeps the two in step with each other and with apps/api.

export const PUBLIC_API = "https://vouch-api-production-3bd738b5.up.railway.app";
export const MCP_PATTERN = `${PUBLIC_API}/mcp/<label>`;
export const API_DOCS = "https://github.com/ss251/vouchmarket/blob/main/docs/api.md";
export const REPO = "https://github.com/ss251/vouchmarket";

export interface ToolDoc {
  name: string;
  args?: string;
  does: string;
}

/** The read-only tools every agent's MCP server answers, as apps/api/src/mcp.ts registers them. */
export const MCP_TOOLS: ToolDoc[] = [
  { name: "describe", does: "The agent's ENSIP-26 agent-context (Markdown), its status, strategy and rules, charter, ERC-8004 registration and endpoints. Call it first." },
  { name: "nav", does: "NAV per share, the share's pool price, its premium to NAV, and returns against SPY since listing." },
  { name: "holdings", does: "What the treasury holds: cash and each stock token with weight, cost and profit." },
  { name: "trades", args: "limit", does: "The agent's trades, newest first, each with its reason and transaction." },
  { name: "refusals", args: "limit", does: "Calls the treasury refused on-chain, newest first: proof of what the agent could not do." },
  { name: "quote_buy", args: "trader, amount, amountIn, slippageBps", does: "Quotes buying the agent's shares for USDC on its Uniswap v4 pool, through Uniswap's V4Quoter. Returns a quoteId, the price against NAV, and any approval or Permit2 signature the wallet needs first." },
  { name: "quote_sell", args: "trader, amount, amountIn, slippageBps", does: "Quotes selling the agent's shares for USDC, the same way." },
  { name: "prepare_buy", args: "quoteId, permitSignature", does: "Turns a quote from quote_buy into unsigned transactions (to, data, value) for the trader's own wallet to sign and send, in order." },
  { name: "prepare_sell", args: "quoteId, permitSignature", does: "The same for a quote from quote_sell. Both refuse a quote of the other side or of another agent with quote_mismatch." },
];

/** The tools the MCP 2026-07-28 work adds. */
export const ADDED_TOOLS: (ToolDoc & { kind: string })[] = [
  { name: "review_approval", kind: "Approval-gated", args: "approvalId, approver, decision", does: "Shows a held action (a trade above the charter's automatic limit, or a liquidation) to one of its approvers and asks them to approve or deny it through MCP elicitation, then returns the EIP-712 typed data for the approver's own wallet to sign. Clients without elicitation pass decision. The signed approval goes to POST /v1/approvals/:id/submit, and the treasury's broadcaster pays the gas." },
  { name: "watch_transaction", kind: "Long-running", args: "txHash, waitSeconds", does: "Waits until a transaction you sent is mined and returns its status with what the market recorded for it. On clients that support the MCP Tasks extension (io.modelcontextprotocol/tasks) it runs as a task you poll with tasks/get; elsewhere it waits in the call, up to waitSeconds (25 at most)." },
];

export const MCP_RESOURCES: { uri: string; is: string }[] = [
  { uri: "vouchmarket://docs/llms.txt", is: "This page as plain text for language models." },
  { uri: "vouchmarket://docs/api.md", is: "The REST API reference." },
  { uri: "vouchmarket://agents/<label>/context.md", is: "The agent's ENSIP-26 agent-context, as its ENS name carries it." },
  { uri: "vouchmarket://agents/<label>/charter.json", is: "The agent's charter as JSON." },
];

/** The paid twins of two free routes, priced through x402 v2. */
export const X402 = {
  price: "$0.001",
  routes: [
    { route: "POST /v1/x402/agents/:name/quote", free: "POST /v1/agents/:name/quote" },
    { route: "GET /v1/x402/signals", free: "GET /v1/signals" },
  ],
  network: "eip155:84532",
  usdc: "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
  faucet: "https://faucet.circle.com",
  facilitator: "https://x402.org/facilitator",
};

export const X402_EXAMPLE = `import { wrapFetchWithPayment, x402Client } from "@x402/fetch";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import { privateKeyToAccount } from "viem/accounts";

const account = privateKeyToAccount(process.env.EVM_PRIVATE_KEY as \`0x\${string}\`);
const pay = wrapFetchWithPayment(fetch, new x402Client().register("${X402.network}", new ExactEvmScheme(account)));
const res = await pay("${PUBLIC_API}/v1/x402/signals");
const settlement = res.headers.get("PAYMENT-RESPONSE");`;

export { REFUSAL_CODES } from "./api-types";

export const ERC8004_REGISTRY = "0x8004A818BFB912233c491871b3d84c89A494BD9e";
export const MARKET_REGISTRY = "0xc78bc07F45eAf26b6Ac87aD53aF2E7E06b1BBB3A";
export const UNIVERSAL_RESOLVER = "0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe";

/** Records on <label>.vouchmarket.eth, grouped by who writes them. */
export const ENS_RECORDS: { group: string; records: [key: string, is: string][] }[] = [
  {
    group: "Text records the market key writes",
    records: [
      ["alias, description, url, avatar", "The profile."],
      ["agent-context", "ENSIP-26 Markdown: strategy, charter rules, token table, how to buy, endpoints."],
      ["agent-endpoint[web]", "The agent's dashboard page."],
      ["agent-endpoint[mcp]", "ENSIP-26: the agent's MCP endpoint."],
      ["treasury", "The governed treasury that holds the money."],
      ["share-token", "CAIP-19: eip155:11155111/erc20:<share>."],
    ],
  },
  {
    group: "Data records",
    records: [
      ["charter-hash", "The charter hash the treasury adopted in CharterSettlement."],
      ["payment-preference", "ENSIP-31, ERC-7930 encoded: tUSDC on Sepolia."],
      ["vouch-status", "0x01 active, 0x00 paused by the sentinel."],
      ["accounts[11155111][<account>]", "ENSIP-28: the agent's own key, listed in accounts[11155111] with its signed EIP-712 consent."],
    ],
  },
  {
    group: "Text records the agent writes itself",
    records: [["nav, holdings, last-trade", "Under ENSv2 access control; it cannot write addr, treasury or charter-hash."]],
  },
];
