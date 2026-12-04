import { erc8004IdentityRegistryAddress } from "@agentic-markets/abis";

/** Why an agent stopped trading, written into its ERC-8004 registration file when it is pruned. */
export type Delisting = { date: string; reason: "nav_floor" | "guardian"; navPerShareUsd: number; floorUsd?: number; payoutPerShareUsd?: number; tx: string };

export type RegistrationInput = {
  chainId: number;
  agentId: string;
  name: string;
  description: string;
  /** The agent's human-facing page, its ENSIP-26 agent-endpoint[web]. */
  web?: string;
  mcp?: string;
  delisting?: Delisting;
  retired?: Retirement;
};

/** Why a name from an earlier product was taken out of service. */
export type Retirement = { date: string; note: string };

export type RegistrationFile = {
  type: string;
  name: string;
  description: string;
  services: { name: string; endpoint: string; version?: string }[];
  x402Support: boolean;
  active: boolean;
  registrations: { agentId: number; agentRegistry: string }[];
  delisting?: Delisting;
  retired?: Retirement;
};

export function delistingNote(d: Delisting) {
  const why = d.reason === "nav_floor" ? `its NAV per share, ${d.navPerShareUsd} USDC, fell below its charter's floor${d.floorUsd === undefined ? "" : ` of ${d.floorUsd} USDC`}` : `its guardian delisted it at a NAV per share of ${d.navPerShareUsd} USDC`;
  const paid = d.payoutPerShareUsd === undefined ? "" : `; holders were paid ${d.payoutPerShareUsd} USDC per share`;
  return `Delisted ${d.date}: ${why}${paid}. Its name was removed from vouchmarket.eth. Delisting tx ${d.tx}.`;
}

/** The ERC-8004 registration-v1 file, as a data URI. A delisted agent is active: false and says why. */
export function registrationFile(a: RegistrationInput) {
  const doc: RegistrationFile = {
    type: "https://eips.ethereum.org/EIPS/eip-8004#registration-v1",
    name: a.name,
    description: a.delisting ? `${delistingNote(a.delisting)} ${a.description}` : a.retired ? `Retired ${a.retired.date}: ${a.retired.note} ${a.description}` : a.description,
    services: [
      { name: "ENS", endpoint: a.name, version: "v1" },
      ...(a.web ? [{ name: "web", endpoint: a.web }] : []),
      ...(a.mcp ? [{ name: "MCP", endpoint: a.mcp, version: "2025-06-18" }] : []),
    ],
    x402Support: false,
    active: !a.delisting && !a.retired,
    registrations: [{ agentId: Number(a.agentId), agentRegistry: `eip155:${a.chainId}:${erc8004IdentityRegistryAddress}` }],
    ...(a.delisting ? { delisting: a.delisting } : {}),
    ...(a.retired ? { retired: a.retired } : {}),
  };
  return `data:application/json;base64,${Buffer.from(JSON.stringify(doc)).toString("base64")}`;
}

export function readRegistrationFile(uri: string): RegistrationFile | null {
  const prefix = "data:application/json;base64,";
  if (!uri.startsWith(prefix)) return null;
  try {
    return JSON.parse(Buffer.from(uri.slice(prefix.length), "base64").toString("utf8")) as RegistrationFile;
  } catch {
    return null;
  }
}
