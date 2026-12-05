import { AGENT_SORTS, AGENT_STATUSES, APPROVAL_DECISIONS, APPROVAL_STATUSES, HISTORY_RANGES, IPO_STATUSES, REFUSED_CALLS, TRADE_SIDES, TRADE_STATUSES } from "@agentic-markets/api-types";
import type { Agent, AgentSummary, Approval, AgentSort, Ipo } from "@agentic-markets/api-types";
import { avatarSvg } from "./avatar.ts";
import type { Chain } from "./chain.ts";
import type { Clock, Scheduler } from "./clock.ts";
import { ApiException, badRequest, notFound } from "./errors.ts";
import type { EventBus } from "./events.ts";
import {
  csvParam,
  downsample,
  enumParam,
  intParam,
  normalizeAgentName,
  paginate,
  parseAddress,
  parseAmount,
  readBody,
  requireChoice,
  requireHex,
  requireString,
} from "./http.ts";
import { permissionHandlers } from "./permissionRoutes.ts";
import type { PermissionService } from "./permissions.ts";
import type { Preparer } from "./preparer.ts";
import { matches, parseEventFilter } from "./stream.ts";
import type { MarketStore } from "./store.ts";

export interface Deps {
  store: MarketStore;
  bus: EventBus;
  preparer: Preparer | undefined;
  /** Principal-granted agent permissions; absent without a chain. */
  permissions?: PermissionService | undefined;
  /** Reads receipts for GET /v1/transactions/:hash. */
  chain?: Pick<Chain, "receipt"> | undefined;
  clock: Clock;
  scheduler: Scheduler;
  /** The parent name of the fleet, such as `vouchmarket.eth`. */
  parent: string;
}

export interface Ctx {
  req: Request;
  url: URL;
  params: Record<string, string>;
  deps: Deps;
}

/** What a handler returns: data for the envelope, the same with a cursor for a list, a body sent as is, or a finished response. */
export type Reply = { data: unknown; nextCursor?: string | null } | { raw: unknown } | Response;
type Handler = (ctx: Ctx) => Promise<Reply>;

const ok = (data: unknown): Reply => ({ data });
const list = <T>(items: T[], keyOf: (item: T) => string, ctx: Ctx): Reply => {
  const { page, nextCursor } = paginate(items, keyOf, ctx.url.searchParams);
  return { data: page, nextCursor };
};

const num = (value: string | null): number | null => (value === null ? null : Number(value));
/** Descending by a number, empty values last, ties by name. */
const byDesc = (get: (agent: AgentSummary) => number | null) => (a: AgentSummary, b: AgentSummary) => {
  const x = get(a);
  const y = get(b);
  if (x === y) return a.name.localeCompare(b.name);
  if (x === null) return 1;
  if (y === null) return -1;
  return y - x;
};
const SORTS: Record<AgentSort, (a: AgentSummary, b: AgentSummary) => number> = {
  return: byDesc((a) => a.returnPct),
  alpha: byDesc((a) => a.alphaPct),
  nav: byDesc((a) => num(a.navUsd)),
  premium: byDesc((a) => a.premiumPct),
  listed: byDesc((a) => (a.listedAt === null ? null : Date.parse(a.listedAt))),
};

/** Compares two non-negative decimal strings exactly. */
function compareDecimal(a: string, b: string): number {
  const [ai = "", af = ""] = a.split(".");
  const [bi = "", bf = ""] = b.split(".");
  const width = Math.max(af.length, bf.length);
  const x = BigInt(ai + af.padEnd(width, "0"));
  const y = BigInt(bi + bf.padEnd(width, "0"));
  return x < y ? -1 : x > y ? 1 : 0;
}

/** "0.970000" becomes "0.97". */
const trimDecimal = (value: string) => value.replace(/(\.\d*?[1-9])0+$|\.0+$/, "$1");

function agentName(ctx: Ctx, raw = ctx.params["name"]!): string {
  const name = normalizeAgentName(decodeURIComponent(raw), ctx.deps.parent);
  if (name === null) throw notFound("agent", `No agent named ${raw}.`, { name: raw });
  return name;
}

async function agentOr404(ctx: Ctx): Promise<Agent> {
  const name = agentName(ctx);
  const agent = await ctx.deps.store.agent(name);
  if (!agent) throw notFound("agent", `No agent named ${name}.`, { name });
  return agent;
}

async function ipoOr404(ctx: Ctx): Promise<Ipo> {
  const name = agentName(ctx);
  const ipo = await ctx.deps.store.ipo(name);
  if (!ipo) throw notFound("ipo", `No IPO for ${name}.`, { name });
  return ipo;
}

async function approvalOr404(ctx: Ctx): Promise<Approval> {
  const id = ctx.params["id"]!;
  const approval = await ctx.deps.store.approval(id);
  if (!approval) throw notFound("approval", `No approval ${id}.`, { id });
  return approval;
}

function preparerOr503(ctx: Ctx): Preparer {
  if (!ctx.deps.preparer) throw new ApiException("unavailable", "Transactions cannot be prepared right now.");
  return ctx.deps.preparer;
}

const label = (name: string) => name.split(".")[0]!;
const MARKET_NOT_READY = () => new ApiException("unavailable", "The market has not been indexed yet.");

const handlers: Array<{ method: "GET" | "POST"; path: string; handle: Handler }> = [
  { method: "GET", path: "/v1/health", handle: async (c) => ({ raw: await c.deps.store.health() }) },
  {
    method: "GET",
    path: "/v1/ready",
    handle: async (c) => {
      const { block } = await c.deps.store.health();
      if (block === 0) throw new ApiException("unavailable", "The indexer has not finished its first pass.");
      return { raw: { ready: true, block } };
    },
  },
  {
    method: "GET",
    path: "/v1/market",
    handle: async (c) => {
      const market = await c.deps.store.market();
      if (!market) throw MARKET_NOT_READY();
      return ok(market);
    },
  },
  {
    method: "GET",
    path: "/v1/agents",
    handle: async (c) => {
      const p = c.url.searchParams;
      const statuses = csvParam(p, "status", AGENT_STATUSES, AGENT_STATUSES.filter((s) => s !== "closed"));
      const sort = enumParam(p, "sort", AGENT_SORTS, "return");
      const agents = (await c.deps.store.agents()).filter((a) => statuses.includes(a.status)).sort(SORTS[sort]);
      return list(agents, (a) => a.name, c);
    },
  },
  { method: "GET", path: "/v1/agents/:name", handle: async (c) => ok(await agentOr404(c)) },
  {
    method: "GET",
    path: "/v1/agents/:name/holdings",
    handle: async (c) => {
      const agent = await agentOr404(c);
      return ok({ cashUsd: agent.nav?.cashUsd ?? "0.000000", holdings: agent.holdings });
    },
  },
  { method: "GET", path: "/v1/agents/:name/charter", handle: async (c) => ok((await agentOr404(c)).charter) },
  { method: "GET", path: "/v1/agents/:name/ens", handle: async (c) => ok((await agentOr404(c)).ens) },
  {
    method: "GET",
    path: "/v1/agents/:name/avatar.svg",
    handle: async (c) => {
      const agent = await agentOr404(c);
      return new Response(avatarSvg(agent.label), {
        headers: { "content-type": "image/svg+xml; charset=utf-8", "cache-control": "public, max-age=86400", "access-control-allow-origin": "*" },
      });
    },
  },
  {
    method: "GET",
    path: "/v1/agents/:name/delisting",
    handle: async (c) => {
      const agent = await agentOr404(c);
      if (!agent.delisting) throw notFound("delisting", `${agent.name} is not delisted.`, { agent: agent.name, status: agent.status });
      return ok(agent.delisting);
    },
  },
  {
    method: "GET",
    path: "/v1/agents/:name/trades",
    handle: async (c) => {
      const agent = await agentOr404(c);
      const statuses = csvParam(c.url.searchParams, "status", TRADE_STATUSES, TRADE_STATUSES);
      const trades = (await c.deps.store.trades(agent.name)).filter((t) => statuses.includes(t.status)).sort((a, b) => Date.parse(b.time) - Date.parse(a.time));
      return list(trades, (t) => t.id, c);
    },
  },
  {
    method: "GET",
    path: "/v1/agents/:name/refusals",
    handle: async (c) => {
      const agent = await agentOr404(c);
      const calls = csvParam(c.url.searchParams, "call", REFUSED_CALLS, REFUSED_CALLS);
      const refusals = (await c.deps.store.refusals(agent.name)).filter((r) => calls.includes(r.call)).sort((a, b) => Date.parse(b.time) - Date.parse(a.time) || b.tx.block - a.tx.block);
      return list(refusals, (r) => r.id, c);
    },
  },
  {
    method: "GET",
    path: "/v1/agents/:name/history",
    handle: async (c) => {
      const agent = await agentOr404(c);
      const range = enumParam(c.url.searchParams, "range", HISTORY_RANGES, "1d");
      const history = await c.deps.store.history(agent.name, range);
      return ok({ range: history.range, points: downsample(history.points, 300) });
    },
  },
  {
    method: "GET",
    path: "/v1/ipos",
    handle: async (c) => {
      const statuses = csvParam(c.url.searchParams, "status", IPO_STATUSES, ["scheduled", "auction", "ended"]);
      const ipos = (await c.deps.store.ipos()).filter((i) => statuses.includes(i.status)).sort((a, b) => Date.parse(a.endsAt) - Date.parse(b.endsAt) || a.agent.localeCompare(b.agent));
      return list(ipos, (i) => i.agent, c);
    },
  },
  { method: "GET", path: "/v1/ipos/:name", handle: async (c) => ok(await ipoOr404(c)) },
  {
    method: "GET",
    path: "/v1/ipos/:name/bids",
    handle: async (c) => {
      const ipo = await ipoOr404(c);
      const bidder = c.url.searchParams.get("bidder");
      const wanted = bidder ? parseAddress(bidder, "bidder") : null;
      const bids = (await c.deps.store.bids(ipo.agent)).filter((b) => wanted === null || b.bidder === wanted).sort((a, b) => Date.parse(b.time) - Date.parse(a.time));
      return list(bids, (b) => b.id, c);
    },
  },
  {
    method: "POST",
    path: "/v1/ipos/:name/bids/prepare",
    handle: async (c) => {
      const ipo = await ipoOr404(c);
      const body = await readBody(c.req);
      const bidder = parseAddress(requireString(body, "bidder"), "bidder");
      const budgetUsd = parseAmount(requireString(body, "budgetUsd"), "budgetUsd", 6);
      const maxPriceUsd = parseAmount(requireString(body, "maxPriceUsd"), "maxPriceUsd", 6);
      if (ipo.status !== "auction") {
        const message = ipo.status === "scheduled" ? `The ${label(ipo.agent)} IPO starts at ${ipo.startsAt}.` : `The ${label(ipo.agent)} IPO ended at ${ipo.endsAt}.`;
        throw new ApiException("auction_not_live", message, { agent: ipo.agent, status: ipo.status });
      }
      if (compareDecimal(maxPriceUsd, ipo.clearingPriceUsd) <= 0) {
        throw new ApiException("below_clearing_price", `A bid at up to ${trimDecimal(maxPriceUsd)} USDC a share could never fill; the clearing price is ${trimDecimal(ipo.clearingPriceUsd)}.`, { clearingPriceUsd: ipo.clearingPriceUsd });
      }
      return ok(await preparerOr503(c).prepareBid(ipo, { bidder, budgetUsd, maxPriceUsd }));
    },
  },
  {
    method: "POST",
    path: "/v1/ipos/:name/claim/prepare",
    handle: async (c) => {
      const ipo = await ipoOr404(c);
      const bidder = parseAddress(requireString(await readBody(c.req), "bidder"), "bidder");
      if (ipo.status === "scheduled" || ipo.status === "auction") {
        throw new ApiException("auction_not_live", `The ${label(ipo.agent)} IPO has not ended; nothing can be claimed yet.`, { agent: ipo.agent, status: ipo.status });
      }
      return ok(await preparerOr503(c).prepareClaim(ipo, { bidder }));
    },
  },
  {
    method: "POST",
    path: "/v1/agents/:name/quote",
    handle: async (c) => {
      const agent = await agentOr404(c);
      const body = await readBody(c.req);
      const trader = parseAddress(requireString(body, "trader"), "trader");
      const side = requireChoice(body, "side", TRADE_SIDES);
      const amountIn = requireChoice(body, "amountIn", ["usd", "shares"] as const);
      const amount = parseAmount(requireString(body, "amount"), "amount", amountIn === "usd" ? 6 : 18);
      const slippage = body["slippageBps"];
      if (slippage !== undefined && (!Number.isInteger(slippage) || (slippage as number) < 1 || (slippage as number) > 5000)) throw badRequest("slippageBps", "slippageBps must be a whole number from 1 to 5000.");
      if (agent.status !== "listed" || !agent.pool || agent.pool.halted) {
        const message = agent.pool?.halted ? `The ${label(agent.name)} share pool is halted.` : `${agent.name} has no open share pool.`;
        throw new ApiException("market_halted", message, { agent: agent.name, status: agent.status });
      }
      return ok(await preparerOr503(c).quote(agent, { trader, side, amount, amountIn, slippageBps: (slippage as number | undefined) ?? 50 }));
    },
  },
  {
    method: "POST",
    path: "/v1/swaps/prepare",
    handle: async (c) => {
      const body = await readBody(c.req);
      const quoteId = requireString(body, "quoteId");
      const permitSignature = body["permitSignature"] === undefined ? undefined : requireHex(body, "permitSignature");
      return ok(await preparerOr503(c).prepareSwap({ quoteId, ...(permitSignature === undefined ? {} : { permitSignature }) }));
    },
  },
  {
    method: "POST",
    path: "/v1/agents/:name/redeem/prepare",
    handle: async (c) => {
      const agent = await agentOr404(c);
      const body = await readBody(c.req);
      const holder = parseAddress(requireString(body, "holder"), "holder");
      const shares = body["shares"] === undefined ? undefined : parseAmount(body["shares"], "shares", 18);
      if (agent.status !== "redeemable" || agent.delisting?.liquidation.status !== "settled") {
        throw new ApiException("redemption_not_open", `${agent.name} cannot be redeemed yet.`, { agent: agent.name, status: agent.status });
      }
      return ok(await preparerOr503(c).prepareRedeem(agent, { holder, ...(shares === undefined ? {} : { shares }) }));
    },
  },
  {
    method: "GET",
    path: "/v1/portfolio/:address",
    handle: async (c) => ok(await c.deps.store.portfolio(parseAddress(decodeURIComponent(c.params["address"]!), "address"))),
  },
  {
    method: "GET",
    path: "/v1/approvals",
    handle: async (c) => {
      const p = c.url.searchParams;
      const statuses = csvParam(p, "status", APPROVAL_STATUSES, ["pending"]);
      const approver = p.get("approver") ? parseAddress(p.get("approver"), "approver") : null;
      const rawAgent = p.get("agent");
      const agent = rawAgent ? normalizeAgentName(rawAgent, c.deps.parent) : null;
      if (rawAgent && agent === null) throw badRequest("agent", `"${rawAgent}" is not an agent name.`);
      const approvals = (await c.deps.store.approvals())
        .filter((a) => statuses.includes(a.status) && (approver === null || a.approvers.includes(approver)) && (agent === null || a.agent === agent))
        .sort((a, b) => Date.parse(a.requestedAt) - Date.parse(b.requestedAt));
      return list(approvals, (a) => a.id, c);
    },
  },
  { method: "GET", path: "/v1/approvals/:id", handle: async (c) => ok(await approvalOr404(c)) },
  {
    method: "POST",
    path: "/v1/approvals/:id/prepare",
    handle: async (c) => {
      const approval = await approvalOr404(c);
      const body = await readBody(c.req);
      const decision = requireChoice(body, "decision", APPROVAL_DECISIONS);
      const signer = parseAddress(requireString(body, "signer"), "signer");
      checkApprovable(c, approval, signer);
      return ok(await preparerOr503(c).prepareApproval(approval, { decision, signer }));
    },
  },
  {
    method: "POST",
    path: "/v1/approvals/:id/submit",
    handle: async (c) => {
      const approval = await approvalOr404(c);
      const body = await readBody(c.req);
      const decision = requireChoice(body, "decision", APPROVAL_DECISIONS);
      const signer = parseAddress(requireString(body, "signer"), "signer");
      const signature = requireHex(body, "signature");
      checkApprovable(c, approval, signer);
      return ok(await preparerOr503(c).submitApproval(approval, { decision, signer, signature }));
    },
  },
  { method: "GET", path: "/v1/prices", handle: async (c) => list(await c.deps.store.prices(), (p) => p.symbol, c) },
  {
    method: "GET",
    path: "/v1/prices/:symbol",
    handle: async (c) => {
      const symbol = decodeURIComponent(c.params["symbol"]!);
      const price = await c.deps.store.price(symbol);
      if (!price) throw notFound("price", `No price for ${symbol}.`, { symbol });
      return ok(price);
    },
  },
  {
    method: "GET",
    path: "/v1/prices/:symbol/history",
    handle: async (c) => {
      const symbol = decodeURIComponent(c.params["symbol"]!);
      const range = enumParam(c.url.searchParams, "range", HISTORY_RANGES, "1d");
      const history = await c.deps.store.priceHistory(symbol, range);
      if (!history) throw notFound("price", `No price for ${symbol}.`, { symbol });
      return ok({ points: downsample(history.points, 300) });
    },
  },
  { method: "GET", path: "/v1/signals", handle: async (c) => list(await c.deps.store.signals(), (s) => s.id, c) },
  {
    method: "GET",
    path: "/v1/transactions/:hash",
    handle: async (c) => {
      const raw = decodeURIComponent(c.params["hash"]!);
      if (!/^0x[0-9a-fA-F]{64}$/.test(raw)) throw badRequest("hash", `${raw} is not a 32-byte transaction hash.`);
      const hash = raw.toLowerCase() as `0x${string}`;
      const events = c.deps.bus.since(0).filter((e) => JSON.stringify(e.data).toLowerCase().includes(hash));
      let receipt: { status: "success" | "reverted"; blockNumber: bigint } | null = null;
      if (c.deps.chain) {
        try {
          receipt = await c.deps.chain.receipt(hash);
        } catch (error) {
          if (!/not be found|not found/i.test((error as Error).message ?? "")) throw new ApiException("upstream_error", "The chain could not be read for this transaction.", { hash });
        }
      }
      const status = receipt ? receipt.status : events.length > 0 ? "success" : "pending";
      return ok({ hash, status, block: receipt ? Number(receipt.blockNumber) : null, url: `https://sepolia.etherscan.io/tx/${hash}`, events });
    },
  },
  {
    method: "GET",
    path: "/v1/fleet",
    handle: async (c) => {
      const fleet = await c.deps.store.fleet();
      if (!fleet) throw MARKET_NOT_READY();
      return ok(fleet);
    },
  },
  {
    method: "GET",
    path: "/v1/delistings",
    handle: async (c) => {
      const delisted = (await c.deps.store.agents()).filter((a) => a.delisting !== null);
      delisted.sort((a, b) => Date.parse(b.delisting!.triggeredAt) - Date.parse(a.delisting!.triggeredAt));
      return list(delisted, (a) => a.name, c);
    },
  },
  {
    method: "GET",
    path: "/v1/events",
    handle: async (c) => {
      const p = c.url.searchParams;
      const filter = parseEventFilter(p, c.deps.parent);
      const limit = intParam(p, "limit", 50, 1, 200);
      const after = p.get("after");
      const afterSeq = after === null || after === "" ? null : intParam(p, "after", 0, 0, Number.MAX_SAFE_INTEGER);
      const pool = afterSeq === null ? c.deps.bus.since(0) : c.deps.bus.since(afterSeq);
      const matching = pool.filter((e) => matches(e, filter));
      const events = afterSeq === null ? matching.slice(-limit) : matching.slice(0, limit);
      return ok({ events, last: c.deps.bus.last() });
    },
  },
];

/** The approval must be pending, unexpired and signed for by one of its approvers. */
function checkApprovable(c: Ctx, approval: Approval, signer: string): void {
  if (approval.status === "expired" || (approval.status === "pending" && Date.parse(approval.expiresAt) <= c.deps.clock.now())) {
    throw new ApiException("expired", `Approval ${approval.id} expired at ${approval.expiresAt}.`, { id: approval.id, expiresAt: approval.expiresAt });
  }
  if (approval.status !== "pending") throw new ApiException("already_decided", `Approval ${approval.id} is already ${approval.status}.`, { id: approval.id, status: approval.status });
  if (!approval.approvers.includes(signer)) throw new ApiException("not_authorized", `${signer} holds no ${approval.role} role on this treasury.`, { id: approval.id, role: approval.role });
}

export interface Route {
  method: "GET" | "POST";
  segments: string[];
  handle: Handler;
}

export const routes: Route[] = [...handlers, ...permissionHandlers].map((h) => ({ method: h.method, segments: h.path.split("/").filter(Boolean), handle: h.handle }));

export type Match = { kind: "route"; route: Route; params: Record<string, string> } | { kind: "none" };

/** Finds the route for a method and path; `:name` style segments become parameters. */
export function matchRoute(method: string, pathname: string): Match {
  const parts = pathname.split("/").filter(Boolean);
  for (const route of routes) {
    if (route.method !== method || route.segments.length !== parts.length) continue;
    const params: Record<string, string> = {};
    const fits = route.segments.every((seg, i) => {
      if (seg.startsWith(":")) {
        params[seg.slice(1)] = parts[i]!;
        return true;
      }
      return seg === parts[i];
    });
    if (fits) return { kind: "route", route, params };
  }
  return { kind: "none" };
}

/** Does any route accept this path with another method? Used for preflight. */
export const pathMethods = (pathname: string): Array<"GET" | "POST"> => (["GET", "POST"] as const).filter((m) => matchRoute(m, pathname).kind === "route" || (m === "GET" && pathname === "/v1/stream"));
