// The agent's side of principal-granted permissions on its MCP endpoint (/mcp/<label>): find the
// permissions principals granted, and prepare a buy of this agent's shares with one. Like every
// other tool here they answer from the API's own routes and never sign: the session account, the
// agent's own key, signs and sends the prepared transaction itself.

import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Dispatch } from "./mcp.ts";

export const PERMISSION_TOOLS = ["permissions", "prepare_permission_buy"] as const;

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
/** Preparing a buy reads the chain and may record a refusal, like every other prepare tool here. */
const PREPARE = { ...READ_ONLY, idempotentHint: false, openWorldHint: true } as const;
const address = z.string().regex(/^0x[0-9a-fA-F]{40}$/, "an Ethereum address");

export function registerPermissionTools(server: McpServer, label: string, name: string, dispatch: Dispatch, answer: (r: { status: number; body: unknown }, pick?: (d: unknown) => unknown) => CallToolResult): void {
  server.registerTool(
    "permissions",
    {
      title: "Permissions principals granted",
      description: `ERC-7715 permissions that let a session account spend a principal's tUSDC on ${name}'s shares: each with its cap, what is spent and left, its expiry, whether the principal revoked it, and the buys made with it. Pass session to see only the permissions granted to your own key.`,
      inputSchema: z.object({ session: address.optional().describe("Your session account's address."), principal: address.optional().describe("Only this principal's permissions.") }),
      annotations: READ_ONLY,
    },
    async ({ session, principal }) => {
      const q = new URLSearchParams({ agent: label, ...(session ? { session } : {}), ...(principal ? { principal } : {}) });
      return answer(await dispatch("GET", `/v1/permissions?${q}`), (d) => ({
        items: (d as Array<Record<string, unknown>>).map(({ context: _context, ...rest }) => rest),
      }));
    },
  );

  server.registerTool(
    "prepare_permission_buy",
    {
      title: "Prepare a buy with a principal's permission",
      description: `Prepares one transaction for the session account the permission was granted to: it redeems the permission so the principal's account moves amountUsd tUSDC into Uniswap's Universal Router, swaps it in ${name}'s share pool, and sends every share to the principal, all or nothing. Sign and send it from the session account (its EIP-7702 code must be MetaMask's EIP7702StatelessDeleGator; when the answer carries an authorization, sign that and send it in the same transaction). Refused when the principal revoked the permission, it expired, or the amount is over what is left.`,
      inputSchema: z.object({
        permissionId: z.string().regex(/^0x[0-9a-fA-F]{64}$/).describe("The permission's id from the permissions tool."),
        amountUsd: z.string().regex(/^\d+(\.\d+)?$/).describe("tUSDC to spend, such as 25."),
        slippageBps: z.number().int().min(1).max(1000).optional().describe("Slippage in basis points; default 100."),
      }),
      annotations: PREPARE,
    },
    async ({ permissionId, amountUsd, slippageBps }) => answer(await dispatch("POST", `/v1/permissions/${permissionId}/buys/prepare`, { agent: label, amountUsd, ...(slippageBps === undefined ? {} : { slippageBps }) })),
  );
}
