import { getAddress, type Address, type Hex } from "viem";

/** The market contracts C1 deploys (the `market` key of the deployments file). */
export interface MarketContracts {
  market: Address;
  settlement: Address;
  feed: Address;
  launcher: Address | null;
  lbpStrategy: Address | null;
  poolManager: Address | null;
  quote: Address;
  reporter: Address | null;
  /** Test stock tokens by symbol. */
  stocks: Record<string, Address>;
  /** Pool ids of the test-stock pools the keeper holds, by symbol. */
  pools: Record<string, Hex>;
}

/** One agent treasury the governed lane minted. */
export interface TreasuryDeployment {
  label: string;
  account: Address;
  /** The account's owner: the sponsor, who may not withdraw. */
  owner: Address;
  mintTx: Hex | null;
}

export interface Deployments {
  chainId: number;
  market: MarketContracts | null;
  treasuries: TreasuryDeployment[];
  /** Labels of the agents whose names the ENS lane wired, with each one's resolver and the registry that holds the name. */
  agents: Array<{ label: string; name: string; node: Hex; resolver: Address; registry: Address | null; agentId: string | null }>;
  /** The lowest block of any recorded ENS deployment transaction: nothing of the market is older. */
  firstBlock: bigint | null;
}

type Json = Record<string, unknown>;

const object = (v: unknown): Json => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : {});
const text = (v: unknown): string | null => (typeof v === "string" ? v : null);
const address = (v: unknown): Address | null => {
  const raw = typeof v === "string" ? v : v && typeof v === "object" ? text((v as Json)["address"]) : null;
  return raw && /^0x[0-9a-fA-F]{40}$/.test(raw) ? getAddress(raw) : null;
};

/** Reads the deployments file; a key a lane has not written yet is simply absent from the result. */
export function parseDeployments(raw: unknown): Deployments {
  const file = object(raw);
  const market = object(file["market"]);
  const marketAddress = address(market["VouchMarket"]);
  const settlement = address(market["CharterSettlement"]);
  const feed = address(market["VouchPriceFeed"]);
  const quote = address(market["tUSDC"]);
  const stocks: Record<string, Address> = {};
  const pools: Record<string, Hex> = {};
  for (const symbol of ["tNVDA", "tANT", "tSPCX", "tCOIN", "tSPY"]) {
    const token = address(market[symbol]);
    if (token) stocks[symbol] = token;
    const poolId = text(object(object(market["stockPools"])[symbol])["poolId"]);
    if (poolId) pools[symbol] = poolId as Hex;
  }

  const treasuries: TreasuryDeployment[] = [];
  for (const [label, entry] of Object.entries(object(object(file["governed"])["treasuries"]))) {
    const t = object(entry);
    const account = address(t["account"]);
    const owner = address(t["owner"]);
    if (account && owner) treasuries.push({ label, account, owner, mintTx: text(t["mintTx"]) as Hex | null });
  }

  const ens = object(file["ens"]);
  const contracts = object(ens["contracts"]);
  const names = object(ens["names"]);
  const registrations = object(ens["agents"]);
  const agents: Deployments["agents"] = [];
  for (const [key, entry] of Object.entries(contracts)) {
    if (!key.startsWith("AgentResolver:")) continue;
    const label = key.slice("AgentResolver:".length);
    const resolver = address(entry);
    const named = Object.entries(names).find(([name]) => name.split(".")[0] === label);
    const node = named ? text(object(named[1])["node"]) : null;
    const agentId = named ? text(object(registrations[named[0]])["agentId"]) : null;
    if (resolver && named && node) agents.push({ label, name: named[0], node: node as Hex, resolver, registry: address(object(named[1])["registry"]), agentId: agentId && /^\d+$/.test(agentId) ? agentId : null });
  }

  let firstBlock: bigint | null = null;
  const transactions = ens["transactions"];
  if (Array.isArray(transactions)) {
    for (const tx of transactions) {
      const block = object(tx)["block"];
      if (typeof block === "string" && /^\d+$/.test(block) && (firstBlock === null || BigInt(block) < firstBlock)) firstBlock = BigInt(block);
    }
  }

  return {
    chainId: typeof file["chainId"] === "number" ? file["chainId"] : 11155111,
    market: marketAddress && settlement && feed && quote ? {
      market: marketAddress,
      settlement,
      feed,
      launcher: address(market["LiquidityLauncher"]),
      lbpStrategy: address(market["LBPStrategy"]),
      poolManager: address(market["PoolManager"]),
      quote,
      reporter: address(market["reporter"]),
      stocks,
      pools,
    } : null,
    treasuries,
    agents,
    firstBlock,
  };
}

export async function loadDeployments(path: string): Promise<Deployments> {
  return parseDeployments(await Bun.file(path).json());
}
