import { statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  createPublicClient,
  createWalletClient,
  fallback,
  http,
  type Account,
  type Hex,
  type PublicClient,
  type WalletClient,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";

/**
 * Runtime environment for scripts. Nothing secret is read from source: keys come from
 * `<AGENTIC_MARKETS_KEY_DIR>/<role>.json` (default `~/.config/agentic-markets`), files that must be
 * readable by their owner only.
 *
 *   RPC_URL                one RPC (for example an anvil fork at http://127.0.0.1:8545)
 *   SEPOLIA_RPC_URLS       comma-separated public RPCs tried in order when RPC_URL is unset
 *   SEPOLIA_WRITE_RPC_URLS comma-separated RPCs a wallet client tries before SEPOLIA_RPC_URLS (for example a
 *                          keyed Alchemy endpoint), so signing and sending get the most reliable RPC while
 *                          high-volume reads stay on the public ones
 *   AGENTIC_MARKETS_KEY_DIR  where the role key files live
 */

const DEFAULT_RPCS = ["https://sepolia.gateway.tenderly.co", "https://ethereum-sepolia-rpc.publicnode.com"];

export function rpcUrls(): string[] {
  if (process.env.RPC_URL) return [process.env.RPC_URL];
  const list = process.env.SEPOLIA_RPC_URLS?.split(",").map((s) => s.trim()).filter(Boolean);
  return list?.length ? list : DEFAULT_RPCS;
}

/** The RPCs a wallet client tries in order: SEPOLIA_WRITE_RPC_URLS first, then the read list. A local RPC_URL is used alone. */
export function writeRpcUrls(): string[] {
  if (process.env.RPC_URL) return [process.env.RPC_URL];
  const first = process.env.SEPOLIA_WRITE_RPC_URLS?.split(",").map((s) => s.trim()).filter(Boolean) ?? [];
  return [...new Set([...first, ...rpcUrls()])];
}

/**
 * Text with every keyed RPC URL hidden, for logs and error messages: viem puts the request URL in its
 * errors, and a URL with a path or query (such as an Alchemy endpoint) carries an API key. A path segment or
 * query value of 16 characters or more is hidden on its own too. Any other URL in the text that carries a
 * key-like path segment or query value (20 or more letters, digits, - or _, not 0x-hex) loses its path and
 * query as well, so a key from a list this process was not given is hidden too.
 */
export function hideRpcUrls(text: string, urls: readonly string[] = [...rpcUrls(), ...writeRpcUrls()]): string {
  return hideKeyedUrls(hideListed(text, urls));
}

const KEY_LIKE = /^(?!0x[0-9a-fA-F]+$)[A-Za-z0-9_-]{20,}$/;

function hideKeyedUrls(text: string): string {
  return text.replace(/https?:\/\/[^\s"'`<>\\]+/g, (u) => {
    try {
      const { origin, pathname, searchParams } = new URL(u);
      const keyed = [...pathname.split("/"), ...searchParams.values()].some((s) => KEY_LIKE.test(s));
      return keyed ? `${origin}/[hidden]` : u;
    } catch {
      return u;
    }
  });
}

let crashHandlerInstalled = false;
/**
 * Prints an uncaught error with its RPC URLs hidden and exits 1. A script that dies on a viem error would
 * otherwise print the error's url field, key included, to its terminal or journal. Installed by the first
 * public or wallet client.
 */
export function hideRpcUrlsOnCrash(): void {
  if (crashHandlerInstalled) return;
  crashHandlerInstalled = true;
  const die = (e: unknown) => {
    console.error(hideRpcUrls(Bun.inspect(e)));
    process.exit(1);
  };
  process.on("uncaughtException", die);
  process.on("unhandledRejection", die);
}

function hideListed(text: string, urls: readonly string[]): string {
  const secrets = urls.flatMap((u) => {
    try {
      const { pathname, search, searchParams } = new URL(u);
      const rest = pathname.replace(/\/+$/, "") + search;
      const tokens = [...pathname.split("/"), ...searchParams.values()].filter((p) => p.length >= 16);
      return rest ? [u, rest, ...tokens] : [];
    } catch {
      return [u];
    }
  });
  return secrets.sort((a, b) => b.length - a.length).reduce((t, s) => t.split(s).join("/[hidden]"), text);
}

function transport(urls: string[]) {
  const t = urls.map((u) => http(u, { retryCount: 3, retryDelay: 500, timeout: 30_000 }));
  return t.length === 1 ? t[0]! : fallback(t);
}

export function publicClient(): PublicClient {
  hideRpcUrlsOnCrash();
  return createPublicClient({ chain: sepolia, transport: transport(rpcUrls()) }) as PublicClient;
}

export function keyDir(): string {
  return process.env.AGENTIC_MARKETS_KEY_DIR ?? join(homedir(), ".config", "agentic-markets");
}

/** Loads a role's key from disk. Refuses a key file that group or others can read. */
export async function loadAccount(role: string): Promise<Account> {
  const path = join(keyDir(), `${role}.json`);
  const mode = statSync(path).mode & 0o777;
  if (mode & 0o077) throw new Error(`${path} has mode ${mode.toString(8)}; run chmod 600 on it`);
  const parsed = (await Bun.file(path).json()) as { address: string; private_key: Hex }[];
  const entry = parsed[0];
  if (!entry?.private_key) throw new Error(`${path} holds no key`);
  const account = privateKeyToAccount(entry.private_key);
  if (account.address.toLowerCase() !== entry.address.toLowerCase())
    throw new Error(`${path}: key does not match its recorded address`);
  return account;
}

export function walletClient(account: Account): WalletClient {
  hideRpcUrlsOnCrash();
  return createWalletClient({ account, chain: sepolia, transport: transport(writeRpcUrls()) });
}

/** True when the scripts are pointed at a local node rather than public Sepolia. */
export function isLocal(): boolean {
  return rpcUrls().every((u) => /127\.0\.0\.1|localhost/.test(u));
}
