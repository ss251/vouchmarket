// x402 v2 on the paid agent routes. /v1/x402/agents/:name/quote and /v1/x402/signals answer
// exactly what /v1/agents/:name/quote and /v1/signals answer (the dashboard and the MCP endpoints
// keep using those for free), for a payment per call:
// - Base Sepolia USDC (eip155:84532), the EIP-3009 "exact" method, settled by the public x402.org
//   facilitator, which needs no key; the payer signs and needs no ETH.
// - Ethereum Sepolia tUSDC, the market's own test USDC, through the Permit2 method, settled by a
//   facilitator in this process when X402_SEPOLIA_FACILITATOR_KEY holds a funded Sepolia key.
// An unpaid call gets 402 with the requirements in the PAYMENT-REQUIRED header; the paid retry
// carries PAYMENT-SIGNATURE and its answer carries PAYMENT-RESPONSE with the settlement. A call
// the route refuses (a bad address, a halted pool) is not settled, so it costs nothing.
// Spec: https://github.com/coinbase/x402/blob/main/specs/schemes/exact/scheme_exact_evm.md

import { x402Facilitator } from "@x402/core/facilitator";
import {
  FacilitatorResponseError,
  HTTPFacilitatorClient,
  prepareHttpServer,
  x402HTTPResourceServer,
  x402ResourceServer,
  type FacilitatorClient,
  type HTTPAdapter,
  type HTTPRequestContext,
  type RoutesConfig,
} from "@x402/core/server";
import type { Network } from "@x402/core/types";
import { toFacilitatorEvmSigner } from "@x402/evm";
import { ExactEvmScheme as ExactEvmFacilitator } from "@x402/evm/exact/facilitator";
import { ExactEvmScheme as ExactEvmServer } from "@x402/evm/exact/server";
import { createWalletClient, http, publicActions, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";
import { ApiException } from "./errors.ts";

export const BASE_SEPOLIA = "eip155:84532" as Network;
export const ETH_SEPOLIA = "eip155:11155111" as Network;
/** Circle's USDC on Base Sepolia, the asset "$" prices resolve to there. */
export const BASE_SEPOLIA_USDC = "0x036CbD53842c5426634e7929541eC2318f3dCF7e";
export const X402_ORG_FACILITATOR = "https://x402.org/facilitator";
/** The x402 Permit2 proxy, deployed at one address on every chain the Permit2 method serves. */
export const X402_PERMIT2_PROXY = "0x402085c248EeA27D92E8b30b2C58ed07f9E20001";
/** Where payments go unless X402_PAY_TO says otherwise: the market's deployer (`market.deployer` in deployments/sepolia.json). */
export const DEFAULT_PAY_TO = "0xD0640A4E28191b213d320E0171f7B9666D3dA522";

/** The paid routes and the free route each one mirrors. */
export const PAID_ROUTES = [
  { method: "POST", pattern: "/v1/x402/agents/:name/quote", description: "A Uniswap V4Quoter quote to buy or sell an agent's shares: the same answer as POST /v1/agents/{name}/quote." },
  { method: "GET", pattern: "/v1/x402/signals", description: "The prediction-market signals the agents trade on: the same answer as GET /v1/signals." },
] as const;

export interface X402Options {
  /** Who receives the payments, on every network. */
  payTo: Address;
  /** The price of a call in USD, such as "0.001". */
  priceUsd: string;
  /** Settles Base Sepolia USDC; the x402.org facilitator unless replaced. */
  facilitator: FacilitatorClient;
  /** Settles Ethereum Sepolia tUSDC through Permit2, when this server runs that facilitator. */
  sepolia?: { facilitator: FacilitatorClient; tusdc: Address };
}

/** The x402 settings from the environment and the deployments file; tUSDC on Sepolia only when a facilitator key is set. */
export function loadX402(env: Record<string, string | undefined>, d: { tusdc?: Address | undefined; rpcUrls: string[] }): X402Options {
  const payTo = (env["X402_PAY_TO"]?.trim() || DEFAULT_PAY_TO) as Address;
  if (!/^0x[0-9a-fA-F]{40}$/.test(payTo)) throw new Error(`X402_PAY_TO must be an address, got "${payTo}".`);
  const priceUsd = env["X402_PRICE_USD"]?.trim() || "0.001";
  if (!/^\d+(\.\d{1,6})?$/.test(priceUsd) || Number(priceUsd) <= 0) throw new Error(`X402_PRICE_USD must be a positive amount with at most 6 decimals, got "${priceUsd}".`);
  const facilitator = new HTTPFacilitatorClient({ url: env["X402_FACILITATOR_URL"]?.trim() || X402_ORG_FACILITATOR });
  const key = env["X402_SEPOLIA_FACILITATOR_KEY"]?.trim();
  if (!key || !d.tusdc || d.rpcUrls.length === 0) return { payTo, priceUsd, facilitator };
  return { payTo, priceUsd, facilitator, sepolia: { facilitator: localFacilitator(key as Hex, d.rpcUrls[0]!, ETH_SEPOLIA), tusdc: d.tusdc } };
}

/** A facilitator in this process: verifies a payment and broadcasts its settlement from `key`, which pays the gas. */
export function localFacilitator(key: Hex, rpcUrl: string, network: Network, chain = sepolia): FacilitatorClient {
  const account = privateKeyToAccount(key);
  const client = createWalletClient({ account, chain, transport: http(rpcUrl) }).extend(publicActions);
  const signer = toFacilitatorEvmSigner({
    address: account.address,
    getCode: (args) => client.getCode(args),
    readContract: (args) => client.readContract({ ...args, args: args.args ?? [] } as never),
    verifyTypedData: (args) => client.verifyTypedData(args as never),
    writeContract: (args) => client.writeContract({ ...args, args: args.args ?? [] } as never),
    sendTransaction: (args) => client.sendTransaction(args as never),
    waitForTransactionReceipt: (args) => client.waitForTransactionReceipt(args),
  });
  const facilitator = new x402Facilitator().register(network, new ExactEvmFacilitator(signer, { eip6492AllowedFactories: [] }));
  return {
    verify: (payload, requirements) => facilitator.verify(payload, requirements),
    settle: (payload, requirements) => facilitator.settle(payload, requirements),
    getSupported: async () => facilitator.getSupported() as never,
  };
}

/** The payment options of every paid route: Base Sepolia USDC first, then Sepolia tUSDC through Permit2 when offered. */
export function acceptsFor(o: X402Options) {
  const base = { scheme: "exact", network: BASE_SEPOLIA, payTo: o.payTo, price: `$${o.priceUsd}`, maxTimeoutSeconds: 300 };
  if (!o.sepolia) return [base];
  const amount = String(Math.round(Number(o.priceUsd) * 1e6));
  return [base, { scheme: "exact", network: ETH_SEPOLIA, payTo: o.payTo, price: { amount, asset: o.sepolia.tusdc, extra: { assetTransferMethod: "permit2" } }, maxTimeoutSeconds: 300 }];
}

/** The request as the x402 server reads it. */
class RequestAdapter implements HTTPAdapter {
  constructor(
    private readonly req: Request,
    private readonly url: URL,
    private readonly body: string,
  ) {}
  getHeader(name: string) {
    return this.req.headers.get(name) ?? undefined;
  }
  getMethod() {
    return this.req.method;
  }
  getPath() {
    return this.url.pathname;
  }
  getUrl() {
    return this.url.toString();
  }
  getAcceptHeader() {
    return this.req.headers.get("accept") ?? "";
  }
  getUserAgent() {
    return this.req.headers.get("user-agent") ?? "";
  }
  getQueryParams() {
    return Object.fromEntries(this.url.searchParams);
  }
  getQueryParam(name: string) {
    return this.url.searchParams.get(name) ?? undefined;
  }
  async getBody() {
    try {
      return this.body ? JSON.parse(this.body) : undefined;
    } catch {
      return undefined;
    }
  }
}

const decodeHeader = (value: string | undefined): unknown => {
  if (!value) return undefined;
  try {
    return JSON.parse(Buffer.from(value, "base64").toString("utf8"));
  } catch {
    return undefined;
  }
};

/** Turns the x402 server's error answer into the API's error envelope, keeping its headers. */
function paymentError(status: number, headers: Record<string, string>, body: unknown, cors: Record<string, string>, priceUsd: string, paid: boolean): Response {
  const required = decodeHeader(headers["PAYMENT-REQUIRED"]) as { error?: string; accepts?: unknown[]; resource?: unknown } | undefined;
  const stated = required?.error ?? (body && typeof body === "object" && "error" in body ? String((body as { error: unknown }).error) : undefined);
  const reason = paid ? (stated ?? "rejected") : undefined;
  const message =
    status === 402
      ? reason
        ? `The payment was not accepted (${reason}). Sign a new one for the requirements in the PAYMENT-REQUIRED header.`
        : `This route costs ${priceUsd} USDC a call through x402 v2. Pay with any x402 client: sign one of the options in the PAYMENT-REQUIRED header and send it as PAYMENT-SIGNATURE.`
      : (reason ?? "The payment could not be processed.");
  const code = status === 402 ? "payment_required" : status === 412 ? "payment_required" : "bad_request";
  const payload = { error: { code, message, details: { x402Version: 2, ...(required?.accepts ? { accepts: required.accepts } : {}), ...(required?.resource ? { resource: required.resource } : {}), ...(reason ? { reason } : {}) } } };
  return new Response(JSON.stringify(payload), { status, headers: { "content-type": "application/json; charset=utf-8", ...cors, ...headers } });
}

/** The free route a paid path mirrors, or null when the path is not a paid route. */
export function freePath(method: string, pathname: string): string | null {
  const parts = pathname.split("/").filter(Boolean);
  if (parts[0] !== "v1" || parts[1] !== "x402") return null;
  if (method === "GET" && parts.length === 3 && parts[2] === "signals") return "/v1/signals";
  if (method === "POST" && parts.length === 5 && parts[2] === "agents" && parts[4] === "quote") return `/v1/agents/${parts[3]}/quote`;
  return null;
}

/** Charges for the paid routes: verify the payment, answer from the free route, then settle. */
export class Paywall {
  private readonly http: x402HTTPResourceServer;
  private readonly init: () => Promise<void>;

  constructor(readonly options: X402Options) {
    const server = new x402ResourceServer([options.facilitator, ...(options.sepolia ? [options.sepolia.facilitator] : [])]).register("eip155:*", new ExactEvmServer());
    const accepts = acceptsFor(options);
    const routes: RoutesConfig = Object.fromEntries(PAID_ROUTES.map((r) => [`${r.method} ${r.pattern}`, { accepts, description: r.description, mimeType: "application/json" }])) as RoutesConfig;
    this.http = new x402HTTPResourceServer(server, routes);
    this.init = prepareHttpServer(this.http, undefined, true).init;
  }

  /** Answers a paid path: 402 without a valid payment, else the free route's answer with the settlement headers. */
  async handle(req: Request, url: URL, cors: Record<string, string>, inner: (req: Request, url: URL) => Promise<Response>): Promise<Response> {
    const free = freePath(req.method, url.pathname);
    if (free === null) throw new ApiException("not_found", `No route ${req.method} ${url.pathname}.`, { resource: "route", method: req.method, path: url.pathname });
    const body = req.method === "POST" ? await req.text() : "";
    const adapter = new RequestAdapter(req, url, body);
    const context: HTTPRequestContext = { adapter, path: url.pathname, method: req.method, paymentHeader: adapter.getHeader("payment-signature") ?? adapter.getHeader("x-payment") };
    const paidCall = Boolean(context.paymentHeader);
    try {
      await this.init().catch((error: Error) => {
        throw new ApiException("upstream_error", "The payment facilitator could not be reached; try again shortly.", { cause: error.message });
      });
      const result = await this.http.processHTTPRequest(context);
      if (result.type === "payment-error") return paymentError(result.response.status, result.response.headers, result.response.body, cors, this.options.priceUsd, paidCall);
      if (result.type === "no-payment-required") throw new ApiException("not_found", `No route ${req.method} ${url.pathname}.`);
      const innerUrl = new URL(free + url.search, url);
      const innerReq = new Request(innerUrl.toString(), { method: req.method, headers: req.headers, ...(req.method === "POST" ? { body } : {}) });
      const res = await inner(innerReq, innerUrl);
      const responseBody = Buffer.from(await res.arrayBuffer());
      const headers = new Headers(res.headers);
      if (res.status >= 400) {
        const cancelled = await result.cancellationDispatcher.cancel({ reason: "handler_failed", responseStatus: res.status });
        for (const [k, v] of Object.entries(this.http.createFailurePathSettlementHeaders(cancelled, result.beforeHandlerSettlement, result.paymentPayload, headers.get("Cache-Control")) ?? {})) headers.set(k, v);
        return new Response(responseBody, { status: res.status, headers });
      }
      const responseHeaders = Object.fromEntries(headers);
      const settled = await this.http.processSettlement(result.paymentPayload, result.paymentRequirements, result.declaredExtensions, { request: context, responseBody, responseHeaders }, undefined, result.beforeHandlerSettlement);
      if (!settled.success) return paymentError(settled.response.status, settled.response.headers, settled.response.body, cors, this.options.priceUsd, true);
      for (const [k, v] of Object.entries(settled.headers)) headers.set(k, v);
      headers.set("Cache-Control", "private, no-store");
      return new Response(responseBody, { status: res.status, headers });
    } catch (error) {
      if (error instanceof ApiException) throw error;
      if (error instanceof FacilitatorResponseError) throw new ApiException("upstream_error", "The payment facilitator could not be reached; try again shortly.", { cause: error.message });
      throw error;
    }
  }
}
