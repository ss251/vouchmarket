import { timingSafeEqual } from "node:crypto";
import type { Server } from "bun";
import { ApiException } from "./errors.ts";
import { intervalScheduler, systemClock } from "./clock.ts";
import type { Clock, Scheduler } from "./clock.ts";
import { LOCALHOST_ORIGINS } from "./config.ts";
import type { EventBus } from "./events.ts";
import { json, normalizeAgentName } from "./http.ts";
import type { Chain } from "./chain.ts";
import { McpEndpoints, type Dispatch, type McpOptions } from "./mcp.ts";
import type { PermissionService } from "./permissions.ts";
import type { Preparer } from "./preparer.ts";
import { RateLimiter } from "./ratelimit.ts";
import { matchRoute, pathMethods } from "./routes.ts";
import type { Deps } from "./routes.ts";
import { openStream } from "./stream.ts";
import { freePath, Paywall, type X402Options } from "./x402.ts";
import type { MarketStore } from "./store.ts";

export interface ServerOptions {
  store: MarketStore;
  bus: EventBus;
  /** Without one, the prepare and submit routes answer 503 unavailable. */
  preparer?: Preparer;
  permissions?: PermissionService;
  clock?: Clock;
  scheduler?: Scheduler;
  /** 0 picks a free port. */
  port?: number;
  hostname?: string;
  /** Origins that may call the POST routes from a browser; `*` allows any. GET routes and the stream are open to every origin. */
  allowedOrigins?: readonly string[];
  /** The parent name of the fleet. */
  parent?: string;
  /** Take the client address from `X-Forwarded-For` (for a server behind a proxy). */
  trustProxy?: boolean;
  /** Take the client address from this header, but only for a request whose socket address is loopback. */
  clientIpHeader?: string;
  /** Reads (`GET`, `HEAD`) whose `x-vouch-web-key` header carries this secret skip the rate limiter: the dashboard's server-side reads, which leave from addresses every visitor shares. */
  webKey?: string;
  /** Hides secrets (such as a keyed RPC URL) in what the server logs. */
  redact?: (text: string) => string;
  /** Requests per second and burst, per client address. */
  rateLimit?: { ratePerSecond: number; burst: number };
  /** Reads transaction receipts for GET /v1/transactions/:hash; without it a transaction is known only from the events it made. */
  chain?: Pick<Chain, "receipt">;
  /** Timings of the MCP endpoints' watch_transaction. */
  mcp?: McpOptions;
  /** x402 payments for the /v1/x402 routes; without it they answer 503. */
  x402?: X402Options;
}

export const DEFAULT_PARENT = "vouchmarket.eth";
const LOCAL_ORIGIN = /^http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?$/;
const LOOPBACK = /^(127\.\d+\.\d+\.\d+|::1|::ffff:127\.\d+\.\d+\.\d+)$/;

/** The client address the rate limiter counts: a configured header only when the socket itself is loopback, so a forged header from anywhere else is ignored. */
export function clientAddress(headers: Headers, socketAddress: string | undefined, options: Pick<ServerOptions, "trustProxy" | "clientIpHeader">): string {
  const socket = socketAddress ?? "unknown";
  if (options.clientIpHeader && LOOPBACK.test(socket)) {
    const value = headers.get(options.clientIpHeader)?.split(",")[0]?.trim();
    if (value) return value;
  }
  const forwarded = options.trustProxy ? headers.get("x-forwarded-for")?.split(",")[0]?.trim() : undefined;
  return forwarded || socket;
}
/** An allowed-origin entry with one `*` as a regular expression: the star stands for a single DNS label of [a-z0-9-], so it never crosses a dot or a slash. */
export function wildcardOrigin(entry: string): RegExp {
  const [head = "", tail = "", ...extra] = entry.split("*");
  if (extra.length > 0) throw new Error(`An allowed origin may carry one *, got "${entry}".`);
  const escape = (text: string) => text.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`^${escape(head)}[a-z0-9-]+${escape(tail)}$`);
}
export const WEB_KEY_HEADER = "x-vouch-web-key";
const SWEEP_INTERVAL_MS = 60_000;

/** The API as a function from a request and the client address to a response. */
export function createHandler(options: ServerOptions): { handle(req: Request, clientIp: string): Promise<Response>; stop(): void } {
  const clock = options.clock ?? systemClock;
  const scheduler = options.scheduler ?? intervalScheduler;
  const deps: Deps = { store: options.store, bus: options.bus, preparer: options.preparer, chain: options.chain, permissions: options.permissions, clock, scheduler, parent: options.parent ?? DEFAULT_PARENT };
  const limiter = new RateLimiter(clock, options.rateLimit?.ratePerSecond, options.rateLimit?.burst);
  const sweeper = scheduler.every(SWEEP_INTERVAL_MS, () => limiter.sweep());
  const webKey = options.webKey ? Buffer.from(options.webKey) : null;
  const fromWeb = (req: Request) => {
    const sent = req.headers.get(WEB_KEY_HEADER);
    if (!webKey || !sent || (req.method !== "GET" && req.method !== "HEAD")) return false;
    const given = Buffer.from(sent);
    return given.length === webKey.length && timingSafeEqual(given, webKey);
  };
  const allowed = new Set((options.allowedOrigins ?? []).map((o) => o.trim().replace(/\/$/, "")).filter(Boolean));
  const anyOrigin = allowed.has("*");
  const localhost = allowed.has(LOCALHOST_ORIGINS);
  const patterns = [...allowed].filter((o) => o !== "*" && o.includes("*")).map(wildcardOrigin);
  const originAllowed = (origin: string) => anyOrigin || allowed.has(origin) || (localhost && LOCAL_ORIGIN.test(origin)) || patterns.some((p) => p.test(origin));

  const cors = (method: string, origin: string | null): Record<string, string> => {
    const headers: Record<string, string> = { "Access-Control-Expose-Headers": "Retry-After, PAYMENT-REQUIRED, PAYMENT-RESPONSE" };
    if (method === "GET" || method === "HEAD") headers["Access-Control-Allow-Origin"] = "*";
    else if (origin !== null && originAllowed(origin)) {
      headers["Access-Control-Allow-Origin"] = origin;
      headers["Vary"] = "Origin";
    }
    return headers;
  };

  const fail = (error: ApiException, headers: Record<string, string>) => json(error.body(), error.status, headers);

  /** One route, after the rate limiter and CORS; a tool of the MCP server calls it directly. */
  async function answer(req: Request, url: URL, headers: Record<string, string>): Promise<Response> {
    const method = req.method === "HEAD" ? "GET" : req.method;
    try {
      if (method === "GET" && url.pathname === "/v1/stream") return openStream(req, url.searchParams, deps, headers);
      const match = matchRoute(method, url.pathname);
      if (match.kind === "none") {
        throw new ApiException("not_found", `No route ${req.method} ${url.pathname}.`, { resource: "route", method: req.method, path: url.pathname });
      }
      const reply = await match.route.handle({ req, url, params: match.params, deps });
      if (reply instanceof Response) return reply;
      if ("raw" in reply) return json(reply.raw, 200, headers);
      const asOf = await deps.store.asOf();
      return json("nextCursor" in reply ? { data: reply.data, asOf, nextCursor: reply.nextCursor } : { data: reply.data, asOf }, 200, headers);
    } catch (error) {
      if (error instanceof ApiException) return fail(error, headers);
      const message = error instanceof Error ? error.message : String(error);
      console.error("request failed:", options.redact ? options.redact(message) : message);
      return fail(new ApiException("unavailable", "The server could not answer this request."), headers);
    }
  }

  const dispatch: Dispatch = async (method, path, body) => {
    const url = new URL(path, "http://internal");
    const req = new Request(url.toString(), method === "POST" ? { method, body: JSON.stringify(body ?? {}), headers: { "content-type": "application/json" } } : { method });
    const res = await answer(req, url, {});
    return { status: res.status, body: await res.json().catch(() => null) };
  };

  const endpoints = new McpEndpoints(dispatch, options.mcp);
  const paywall = options.x402 ? new Paywall(options.x402) : null;

  /** /v1/x402/...: a paid copy of a free route, answered once the payment verifies and settled after. */
  async function paid(req: Request, url: URL, headers: Record<string, string>): Promise<Response> {
    try {
      if (!paywall) throw new ApiException("unavailable", "Payments are not configured on this server.");
      return await paywall.handle(req, url, headers, (inner, innerUrl) => answer(inner, innerUrl, headers));
    } catch (error) {
      if (error instanceof ApiException) return fail(error, headers);
      const message = error instanceof Error ? error.message : String(error);
      console.error("paid request failed:", options.redact ? options.redact(message) : message);
      return fail(new ApiException("unavailable", "The server could not answer this request."), headers);
    }
  }

  /** /mcp/<label>: the agent's MCP server, open to any origin since it only reads and prepares. */
  async function mcp(req: Request, url: URL): Promise<Response> {
    const headers: Record<string, string> = { "Access-Control-Allow-Origin": "*", "Access-Control-Expose-Headers": "Mcp-Session-Id, Mcp-Protocol-Version" };
    if (req.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: { ...headers, "Access-Control-Allow-Methods": "POST, GET, DELETE, OPTIONS", "Access-Control-Allow-Headers": "Content-Type, Accept, Mcp-Session-Id, Mcp-Protocol-Version, Mcp-Method, Mcp-Name, Last-Event-ID", "Access-Control-Max-Age": "600" },
      });
    }
    const raw = decodeURIComponent(url.pathname.slice("/mcp/".length).replace(/\/$/, ""));
    const name = normalizeAgentName(raw, deps.parent);
    const agent = name ? await deps.store.agent(name) : null;
    if (!name || !agent) return fail(new ApiException("not_found", `No agent named ${raw}.`, { resource: "agent", name: raw }), headers);
    const res = await endpoints.handle(req, agent.label, agent.name);
    const out = new Headers(res.headers);
    for (const [k, v] of Object.entries(headers)) out.set(k, v);
    return new Response(res.body, { status: res.status, statusText: res.statusText, headers: out });
  }

  async function handle(req: Request, clientIp: string): Promise<Response> {
    const url = new URL(req.url);
    const origin = req.headers.get("origin");
    if (url.pathname.startsWith("/mcp/") && req.method === "OPTIONS") return mcp(req, url);

    if (req.method === "OPTIONS") {
      const wanted = req.headers.get("access-control-request-method")?.toUpperCase() ?? "GET";
      const headers = {
        ...cors(wanted, origin),
        "Access-Control-Allow-Methods": [...(url.pathname.startsWith("/v1/x402/") ? (["GET", "POST"] as const).filter((m) => freePath(m, url.pathname) !== null) : pathMethods(url.pathname)), "OPTIONS"].join(", "),
        "Access-Control-Allow-Headers": "Content-Type, Last-Event-ID, PAYMENT-SIGNATURE, X-PAYMENT",
        "Access-Control-Max-Age": "600",
      };
      return new Response(null, { status: 204, headers });
    }
    const method = req.method === "HEAD" ? "GET" : req.method;
    const headers = cors(method, origin);

    const taken = fromWeb(req) ? ({ ok: true } as const) : limiter.take(clientIp);
    if (!taken.ok) {
      const error = new ApiException("rate_limited", `Too many requests; retry in ${taken.retryAfterSeconds} second${taken.retryAfterSeconds === 1 ? "" : "s"}.`, { retryAfterSeconds: taken.retryAfterSeconds });
      return fail(error, { ...headers, "Retry-After": String(taken.retryAfterSeconds) });
    }

    if (url.pathname.startsWith("/mcp/")) return mcp(req, url);
    if (url.pathname.startsWith("/v1/x402/")) return paid(req, url, headers);
    return answer(req, url, headers);
  }

  return {
    handle,
    stop: () => {
      sweeper.stop();
      void endpoints.close();
    },
  };
}

export interface RunningServer {
  server: Server<undefined>;
  port: number;
  stop(): void;
}

export function startServer(options: ServerOptions): RunningServer {
  const handler = createHandler(options);
  const server = Bun.serve({
    port: options.port ?? 8790,
    hostname: options.hostname,
    idleTimeout: 120,
    fetch(req, srv) {
      return handler.handle(req, clientAddress(req.headers, srv.requestIP(req)?.address, options));
    },
  });
  return {
    server,
    port: server.port ?? 0,
    stop() {
      handler.stop();
      server.stop(true);
    },
  };
}
