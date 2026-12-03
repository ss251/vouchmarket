import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";

/**
 * `deployments/<network>.json` is shared: the ENS lane owns the top-level `ens` key and the
 * contracts lane owns `contracts`. Each writer replaces only its own key and keeps the rest.
 */

export const REPO_ROOT = join(import.meta.dir, "..", "..", "..");

export function deploymentsPath(): string {
  return process.env.DEPLOYMENTS_FILE ?? join(REPO_ROOT, "deployments", "sepolia.json");
}

type DeploymentsFile = { chainId?: number; ens?: unknown; contracts?: unknown; [k: string]: unknown };

export async function readDeployments(path = deploymentsPath()): Promise<DeploymentsFile> {
  if (!existsSync(path)) return {};
  return (await Bun.file(path).json()) as DeploymentsFile;
}

export async function writeEnsSection<T>(ens: T, path = deploymentsPath()): Promise<void> {
  await writeSection("ens", ens, path);
}

/** Replaces one top-level key, keeping every other key as it is. */
export async function writeSection<T>(key: string, value: T, path = deploymentsPath()): Promise<void> {
  const current = await readDeployments(path);
  const next = { chainId: 11155111, ...current, [key]: value };
  await mkdir(dirname(path), { recursive: true });
  await Bun.write(path, `${JSON.stringify(next, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 2)}\n`);
}

/** Address of a contract the contracts lane deployed, if it has recorded one. */
export async function contractAddress(name: string, path = deploymentsPath()): Promise<`0x${string}` | undefined> {
  const d = await readDeployments(path);
  const entry = (d.contracts as Record<string, unknown> | undefined)?.[name];
  if (typeof entry === "string") return entry as `0x${string}`;
  if (entry && typeof entry === "object" && "address" in entry) return (entry as { address: `0x${string}` }).address;
  return undefined;
}
