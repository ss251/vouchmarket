// The /v1/permissions routes: principal-granted agent permissions (ERC-7715). See permissions.ts.

import type { Address, Hex } from "viem";
import { ApiException, badRequest, notFound } from "./errors.ts";
import { normalizeAgentName, parseAddress, parseAmount, readBody, requireHex, requireString } from "./http.ts";
import type { PermissionService } from "./permissions.ts";
import type { Ctx, Reply } from "./routes.ts";

type Handler = (ctx: Ctx) => Promise<Reply>;

function service(c: Ctx): PermissionService {
  if (!c.deps.permissions) throw new ApiException("unavailable", "Agent permissions need the chain, which this server cannot read right now.");
  return c.deps.permissions;
}

function agentParam(c: Ctx, raw: unknown, field: string): string {
  if (typeof raw !== "string" || raw === "") throw badRequest(field, `${field} is required.`);
  const name = normalizeAgentName(raw, c.deps.parent);
  if (name === null) throw notFound("agent", `No agent named ${raw}.`, { name: raw });
  return name;
}

const optionalAddress = (value: string | null, field: string): string | undefined => (value === null || value === "" ? undefined : parseAddress(value, field));

export const permissionHandlers: Array<{ method: "GET" | "POST"; path: string; handle: Handler }> = [
  { method: "GET", path: "/v1/permissions/config", handle: async (c) => ({ data: service(c).config() }) },
  {
    method: "GET",
    path: "/v1/permissions",
    handle: async (c) => {
      const q = c.url.searchParams;
      const principal = optionalAddress(q.get("principal"), "principal");
      const session = optionalAddress(q.get("session"), "session");
      const agent = q.get("agent") ? agentParam(c, q.get("agent"), "agent") : undefined;
      return { data: await service(c).list({ ...(principal ? { principal } : {}), ...(session ? { session } : {}), ...(agent ? { agent } : {}) }) };
    },
  },
  {
    method: "POST",
    path: "/v1/permissions",
    handle: async (c) => {
      const body = await readBody(c.req);
      const context = requireHex(body, "context") as Hex;
      const delegationManager = parseAddress(requireString(body, "delegationManager"), "delegationManager") as Address;
      const agent = body["agent"] === undefined || body["agent"] === null ? null : agentParam(c, body["agent"], "agent");
      return { data: await service(c).register({ context, delegationManager, agent }, agent) };
    },
  },
  { method: "GET", path: "/v1/permissions/:id", handle: async (c) => ({ data: await service(c).get(c.params["id"]!) }) },
  { method: "POST", path: "/v1/permissions/:id/revoke/prepare", handle: async (c) => ({ data: await service(c).prepareRevoke(c.params["id"]!) }) },
  {
    method: "POST",
    path: "/v1/permissions/:id/buys/prepare",
    handle: async (c) => {
      const body = await readBody(c.req);
      const agent = agentParam(c, body["agent"], "agent");
      const amountUsd = parseAmount(body["amountUsd"], "amountUsd", 6);
      const slippage = body["slippageBps"];
      if (slippage !== undefined && (typeof slippage !== "number" || !Number.isInteger(slippage))) throw badRequest("slippageBps", "slippageBps must be a whole number.");
      return { data: await service(c).prepareBuy(c.params["id"]!, agent, { amountUsd, ...(slippage === undefined ? {} : { slippageBps: slippage as number }) }) };
    },
  },
  {
    method: "POST",
    path: "/v1/permissions/:id/trades",
    handle: async (c) => ({ data: await service(c).reportTrade(c.params["id"]!, requireHex(await readBody(c.req), "txHash")) }),
  },
];
