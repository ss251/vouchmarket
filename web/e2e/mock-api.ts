import { createServer } from "node:http";
import { ApiError, fixtureGet } from "../lib/api";
import { fxApprovals } from "../lib/fixtures";

// A stand-in for the VouchMarket API on :18791: GETs answer from the fixtures, prepare routes return
// canned transactions, so the dashboard's write flows run end to end against a stub wallet.
const port = Number(process.env.MOCK_API_PORT ?? 18791);
const USDC = "0x240b0316Df57887DBBE58b586508b19e633a14aa";
const tx = (step: string, description: string) => ({ step, description, to: USDC, data: "0x095ea7b3", value: "0" });
const asOf = () => ({ block: 12270011, time: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"), stale: false });

const posts: Record<string, (body: Record<string, string>) => unknown> = {
  "/v1/ipos/momentum-v2/bids/prepare": (b) => ({ chainId: 11155111, transactions: [tx("approve", "Let the auction take your USDC."), tx("bid", `Bid ${b.budgetUsd} USDC.`)], quote: { clearingPriceUsd: "1.020000", estimatedShares: "490.19", estimatedSpendUsd: "500.000000", fillsAtCurrentPrice: true } }),
  "/v1/agents/ai-bull/quote": (b) => ({ quoteId: "q_test", agent: "ai-bull.vouchmarket.eth", side: b.side, inUsd: "250.000000", outShares: "196.62", priceUsd: "1.271500", navPerShareUsd: "1.244000", premiumPct: 2.21, priceImpactPct: 0.08, minOut: "195.64", route: "Uniswap v4 AI-BULL/USDC", expiresAt: new Date(Date.now() + 30_000).toISOString().replace(/\.\d{3}Z$/, "Z"), permit: { domain: { name: "Permit2" }, types: { PermitSingle: [{ name: "spender", type: "address" }] }, primaryType: "PermitSingle", message: { spender: USDC } }, approval: null }),
  "/v1/swaps/prepare": () => ({ chainId: 11155111, transactions: [tx("swap", "Buy AI-BULL with 250 USDC.")], quote: {} }),
  "/v1/agents/momentum/redeem/prepare": () => ({ chainId: 11155111, transactions: [tx("redeem", "Redeem 500 MOMENTUM.")], quote: { shares: "500", payoutPerShareUsd: "0.771200", payoutUsd: "385.600000" } }),
  "/v1/approvals/apr_7/prepare": (b) => ({ approvalId: "apr_7", decision: b.decision, signer: b.signer, typedData: { domain: {}, types: {}, primaryType: "MetaTransaction", message: {} }, summary: "Approve.", expiresAt: new Date(Date.now() + 60_000).toISOString().replace(/\.\d{3}Z$/, "Z") }),
  "/v1/approvals/apr_7/submit": (b) => ({ ...fxApprovals(Date.now())[0], status: b.decision === "approve" ? "approved" : "denied", decision: { hash: "0x" + "ab".repeat(32), block: 12270100, url: "https://sepolia.etherscan.io/tx/0x" + "ab".repeat(32) } }),
};

createServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "content-type");
  res.setHeader("Content-Type", "application/json");
  if (req.method === "OPTIONS") return res.writeHead(204).end();
  const url = new URL(req.url ?? "/", "http://x");
  try {
    if (req.method === "POST") {
      let raw = "";
      for await (const c of req) raw += c;
      const h = posts[url.pathname];
      if (!h) throw new ApiError(404, "not_found", "No such route.");
      return res.end(JSON.stringify({ data: h(JSON.parse(raw || "{}")), asOf: asOf() }));
    }
    if (url.pathname === "/v1/stream") return res.writeHead(204).end();
    res.end(JSON.stringify(fixtureGet(url.pathname + url.search)));
  } catch (e) {
    const err = e instanceof ApiError ? e : new ApiError(500, "unavailable", String(e));
    res.writeHead(err.status).end(JSON.stringify({ error: { code: err.code, message: err.message, details: err.details } }));
  }
}).listen(port, () => console.log(`mock api on ${port}`));
