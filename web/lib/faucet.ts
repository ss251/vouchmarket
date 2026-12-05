import { type Address, type Hex, createPublicClient, createWalletClient, erc20Abi, formatUnits, getAddress, http, isAddress, parseUnits } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";
import deployments from "../../deployments/sepolia.json";

export const TUSDC = getAddress(deployments.market.tUSDC);
export const DRIP = "1000";
const DECIMALS = 6;
const DAY = 86_400_000;
const HOUR = 3_600_000;

export type FaucetEnv = Record<string, string | undefined>;
export type Chain = {
  balanceOf: (a: Address) => Promise<bigint>;
  ethBalance: () => Promise<bigint>;
  estimateCost: (to: Address, amount: bigint) => Promise<bigint>;
  transfer: (to: Address, amount: bigint) => Promise<Hex>;
};
export type Answer = { status: number; body: Record<string, unknown> };

const rpcUrl = (env: FaucetEnv) => env.SEPOLIA_RPC_URL?.trim() || (env.ALCHEMY_API_KEY?.trim() ? `https://eth-sepolia.g.alchemy.com/v2/${env.ALCHEMY_API_KEY.trim()}` : "");

export function faucetEnabled(env: FaucetEnv): boolean {
  return /^0x[0-9a-fA-F]{64}$/.test(env.TUSDC_FAUCET_KEY?.trim() ?? "") && !!rpcUrl(env);
}

// The faucet wallet on Sepolia through viem. The node estimates gas and fees: a first tUSDC transfer to a new holder
// costs about 141k gas, so nothing here assumes a figure.
export function viemChain(env: FaucetEnv): Chain {
  const account = privateKeyToAccount(env.TUSDC_FAUCET_KEY!.trim() as Hex);
  const transport = http(rpcUrl(env), { retryCount: 1 });
  const pub = createPublicClient({ chain: sepolia, transport });
  const wallet = createWalletClient({ chain: sepolia, transport, account });
  return {
    balanceOf: (a) => pub.readContract({ address: TUSDC, abi: erc20Abi, functionName: "balanceOf", args: [a] }),
    ethBalance: () => pub.getBalance({ address: account.address }),
    async estimateCost(to, amount) {
      const [gas, fees] = await Promise.all([pub.estimateContractGas({ account, address: TUSDC, abi: erc20Abi, functionName: "transfer", args: [to, amount] }), pub.estimateFeesPerGas()]);
      return gas * (fees.maxFeePerGas ?? 0n);
    },
    transfer: (to, amount) => wallet.writeContract({ address: TUSDC, abi: erc20Abi, functionName: "transfer", args: [to, amount] }),
  };
}

// In-memory limits for one server instance: one drip per address a day, three per client address an hour, and a
// lock so two drips never race for the same nonce.
export class Faucet {
  private byAddress = new Map<string, number>();
  private byIp = new Map<string, number[]>();
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private chain: Chain, private now: () => number = Date.now) {}

  drip(raw: unknown, ip: string): Promise<Answer> {
    const run = this.queue.then(() => this.once(raw, ip));
    this.queue = run.catch(() => {});
    return run;
  }

  private async once(raw: unknown, ip: string): Promise<Answer> {
    if (typeof raw !== "string" || !isAddress(raw)) return { status: 400, body: { error: "Send the wallet address to fund as { \"address\": \"0x…\" }." } };
    const to = getAddress(raw);
    const t = this.now();
    const last = this.byAddress.get(to);
    if (last !== undefined && t - last < DAY) return { status: 429, body: { error: "This wallet already got test USDC today. Try again tomorrow." } };
    const recent = (this.byIp.get(ip) ?? []).filter((x) => t - x < HOUR);
    if (recent.length >= 3) return { status: 429, body: { error: "Three wallets funded from here this hour. Try again later." } };
    const amount = parseUnits(DRIP, DECIMALS);
    try {
      const held = await this.chain.balanceOf(to);
      if (held >= amount) return { status: 409, body: { error: `This wallet already holds ${Number(formatUnits(held, DECIMALS)).toLocaleString("en-US")} test USDC.` } };
      const [cost, eth] = await Promise.all([this.chain.estimateCost(to, amount), this.chain.ethBalance()]);
      if (eth < cost) return { status: 503, body: { error: "The faucet is out of Sepolia ETH for gas. Tell the VouchMarket team." } };
      const hash = await this.chain.transfer(to, amount);
      this.byAddress.set(to, t);
      this.byIp.set(ip, [...recent, t]);
      return { status: 200, body: { hash, amount: Number(DRIP).toLocaleString("en-US"), token: TUSDC } };
    } catch (e) {
      const m = e instanceof Error ? e.message : String(e);
      const empty = /transfer amount exceeds balance|insufficient balance/i.test(m);
      return { status: 503, body: { error: empty ? "The faucet has run out of test USDC. Tell the VouchMarket team." : "Sepolia did not take the faucet's transfer. Try again in a minute." } };
    }
  }
}
