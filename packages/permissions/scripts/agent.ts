// A session-account agent that trades only through VouchMarket's MCP server. It reads the agent's
// NAV and the permissions principals granted to its key, decides, asks prepare_permission_buy for
// the one transaction, signs it with its own key (adding the EIP-7702 authorization the first
// time), sends it, and reports the hash. It never holds a principal's tUSDC or shares: the
// prepared transaction moves the tUSDC from the principal into the Universal Router and the
// shares straight to the principal.
//
//   AGENT_SESSION_KEY=0x... RPC_URL=https://... bun packages/permissions/scripts/agent.ts \
//     --api https://vouch-api-production-3bd738b5.up.railway.app --agent ai-bull --usd 10 --max-premium 15
//
// --once runs one round; --permission <id> tries that one grant whatever its state, which shows a
// refusal after the principal revokes it.

import { parseArgs } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createPublicClient, createWalletClient, http, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";
import { getAddress, parseUnits } from "viem";
import { readSelfBatch } from "../src/execute.ts";
import { readRouterPaidSwap } from "../src/router.ts";
import { DELEGATION_MANAGER, STATELESS_DELEGATOR, UNIVERSAL_ROUTER } from "../src/sepolia.ts";
import type { PermissionBuyPrepared, PermissionGrant } from "../src/types.ts";

const { values: args } = parseArgs({
  options: {
    api: { type: "string", default: "https://vouch-api-production-3bd738b5.up.railway.app" },
    agent: { type: "string", default: "ai-bull" },
    usd: { type: "string", default: "10" },
    "max-premium": { type: "string", default: "15" },
    interval: { type: "string", default: "30" },
    once: { type: "boolean", default: false },
    permission: { type: "string" },
  },
});

const key = process.env["AGENT_SESSION_KEY"];
const rpc = process.env["RPC_URL"] ?? process.env["SEPOLIA_RPC_URL"];
if (!key || !rpc) {
  console.error("Set AGENT_SESSION_KEY and RPC_URL (or SEPOLIA_RPC_URL).");
  process.exit(1);
}
const account = privateKeyToAccount(key as Hex);
const wallet = createWalletClient({ account, chain: sepolia, transport: http(rpc) });
const chain = createPublicClient({ chain: sepolia, transport: http(rpc) });
const log = (text: string) => console.log(`${new Date().toISOString().slice(11, 19)}  ${text}`);

type ToolResult = { isError?: boolean; content?: Array<{ text?: string }>; structuredContent?: unknown };
const textOf = (r: ToolResult) => r.content?.[0]?.text ?? "";

async function round(mcp: Client): Promise<void> {
  const nav = (await mcp.callTool({ name: "nav", arguments: {} })) as ToolResult;
  const n = nav.structuredContent as { premiumPct: number | null; sharePriceUsd: string | null; nav: { navPerShareUsd: string } | null };
  log(`${args.agent}: price ${n.sharePriceUsd ?? "?"} USD, NAV per share ${n.nav?.navPerShareUsd ?? "?"}, premium ${n.premiumPct ?? "?"}%`);

  const listed = (await mcp.callTool({ name: "permissions", arguments: { session: account.address } })) as ToolResult;
  if (listed.isError) return log(`permissions refused: ${textOf(listed)}`);
  const grants = (listed.structuredContent as { items: PermissionGrant[] }).items.filter((g) => !args.permission || g.id.toLowerCase() === args.permission.toLowerCase());
  const usable = args.permission ? grants : grants.filter((g) => g.status === "active");
  if (usable.length === 0) return log(`no active permission for ${account.address}`);

  for (const g of usable) {
    const tranche = Math.min(Number(args.usd), Number(g.remainingUsd) || Number(args.usd));
    log(`permission ${g.id.slice(0, 10)}… from ${g.principal}: ${g.status}, ${g.spentUsd} of ${g.capUsd} tUSDC spent, expires ${g.expiresAt}`);
    if (!args.permission && n.premiumPct !== null && n.premiumPct > Number(args["max-premium"])) {
      log(`holding: the premium to NAV is ${n.premiumPct}%, above my ${args["max-premium"]}% limit`);
      continue;
    }
    const amountUsd = tranche > 0 ? String(Number(tranche.toFixed(6))) : args.usd;
    log(`deciding to buy ${amountUsd} tUSDC of ${args.agent} for ${g.principal}`);
    const prep = (await mcp.callTool({ name: "prepare_permission_buy", arguments: { permissionId: g.id, amountUsd } })) as ToolResult;
    if (prep.isError) {
      log(`refused: ${textOf(prep)}`);
      continue;
    }
    const p = prep.structuredContent as PermissionBuyPrepared;
    // Sign nothing the API could turn into a grant to itself: the code target is MetaMask's StatelessDeleGator,
    // and the transaction is this grant's redemption plus a swap into the router, as this agent builds it.
    if (p.authorization && !same(p.authorization.contractAddress, STATELESS_DELEGATOR)) {
      log(`refusing: the prepared authorization would delegate this key's code to ${p.authorization.contractAddress}, not MetaMask's StatelessDeleGator`);
      continue;
    }
    if (!same(p.transaction.to, account.address)) {
      log(`refusing: the prepared transaction is to ${p.transaction.to}, not to this session account`);
      continue;
    }
    const calls = (() => {
      try {
        return readSelfBatch(p.transaction.data);
      } catch {
        return [];
      }
    })();
    const redeem = calls[0];
    if (calls.length !== 2 || !redeem || !same(redeem.target, DELEGATION_MANAGER) || !same(calls[1]!.target, UNIVERSAL_ROUTER)) {
      log("refusing: the prepared transaction is not this grant's redemption followed by one router swap");
      continue;
    }
    let swap: ReturnType<typeof readRouterPaidSwap>;
    try {
      swap = readRouterPaidSwap(calls[1]!.callData);
    } catch (e) {
      log(`refusing: ${String((e as Error).message ?? e)}`);
      continue;
    }
    const remaining = parseUnits(g.remainingUsd, 6);
    if (!same(swap.tokenIn, g.token) || same(swap.tokenOut, g.token) || !same(swap.recipient, g.principal) || swap.amountIn > remaining) {
      log(`refusing: the swap does not pay the principal their shares for at most ${g.remainingUsd} ${g.tokenSymbol}, from their own ${g.tokenSymbol}`);
      continue;
    }
    const authorizationList = p.authorization ? [await wallet.signAuthorization({ contractAddress: p.authorization.contractAddress, executor: "self" })] : undefined;
    if (authorizationList) log("first trade from this key: signing the EIP-7702 authorization for MetaMask's EIP7702StatelessDeleGator");
    const hash = await wallet.sendTransaction({ to: p.transaction.to, data: p.transaction.data, ...(authorizationList ? { authorizationList } : {}) });
    log(`sent ${hash}`);
    const receipt = await chain.waitForTransactionReceipt({ hash });
    if (receipt.status !== "success") {
      log(`reverted in block ${receipt.blockNumber}`);
      continue;
    }
    log(`bought at least ${p.quote.minimumShares} (about ${p.quote.estimatedShares}) shares for the principal in block ${receipt.blockNumber}; ${p.remainingUsdAfter} tUSDC left`);
    await fetch(new URL(`/v1/permissions/${g.id}/trades`, args.api), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ txHash: hash }) }).catch(() => undefined);
  }
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

const mcp = new Client({ name: "vouchmarket-permission-agent", version: "1.0.0" });
await mcp.connect(new StreamableHTTPClientTransport(new URL(`/mcp/${args.agent}`, args.api)));
log(`session account ${account.address}, connected to ${args.api}/mcp/${args.agent}`);
for (;;) {
  await round(mcp).catch((e) => log(`round failed: ${String((e as Error).message ?? e).split("\n")[0]}`));
  if (args.once || args.permission) break;
  await new Promise((r) => setTimeout(r, Number(args.interval) * 1000));
}
await mcp.close();
