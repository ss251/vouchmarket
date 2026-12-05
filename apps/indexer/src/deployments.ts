import { readFileSync } from "node:fs";
import { parseDeployments, type Deployments, type MarketContracts } from "@agentic-markets/api/deployments";

/** The deployments file the API reads (`DEPLOYMENTS_FILE`, else the repository's own). */
export function loadDeployments(env: Record<string, string | undefined>): Deployments & { market: MarketContracts } {
  const file = env["DEPLOYMENTS_FILE"]?.trim() || new URL("../../../deployments/sepolia.json", import.meta.url);
  const deployments = parseDeployments(JSON.parse(readFileSync(file, "utf8")));
  if (!deployments.market) throw new Error("The deployments file has no market section: there is nothing to index.");
  return deployments as Deployments & { market: MarketContracts };
}

/** The ENSv2 registries holding the agents' names, where LabelUnregistered is read. */
export const registriesOf = (deployments: Deployments) => [...new Set(deployments.agents.flatMap((a) => (a.registry ? [a.registry] : [])))];
