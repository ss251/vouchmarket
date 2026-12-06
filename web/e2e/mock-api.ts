import { createServer, type ServerResponse } from "node:http";
import { ApiError, fixtureGet } from "../lib/api";
import type { Bid, Ipo, MarketEvent, Portfolio, Price, Trade } from "../lib/api-types";
import { DEMO_HOLDER, fxAgents, fxApprovals, fxIpos, fxTrades } from "../lib/fixtures";
import { decodeFunctionData, encodeAbiParameters, encodeFunctionResult, hexToBytes, namehash, parseAbi, zeroAddress, type Address, type Hex } from "viem";
import { UNIVERSAL_RESOLVER, registrationKey } from "../lib/ens-live";
import type { Agent } from "../lib/api-types";

// A stand-in for the VouchMarket API on :18791: GETs answer from the fixtures, prepare routes return
// canned transactions, so the dashboard's write flows run end to end against a stub wallet. The /__ routes
// let a test push a trade onto the stream, send one record several times, refuse the stream, or make the demo
// holder's bids claimable.
const port = Number(process.env.MOCK_API_PORT ?? 18791);
const USDC = "0x240b0316Df57887DBBE58b586508b19e633a14aa";
const tx = (step: string, description: string) => ({ step, description, to: USDC, data: "0x095ea7b3", value: "0" });
const asOf = () => ({ block: 12270011, time: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"), stale: false });

// Principal-granted permissions: one in-memory list, filled by POST /v1/permissions, a buy pushed by /__permission-trade.
const SESSION = "0x3Fbe8E068c42560A489023F05E7D4f87Fa0419b4";
const TUSDC = "0xe9a5187Feb5C50EA57C0CD22B8Bb1c44aC08a71A";
const DELEGATION_MANAGER = "0xdb9B1e94B5b69Df7e401DDbedE43491141047dB3";
type MockGrant = Record<string, unknown> & { id: string; principal: string; trades: unknown[]; refusals: unknown[] };
const grants: MockGrant[] = [];
// Set by /__state { permissionNotUpgraded: true }: new grants come from an account MetaMask has not upgraded.
const permState = { notUpgraded: false };
const permissionsConfig = { chainId: 11155111, standard: "erc-7715", delegationManager: DELEGATION_MANAGER, token: { address: TUSDC, symbol: "tUSDC", decimals: 6 }, sessionImplementation: "0x63c0c19a282a1B52b07dD5a65b58948A07DAE32B", agents: [{ address: SESSION, name: "buyer.vouchmarket.eth", description: "Buys agent shares with your permission." }], wallet: { allowance: "MetaMask 13.32.1 or later", periodic: "MetaMask 13.23.0 or later" }, maxDurationSeconds: 2592000 };
function permissionsGet(url: URL): unknown {
  if (url.pathname === "/v1/permissions/config") return permissionsConfig;
  const principal = url.searchParams.get("principal")?.toLowerCase();
  return grants.filter((g) => !principal || g.principal.toLowerCase() === principal);
}
function registerGrant(b: Record<string, string>): MockGrant {
  // One live grant per session: a page that registers the session's permission twice, as a re-render or a
  // restored copy does, must not show the person two identical rows. The later context wins.
  const existing = grants.find((g) => g.session === SESSION && !g.revoked);
  if (existing) {
    existing.context = b.context;
    return existing;
  }
  const now = Date.now();
  const g: MockGrant = { id: "0x" + String(grants.length + 1).padStart(64, "a"), standard: "erc-7715", kind: "allowance", chainId: 11155111, principal: "0x6F7B40Bdc6BcF6963c84d411bf3388E104A1C1c4", session: SESSION, sessionName: "buyer.vouchmarket.eth", agent: "ai-bull.vouchmarket.eth", token: TUSDC, tokenSymbol: "tUSDC", capUsd: "50.000000", spentUsd: "0.000000", remainingUsd: "50.000000", periodSeconds: null, startsAt: new Date(now).toISOString(), expiresAt: new Date(now + 86_400_000).toISOString(), revoked: false, status: "active", principalReady: !permState.notUpgraded, delegationManager: DELEGATION_MANAGER, context: b.context, grantedAt: new Date(now).toISOString(), trades: [], refusals: [], checkedAt: new Date(now).toISOString() };
  grants.unshift(g);
  return g;
}

const state = { streamDown: false, streamSilent: false, claimable: false, fresh: false, noSharePrice: false, noErc8004: false, erc8004Inactive: false, liveDetails: false, emitted: [] as MarketEvent[], trades: [] as Trade[], clients: new Set<ServerResponse>() };

function push(type: MarketEvent["type"], agent: string, data: unknown, time = asOf().time): MarketEvent {
  const event = { seq: 4200 + state.emitted.length, type, time, agent, data } as MarketEvent;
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

// What production sent on 5 Dec 2026: a delisting again as holders redeem, one liquidation sale from two logs of
// one transaction, and a listing from both the fleet and a re-index that stamped the IPO with the time it ran.
function emitRepeats(): MarketEvent[] {
  const now = Date.now();
  const at = (min: number) => new Date(now - min * 60_000).toISOString().replace(/\.\d{3}Z$/, "Z");
  const momentum = "momentum.vouchmarket.eth";
  const delisting = fxAgents(now).find((a) => a.name === momentum)!.delisting!;
  const redeemed = (holdersPaid: number, paidUsd: string) => push("delisting", momentum, { ...delisting, redemption: { ...delisting.redemption!, holdersPaid, paidUsd } }, at(20 - holdersPaid));
  const hash = "0xf7e05313c13e86332ea17ee119efeaf914f812b7617a3cc9f5fa1dae00bcc663";
  const base = fxTrades(now).find((t) => t.agent === momentum && t.status === "filled") as Trade;
  const sale = (log: number, path: Trade["path"], reason: string): Trade => ({
    ...base, id: `${hash}:${log}`, side: "sell", symbol: "tCOIN", quantity: "21.348257702297573035", notionalUsd: "1980.581282", fillPriceUsd: "92.774844",
    path, status: "filled", reason, realMarket: null, tx: { hash, block: 12270845, url: `https://sepolia.etherscan.io/tx/${hash}` }, time: at(120),
  });
  const sales = [sale(299, "auto", "Sold 21.3483 tCOIN for 1,980.58 USDC at 92.77."), sale(300, "liquidation", "The guardian sold the whole tCOIN balance after delisting.")];
  state.trades.unshift(...sales);
  const fedwatch = "fedwatch.vouchmarket.eth";
  const ipo = fxIpos(now)[0];
  return [
    redeemed(13, "7016.000000"),
    redeemed(14, "7400.000000"),
    ...sales.map((t) => push("trade", momentum, t, t.time)),
    push("fleet", fedwatch, { kind: "listed", name: fedwatch, previous: null }, at(300)),
    push("ipo", fedwatch, { ...ipo, agent: fedwatch, status: "listed", soldShares: ipo.sharesForSale, soldPct: 100 }),
  ];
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
  if (state.liveDetails && url.pathname === "/v1/agents/ai-bull") {
    const a = data as unknown as Agent;
    const detail: Record<string, string> = {
      "treasury-consent": "The agent's own key 0xe178F052f59F8537131F10608F96575beFA847F7 is listed with its signed consent, valid until 2027-12-04. The treasury is not listed: its Bloxchain account cannot validate a signature under ERC-1271, so it cannot consent.",
      "charter-hash": "0x1b5d...a96b on both.",
      endpoint: "agent-endpoint[mcp] is https://vouch-api-production-3bd738b5.up.railway.app/mcp/ai-bull, this API's MCP server for the agent (Streamable HTTP, read-only tools).",
    };
    return { ...body, data: { ...a, ens: { ...a.ens, checks: a.ens.checks.map((c) => ({ ...c, ok: true, label: c.id === "treasury-consent" ? "Accounts listed with consent (ENSIP-28)" : c.label, detail: detail[c.id] ?? c.detail })) } } };
  }
  if (state.erc8004Inactive && url.pathname === "/v1/agents/ai-bull") return { ...body, data: { ...data, erc8004: { ...(data.erc8004 as object), active: false, url: "https://8004scan.io/agents/sepolia/11530" } } };
  if (state.noErc8004 && url.pathname === "/v1/agents/ai-bull") return { ...body, data: { ...data, erc8004: null } };
  if (state.noSharePrice && url.pathname === "/v1/agents/ai-bull") return { ...body, data: { ...data, sharePriceUsd: null, premiumPct: null } };
  const trades = url.pathname.match(/^\/v1\/agents\/([^/]+)\/trades$/);
  if (trades) return { ...body, data: [...state.trades.filter((t) => t.agent === `${trades[1]}.vouchmarket.eth`), ...(body.data as Trade[])] };
  if (url.pathname === "/v1/events") {
    const types = url.searchParams.get("types")?.split(",");
    const after = Number(url.searchParams.get("after") ?? 0);
    // The fixtures' clock moves with every request, so an emitted delisting takes the trigger time this response
    // serves for the same agent: it is the same delisting, and a later second must not turn it into a second one.
    const served = data.events as MarketEvent[];
    const triggeredAt = new Map(served.flatMap((e) => (e.type === "delisting" ? [[e.agent, e.data.triggeredAt] as const] : [])));
    const mine = state.emitted
      .filter((e) => e.seq > after && (!types || types.includes(e.type)))
      .map((e) => (e.type === "delisting" && triggeredAt.has(e.agent) ? { ...e, data: { ...e.data, triggeredAt: triggeredAt.get(e.agent)! } } : e));
    const events = [...served, ...mine];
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
    Object.assign(state, { streamDown: false, streamSilent: false, claimable: false, fresh: false, noSharePrice: false, noErc8004: false, erc8004Inactive: false, liveDetails: false, emitted: [], trades: [] });
    grants.length = 0;
    permState.notUpgraded = false;
    return {};
  },
  "/__permission-trade": () => {
    const g = grants[0]!;
    Object.assign(g, { spentUsd: "20.000000", remainingUsd: "30.000000" });
    g.trades.push({ txHash: "0x" + "7".repeat(64), blockNumber: 12270200, agent: "ai-bull.vouchmarket.eth", spentUsd: "20.000000", shares: "15.62", at: new Date().toISOString() });
    return g;
  },
  "/v1/permissions": (b) => registerGrant(b),
  // A grant redeemed by the session key into its own account: the API reads it as money moved outside a buy.
  "/__permission-moved": () => {
    const now = Date.now();
    grants.unshift({ id: "0x" + "9".repeat(64), standard: "erc-7715", kind: "allowance", chainId: 11155111, principal: "0x6F7B40Bdc6BcF6963c84d411bf3388E104A1C1c4", session: SESSION, sessionName: "buyer.vouchmarket.eth", agent: "ai-bull.vouchmarket.eth", token: TUSDC, tokenSymbol: "tUSDC", capUsd: "50.000000", spentUsd: "0.000000", remainingUsd: "0.000000", periodSeconds: null, startsAt: new Date(now).toISOString(), expiresAt: new Date(now + 86_400_000).toISOString(), revoked: false, status: "spent", principalReady: true, delegationManager: DELEGATION_MANAGER, context: "0x1234", grantedAt: new Date(now).toISOString(), trades: [{ txHash: "0x" + "8".repeat(64), blockNumber: 12270201, agent: "unknown", spentUsd: "0.000000", shares: "0", movedUsd: "50.000000", movedTo: [SESSION], at: new Date(now).toISOString() }], refusals: [], checkedAt: new Date(now).toISOString() });
    return {};
  },
  "/__permission-not-upgraded": () => Object.assign(permState, { notUpgraded: true }) && {},
  "/__permission-upgraded": () => {
    for (const g of grants) g.principalReady = true;
    return {};
  },
  "/__state": (b) => Object.assign(state, b) && {},
  "/__emit": () => emitTrade(),
  "/__emit-ipo": (b) => emitIpo(b.status as Ipo["status"]),
  "/__emit-repeats": () => emitRepeats(),
  "/v1/ipos/momentum-v2/bids/prepare": (b) => ({ chainId: 11155111, transactions: [tx("approve", "Let the auction take your USDC."), tx("bid", `Bid ${b.budgetUsd} USDC.`)], quote: { clearingPriceUsd: "1.020000", estimatedShares: "490.19", estimatedSpendUsd: "500.000000", fillsAtCurrentPrice: true } }),
  "/v1/agents/ai-bull/quote": (b) => ({ quoteId: "q_test", agent: "ai-bull.vouchmarket.eth", side: b.side, inUsd: "250.000000", outShares: "196.62", priceUsd: "1.271500", navPerShareUsd: "1.244000", premiumPct: 2.21, priceImpactPct: 0.08, minOut: b.side === "sell" ? "126.48" : "195.64", route: "Uniswap v4 AI-BULL/USDC", expiresAt: new Date(Date.now() + 30_000).toISOString().replace(/\.\d{3}Z$/, "Z"), permit: { domain: { name: "Permit2" }, types: { PermitSingle: [{ name: "spender", type: "address" }] }, primaryType: "PermitSingle", message: { spender: USDC } }, approval: null }),
  "/v1/swaps/prepare": () => ({ chainId: 11155111, transactions: [tx("swap", "Swap AI-BULL on its v4 pool.")], quote: {} }),
  "/v1/ipos/momentum-v2/claim/prepare": () => ({ chainId: 11155111, transactions: [tx("claim", "Claim your MOMENTUM-V2 shares and refund.")], quote: { bids: 1, shares: "485.40", refundUsd: "12.300000" } }),
  "/v1/agents/momentum/redeem/prepare": () => ({ chainId: 11155111, transactions: [tx("redeem", "Redeem 500 MOMENTUM.")], quote: { shares: "500", payoutPerShareUsd: "0.771200", payoutUsd: "385.600000" } }),
  "/v1/approvals/apr_7/prepare": (b) => ({ approvalId: "apr_7", decision: b.decision, signer: b.signer, typedData: { domain: {}, types: {}, primaryType: "MetaTransaction", message: {} }, summary: "Approve.", expiresAt: new Date(Date.now() + 60_000).toISOString().replace(/\.\d{3}Z$/, "Z") }),
  "/v1/approvals/apr_7/submit": (b) => ({ ...fxApprovals(Date.now())[0], status: b.decision === "approve" ? "approved" : "denied", decision: { hash: "0x" + "ab".repeat(32), block: 12270100, url: "https://sepolia.etherscan.io/tx/0x" + "ab".repeat(32) } }),
};

// A Sepolia JSON-RPC stand-in for ENS reads: the Universal Resolver's findResolver and reverseWithGateways, and one
// resolver whose resolve(name, multicall) answers from the agent fixtures plus each agent's ENSIP-25 key.
const RESOLVER: Address = "0xbd758F43636a5EE960e342c536717F478754C74A";
const PRIMARY: Record<string, string> = {
  "0x9a3c1d3be2fb4a0a51a43cf7bc2d4f6e1a8b7c20": "ai-bull.vouchmarket.eth",
  "0x6f7b40bdc6bcf6963c84d411bf3388e104a1c1c4": "principal.vouchmarket.eth",
};
const ensAbi = parseAbi([
  "function findResolver(bytes name) view returns (address resolver, bytes32 node, uint256 offset)",
  "function reverseWithGateways(bytes lookupAddress, uint256 coinType, string[] gateways) view returns (string primary, address resolver, address reverseResolver)",
  "function resolve(bytes name, bytes data) view returns (bytes)",
  "function multicall(bytes[] data) returns (bytes[] results)",
  "function addr(bytes32 node, uint256 coinType) view returns (bytes)",
  "function text(bytes32 node, string key) view returns (string)",
  "function data(bytes32 node, string key) view returns (bytes)",
]);
function dnsDecode(hex: Hex): string {
  const b = hexToBytes(hex); const labels: string[] = [];
  for (let i = 0; b[i]; i += b[i] + 1) labels.push(new TextDecoder().decode(b.slice(i + 1, i + 1 + b[i])));
  return labels.join(".");
}
function ethCall(to: string, data: Hex): Hex {
  if (to.toLowerCase() === UNIVERSAL_RESOLVER.toLowerCase()) {
    const call = decodeFunctionData({ abi: ensAbi, data });
    if (call.functionName === "findResolver") return encodeFunctionResult({ abi: ensAbi, functionName: "findResolver", result: [RESOLVER, namehash(dnsDecode(call.args[0])), 0n] });
    if (call.functionName === "reverseWithGateways") return encodeFunctionResult({ abi: ensAbi, functionName: "reverseWithGateways", result: [PRIMARY[(call.args[0] as string).toLowerCase()] ?? "", zeroAddress, zeroAddress] });
  }
  const outer = decodeFunctionData({ abi: ensAbi, data });
  if (outer.functionName !== "resolve") throw new Error("unsupported call");
  const label = dnsDecode(outer.args[0]).split(".")[0];
  const agent = (fixtureGet(`/v1/agents/${label}`) as { data: Agent }).data;
  const text: Record<string, string> = { ...agent.ens.records.text, ...(agent.erc8004 ? { [registrationKey(agent.erc8004)]: "1" } : {}) };
  const inner = decodeFunctionData({ abi: ensAbi, data: outer.args[1] });
  const results = (inner.args[0] as Hex[]).map((c) => {
    const r = decodeFunctionData({ abi: ensAbi, data: c });
    if (r.functionName === "addr") return encodeFunctionResult({ abi: ensAbi, functionName: "addr", result: agent.ens.records.addr as Hex });
    if (r.functionName === "text") return encodeFunctionResult({ abi: ensAbi, functionName: "text", result: text[r.args[1] as string] ?? "" });
    return encodeFunctionResult({ abi: ensAbi, functionName: "data", result: (agent.ens.records.data[r.args[1] as string] ?? "0x") as Hex });
  });
  return encodeFunctionResult({ abi: ensAbi, functionName: "resolve", result: encodeAbiParameters([{ type: "bytes[]" }], [results]) });
}
function rpc(body: { id: number; method: string; params: [{ to: string; data: Hex }] }) {
  const result = body.method === "eth_chainId" ? "0xaa36a7" : body.method === "eth_blockNumber" ? "0xbb3a00" : body.method === "eth_call" ? ethCall(body.params[0].to, body.params[0].data) : null;
  return { jsonrpc: "2.0", id: body.id, result };
}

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
      if (url.pathname === "/rpc") {
        const body = JSON.parse(raw);
        return res.end(JSON.stringify(Array.isArray(body) ? body.map(rpc) : rpc(body)));
      }
      const revoke = url.pathname.match(/^\/v1\/permissions\/(0x[0-9a-f]+)\/revoke\/prepare$/);
      if (revoke) {
        const g = grants.find((x) => x.id === revoke[1]);
        if (!g) throw new ApiError(404, "not_found", "No permission.");
        Object.assign(g, { revoked: true, status: "revoked" });
        g.refusals.unshift({ at: new Date().toISOString(), source: "request", agent: "ai-bull.vouchmarket.eth", amountUsd: "10", code: "not_authorized", reason: "The principal revoked this permission." });
        return res.end(JSON.stringify({ data: { chainId: 11155111, transactions: [{ step: "revoke", description: "Revoke the agent's permission.", to: DELEGATION_MANAGER, data: "0x49934047", value: "0" }], quote: { permission: g.id, principal: g.principal } }, asOf: asOf() }));
      }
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
    if (url.pathname.startsWith("/v1/permissions")) return res.end(JSON.stringify({ data: permissionsGet(url), asOf: asOf() }));
    res.end(JSON.stringify(withState(url.pathname + url.search, fixtureGet(url.pathname + url.search) as { data: unknown })));
  } catch (e) {
    const err = e instanceof ApiError ? e : new ApiError(500, "unavailable", String(e));
    res.writeHead(err.status).end(JSON.stringify({ error: { code: err.code, message: err.message, details: err.details } }));
  }
}).listen(port, () => console.log(`mock api on ${port}`));
