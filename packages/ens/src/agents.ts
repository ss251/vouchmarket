// One trading agent's ENS name: its own PermissionedResolver (a delegated role on a record key covers
// every name a resolver serves, so each agent gets its own), the name in the market's subregistry,
// and the record roles. The market key owns the name, so the fleet loop can list and remove agents;
// the agent's key may write only its own nav, holdings and last-trade records; the sentinel may
// pause the agent and unregister its name. Every step is idempotent, and the fleet loop reuses it
// for each new variant.

import { zeroAddress, type Abi, type Address, type Hex } from "viem";
import { permissionedResolverAddress, userRegistryAbi } from "@agentic-markets/abis";
import { encodePaymentPreference } from "./erc7930.ts";
import { registryRoles } from "./roles.ts";
import type { createWiring } from "./wiring.ts";

type Wiring = ReturnType<typeof createWiring>;

export type AgentNameConfig = {
  label: string;
  keyRole: string;
  agentContext: string;
  mcpEndpoint?: string;
  /** Display name for the profile's alias record, such as "AI Bull". */
  alias?: string;
  /** What the agent's name should say about its past, such as the version it replaced. */
  history?: string;
};

export type FeeAsset = { chainId: number; token: Address };

/** Text records the agent writes itself, through its delegated setter roles. */
export const AGENT_SELF_TEXTS = ["nav", "holdings", "last-trade"] as const;
/** Data key the sentinel uses to pause an agent: 0x01 active, 0x00 paused. */
export const STATUS_KEY = "vouch-status";

export async function wireAgentName(
  w: Wiring,
  opts: {
    parent: string;
    registry: Address;
    market: Address;
    expiry: bigint;
    agent: AgentNameConfig;
    agentKey: Address;
    sentinel: Address;
    feeAsset: FeeAsset[];
  },
): Promise<{ name: string; resolver: Address; tokenId: bigint }> {
  const { parent, registry, market, expiry, agent, agentKey, sentinel } = opts;
  const name = `${agent.label}.${parent}`;
  const { setters } = w;
  const pref: Hex = encodePaymentPreference(opts.feeAsset.map((e) => ({ chainId: BigInt(e.chainId), token: e.token })));
  const resolver = await w.ensureProxy(
    `AgentResolver:${agent.label}`,
    permissionedResolverAddress,
    w.resolverInit([
      setters.address(name, agentKey),
      setters.text(name, "agent-context", agent.agentContext),
      ...(agent.mcpEndpoint ? [setters.text(name, "agent-endpoint[mcp]", agent.mcpEndpoint)] : []),
      setters.data(name, "payment-preference", pref),
      setters.data(name, STATUS_KEY, "0x01"),
    ]),
  );
  const tokenId = await w.ensureSubname(registry, parent, agent.label, market, zeroAddress, resolver, expiry);
  for (const key of AGENT_SELF_TEXTS) {
    await w.ensureSetterRole(resolver, "setText", key, agentKey, `${agent.label} may set text ${key}`);
  }
  await w.ensureSetterRole(resolver, "setData", STATUS_KEY, sentinel, `sentinel may set ${agent.label} ${STATUS_KEY}`);
  const has = await w.read<boolean>(registry, userRegistryAbi as Abi, "hasRoles", [tokenId, registryRoles.UNREGISTER, sentinel]);
  if (has) console.log(`  skip sentinel may unregister ${agent.label}`);
  else
    await w.tx(`sentinel may unregister ${agent.label}`, {
      address: registry,
      abi: userRegistryAbi as Abi,
      functionName: "grantRoles",
      args: [tokenId, registryRoles.UNREGISTER, sentinel],
    });
  return { name, resolver, tokenId };
}
