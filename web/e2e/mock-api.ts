import { createServer, type ServerResponse } from "node:http";
import { ApiError, fixtureGet } from "../lib/api";
import type { Bid, Ipo, MarketEvent, Portfolio, Price, Trade } from "../lib/api-types";
import { DEMO_HOLDER, fxApprovals, fxIpos, fxTrades } from "../lib/fixtures";

// A stand-in for the VouchMarket API on :18791: GETs answer from the fixtures, prepare routes return
// canned transactions, so the dashboard's write flows run end to end against a stub wallet. The /__ routes
// let a test push a trade onto the stream, refuse the stream, or make the demo holder's bids claimable.
const port = Number(process.env.MOCK_API_PORT ?? 18791);
const USDC = "0x240b0316Df57887DBBE58b586508b19e633a14aa";
const tx = (step: string, description: string) => ({ step, description, to: USDC, data: "0x095ea7b3", value: "0" });
const asOf = () => ({ block: 12270011, time: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"), stale: false });

const state = { streamDown: false, streamSilent: false, claimable: false, fresh: false, noSharePrice: false, emitted: [] as MarketEvent[], trades: [] as Trade[], clients: new Set<ServerResponse>() };

function push(type: MarketEvent["type"], agent: string, data: unknown): MarketEvent {
  const event = { seq: 4200 + state.emitted.length, type, time: asOf().time, agent, data } as MarketEvent;
  state.emitted.push(event);
  for (const c of state.clients) c.write(`id: ${event.seq}\nevent: ${type}\ndata: ${JSON.stringify(event)}\n\n`);
  return event;
}

function emitTrade(): MarketEvent {
  const base = fxTrades(Date.now()).find((t) => t.agent === "ai-bull.vouchmarket.eth" && t.status === "refused") as Trade;
  const trade: Trade = { ...base, id: `trd_live_${state.emitted.length + 1}`, symbol: "tAAPL", reason: "Live test: Apple broke out of its 1-hour range, so buy 3 shares.", time: asOf().time };
  state.trades.unshift(trade);
  return push("trade", trade.agent, trade);
}

function emitIpo(status: Ipo["status"]): MarketEvent {
  const base = fxIpos(Date.now())[0];
  const ended = status === "ended";
  return push("ipo", "ai-bull.vouchmarket.eth", { ...base, agent: "ai-bull.vouchmarket.eth", status, clearingPriceUsd: ended ? "1.139800" : base.floorPriceUsd, soldShares: ended ? base.sharesForSale : "0", soldPct: ended ? 100 : 0, raisedUsd: ended ? "9000.000000" : "0.000000", bidders: ended ? 3 : 0 });
}

function stream(res: ServerResponse, after: number) {
  res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
  res.write("retry: 3000\n\n");
  for (const e of state.emitted.filter((x) => x.seq > after)) res.write(`id: ${e.seq}\nevent: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
  state.clients.add(res);
  res.on("close", () => state.clients.delete(res));
}

function withState(path: string, body: { data: unknown }): unknown {
  const url = new URL(path, "http://x");
  const data = body.data as Record<string, unknown>;
  if (state.fresh) {
    if (url.pathname.startsWith("/v1/ipos/momentum-v2")) throw new ApiError(404, "not_found", "No IPO for momentum-v2.vouchmarket.eth.", { resource: "ipo" });
    if (url.pathname === "/v1/agents" && url.searchParams.get("status") === "listed") return { ...body, data: [] };
    if (url.pathname === "/v1/prices") return { ...body, data: (body.data as Price[]).map((p) => ({ ...p, sources: { ...p.sources, hyperliquid: null } })) };
  }
  if (state.noSharePrice && url.pathname === "/v1/agents/ai-bull") return { ...body, data: { ...data, sharePriceUsd: null, premiumPct: null } };
  if (url.pathname === "/v1/agents/ai-bull/trades") return { ...body, data: [...state.trades, ...(body.data as Trade[])] };
  if (url.pathname === "/v1/events") {
    const types = url.searchParams.get("types")?.split(",");
    const after = Number(url.searchParams.get("after") ?? 0);
    const mine = state.emitted.filter((e) => e.seq > after && (!types || types.includes(e.type)));
    const events = [...(data.events as MarketEvent[]), ...mine];
    return { ...body, data: { events, last: Math.max(data.last as number, ...state.emitted.map((e) => e.seq)) } };
  }
  if (state.claimable && url.pathname.toLowerCase() === `/v1/portfolio/${DEMO_HOLDER.toLowerCase()}`) {
    const p = data as unknown as Portfolio;
    return { ...body, data: { ...p, bids: p.bids.map((b): Bid => ({ ...b, status: "claimable" })) } };
  }
  return body;
}

const posts: Record<string, (body: Record<string, string>) => unknown> = {
  "/__reset": () => {
    for (const c of state.clients) c.end();
    Object.assign(state, { streamDown: false, streamSilent: false, claimable: false, fresh: false, noSharePrice: false, emitted: [], trades: [] });
    return {};
  },
  "/__state": (b) => Object.assign(state, b) && {},
  "/__emit": () => emitTrade(),
  "/__emit-ipo": (b) => emitIpo(b.status as Ipo["status"]),
  "/v1/ipos/momentum-v2/bids/prepare": (b) => ({ chainId: 11155111, transactions: [tx("approve", "Let the auction take your USDC."), tx("bid", `Bid ${b.budgetUsd} USDC.`)], quote: { clearingPriceUsd: "1.020000", estimatedShares: "490.19", estimatedSpendUsd: "500.000000", fillsAtCurrentPrice: true } }),
  "/v1/agents/ai-bull/quote": (b) => ({ quoteId: "q_test", agent: "ai-bull.vouchmarket.eth", side: b.side, inUsd: "250.000000", outShares: "196.62", priceUsd: "1.271500", navPerShareUsd: "1.244000", premiumPct: 2.21, priceImpactPct: 0.08, minOut: b.side === "sell" ? "126.48" : "195.64", route: "Uniswap v4 AI-BULL/USDC", expiresAt: new Date(Date.now() + 30_000).toISOString().replace(/\.\d{3}Z$/, "Z"), permit: { domain: { name: "Permit2" }, types: { PermitSingle: [{ name: "spender", type: "address" }] }, primaryType: "PermitSingle", message: { spender: USDC } }, approval: null }),
  "/v1/swaps/prepare": () => ({ chainId: 11155111, transactions: [tx("swap", "Swap AI-BULL on its v4 pool.")], quote: {} }),
  "/v1/ipos/momentum-v2/claim/prepare": () => ({ chainId: 11155111, transactions: [tx("claim", "Claim your MOMENTUM-V2 shares and refund.")], quote: { bids: 1, shares: "485.40", refundUsd: "12.300000" } }),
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
    if (url.pathname === "/v1/stream") {
      if (state.streamDown) throw new ApiError(503, "unavailable", "The stream is off in this test.");
      if (state.streamSilent) {
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        return res.flushHeaders();
      }
      return stream(res, Number(req.headers["last-event-id"] ?? 0));
    }
    res.end(JSON.stringify(withState(url.pathname + url.search, fixtureGet(url.pathname + url.search) as { data: unknown })));
  } catch (e) {
    const err = e instanceof ApiError ? e : new ApiError(500, "unavailable", String(e));
    res.writeHead(err.status).end(JSON.stringify({ error: { code: err.code, message: err.message, details: err.details } }));
  }
}).listen(port, () => console.log(`mock api on ${port}`));
