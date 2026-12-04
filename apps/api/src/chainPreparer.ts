import { encodeAbiParameters, encodeFunctionData, encodePacked, erc20Abi, getAddress, maxUint256, parseAbi, parseUnits, zeroAddress, type Address, type Hex } from "viem";
import { continuousClearingAuctionAbi, vouchMarketAbi } from "@agentic-markets/abis";
import { PERMIT2 } from "@agentic-markets/fleet/ipo";
import type {
  Agent,
  Approval,
  ApprovalPrepared,
  BidQuote,
  ClaimQuote,
  Ipo,
  PrepareApprovalRequest,
  PrepareBidRequest,
  PrepareClaimRequest,
  PrepareRedeemRequest,
  PrepareSwapRequest,
  PreparedTransaction,
  PreparedTransactions,
  QuoteRequest,
  RedeemQuote,
  SubmitApprovalRequest,
  SwapQuote,
  TypedData,
} from "@agentic-markets/api-types";
import { CHAIN_ID } from "@agentic-markets/api-types";
import type { Chain } from "./chain.ts";
import { isoTime } from "./clock.ts";
import type { Clock } from "./clock.ts";
import type { Deployments } from "./deployments.ts";
import { ApiException, badRequest } from "./errors.ts";
import { fixed, q96ToUsd, quantity } from "./format.ts";
import type { Preparer } from "./preparer.ts";
import type { MarketStore } from "./store.ts";

/** Uniswap's Universal Router and v4 quoter on Sepolia. */
export const UNIVERSAL_ROUTER = "0x3A9D48AB9751398BbFa63ad67599Bb04e4BdF98b" as const;
export const V4_QUOTER = "0x61B3f2011A92d183C7dbaDBdA940a7555Ccf9227" as const;

const Q96 = 2n ** 96n;
const SHARE = 10n ** 18n;
const QUOTE_DECIMALS = 6;
const QUOTE_TTL_SECONDS = 30;
const PERMIT_TTL_SECONDS = 1800;
const MAX_UINT160 = 2n ** 160n - 1n;
const MAX_UINT48 = 2 ** 48 - 1;

const permit2Abi = parseAbi([
  "function allowance(address owner, address token, address spender) view returns (uint160 amount, uint48 expiration, uint48 nonce)",
  "function approve(address token, address spender, uint160 amount, uint48 expiration)",
]);

const poolKeyType = { type: "tuple", components: [{ name: "currency0", type: "address" }, { name: "currency1", type: "address" }, { name: "fee", type: "uint24" }, { name: "tickSpacing", type: "int24" }, { name: "hooks", type: "address" }] } as const;

const quoterAbi = [
  {
    type: "function",
    name: "quoteExactInputSingle",
    stateMutability: "view",
    inputs: [{ name: "params", type: "tuple", components: [{ ...poolKeyType, name: "poolKey" }, { name: "zeroForOne", type: "bool" }, { name: "exactAmount", type: "uint128" }, { name: "hookData", type: "bytes" }] }],
    outputs: [{ name: "amountOut", type: "uint256" }, { name: "gasEstimate", type: "uint256" }],
  },
  {
    type: "function",
    name: "quoteExactOutputSingle",
    stateMutability: "view",
    inputs: [{ name: "params", type: "tuple", components: [{ ...poolKeyType, name: "poolKey" }, { name: "zeroForOne", type: "bool" }, { name: "exactAmount", type: "uint128" }, { name: "hookData", type: "bytes" }] }],
    outputs: [{ name: "amountIn", type: "uint256" }, { name: "gasEstimate", type: "uint256" }],
  },
] as const;

const routerAbi = parseAbi(["function execute(bytes commands, bytes[] inputs, uint256 deadline) payable"]);

const PERMIT2_PERMIT = "0a";
const V4_SWAP = "10";
const SWAP_EXACT_IN_SINGLE = 0x06;
const SWAP_EXACT_OUT_SINGLE = 0x08;
const SETTLE_ALL = 0x0c;
const TAKE_ALL = 0x0f;

interface PoolKey {
  currency0: Address;
  currency1: Address;
  fee: number;
  tickSpacing: number;
  hooks: Address;
}

interface StoredQuote {
  quote: SwapQuote;
  trader: Address;
  key: PoolKey;
  zeroForOne: boolean;
  exactIn: boolean;
  /** Raw amounts: what the router is told to move and the bound it enforces. */
  amount: bigint;
  bound: bigint;
  tokenIn: Address;
  tokenOut: Address;
  permitNeeded: { amount: bigint; expiration: number; nonce: number; sigDeadline: number } | null;
  expiresAtSeconds: number;
}

const thousands = (n: string) => n.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
const pretty = (decimal: string, places = 2) => {
  const [whole = "0", frac = ""] = decimal.split(".");
  const trimmed = frac.replace(/0+$/, "");
  return thousands(whole) + (trimmed ? "." + trimmed.slice(0, Math.max(places, trimmed.length)) : "");
};

export interface ChainPreparerOptions {
  chain: Chain;
  store: MarketStore;
  deployments: Deployments;
  clock: Clock;
  /** Random id source for quotes; defaults to `crypto.randomUUID`. */
  newId?: () => string;
}

/**
 * Builds the unsigned transactions and typed data a wallet signs: auction bids and claims through
 * Permit2, share-pool swaps through the Universal Router, and redemptions. It holds no key and sends nothing.
 */
export class ChainPreparer implements Preparer {
  private readonly quotes = new Map<string, StoredQuote>();

  constructor(private readonly o: ChainPreparerOptions) {}

  private get market() {
    const m = this.o.deployments.market;
    if (!m) throw new ApiException("unavailable", "The market contracts are not deployed.");
    return m;
  }

  private read<T>(address: Address, abi: readonly unknown[], functionName: string, args: readonly unknown[] = []): Promise<T> {
    return this.o.chain.read({ address, abi: abi as never, functionName, args }) as Promise<T>;
  }

  private async upstream<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (error instanceof ApiException) throw error;
      throw new ApiException("upstream_error", "The chain could not be read; try again shortly.");
    }
  }

  private async balanceCheck(token: Address, holder: Address, required: bigint, decimals: number): Promise<void> {
    const balance = await this.read<bigint>(token, erc20Abi, "balanceOf", [holder]);
    if (balance < required) throw new ApiException("insufficient_balance", "The wallet does not hold enough for this.", { balance: fixed(balance, decimals, decimals), required: fixed(required, decimals, decimals) });
  }

  async prepareBid(ipo: Ipo, request: PrepareBidRequest): Promise<PreparedTransactions<BidQuote>> {
    return this.upstream(async () => {
      const bidder = getAddress(request.bidder);
      const auction = getAddress(ipo.auction);
      const currency = getAddress(ipo.currency);
      const budget = parseUnits(request.budgetUsd, QUOTE_DECIMALS);
      const [floor, tick, clearing] = await Promise.all([this.auctionRead(auction, "floorPrice"), this.auctionRead(auction, "tickSpacing"), this.auctionRead(auction, "clearingPrice")]);
      const raw = (parseUnits(request.maxPriceUsd, QUOTE_DECIMALS) * Q96) / 10n ** 18n;
      const maxPrice = tick > 0n ? (raw / tick) * tick : raw;
      if (maxPrice < floor) throw badRequest("maxPriceUsd", `The auction's floor price is ${pretty(ipo.floorPriceUsd)} USDC.`);
      if (maxPrice <= clearing) throw new ApiException("below_clearing_price", `A bid at up to ${pretty(request.maxPriceUsd)} USDC a share could never fill; the clearing price is ${pretty(q96ToUsd(clearing))}.`, { clearingPriceUsd: q96ToUsd(clearing) });
      await this.balanceCheck(currency, bidder, budget, QUOTE_DECIMALS);

      const [erc20Allowance, permit] = await Promise.all([
        this.read<bigint>(currency, erc20Abi, "allowance", [bidder, PERMIT2]),
        this.read<readonly [bigint, number, number]>(PERMIT2, permit2Abi, "allowance", [bidder, currency, auction]),
      ]);
      const transactions: PreparedTransaction[] = [];
      if (erc20Allowance < budget) transactions.push(this.tx("approve", `Let Permit2 move up to ${pretty(request.budgetUsd)} USDC for the auction.`, currency, encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [PERMIT2, maxUint256] })));
      if (permit[0] < budget || permit[1] <= Math.floor(this.o.clock.now() / 1000)) {
        transactions.push(this.tx("approve", `Let the auction take up to ${pretty(request.budgetUsd)} USDC.`, PERMIT2, encodeFunctionData({ abi: permit2Abi, functionName: "approve", args: [currency, auction, MAX_UINT160, MAX_UINT48] })));
      }
      transactions.push(this.tx("bid", `Bid ${pretty(request.budgetUsd)} USDC for ${ipo.agent.split(".")[0]!.toUpperCase()} at up to ${pretty(request.maxPriceUsd)} USDC a share.`, auction, encodeFunctionData({ abi: continuousClearingAuctionAbi, functionName: "submitBid", args: [maxPrice, budget, bidder, "0x"] })));
      const shares = clearing > 0n ? (budget * Q96) / clearing : 0n;
      return { chainId: CHAIN_ID, transactions, quote: { clearingPriceUsd: q96ToUsd(clearing), estimatedShares: quantity(shares, 18), estimatedSpendUsd: fixed(budget, QUOTE_DECIMALS, 6), fillsAtCurrentPrice: maxPrice > clearing } };
    });
  }

  private auctionRead(auction: Address, functionName: string): Promise<bigint> {
    return this.read<bigint>(auction, parseAbi(["function floorPrice() view returns (uint256)", "function tickSpacing() view returns (uint256)", "function clearingPrice() view returns (uint256)"]), functionName);
  }

  async prepareClaim(ipo: Ipo, request: PrepareClaimRequest): Promise<PreparedTransactions<ClaimQuote>> {
    const bidder = getAddress(request.bidder);
    const auction = getAddress(ipo.auction);
    const bids = (await this.o.store.bids(ipo.agent)).filter((b) => b.bidder === bidder && b.status !== "claimed");
    if (bids.length === 0) throw badRequest("bidder", `${bidder} has no bid to claim in this auction.`);
    const transactions: PreparedTransaction[] = [];
    let shares = 0n;
    let refund = 0n;
    for (const bid of bids) {
      const id = BigInt(bid.id);
      const exited = bid.refundUsd !== null;
      if (!exited) transactions.push(this.tx("claim", `Settle bid ${bid.id}: take its fill and its refund.`, auction, encodeFunctionData({ abi: continuousClearingAuctionAbi, functionName: "exitBid", args: [id] })));
      transactions.push(this.tx("claim", `Claim the shares of bid ${bid.id}.`, auction, encodeFunctionData({ abi: continuousClearingAuctionAbi, functionName: "claimTokens", args: [id] })));
      shares += parseUnits(bid.filledShares, 18);
      refund += exited ? parseUnits(bid.refundUsd!, QUOTE_DECIMALS) : parseUnits(bid.budgetUsd, QUOTE_DECIMALS) - parseUnits(bid.spentUsd, QUOTE_DECIMALS);
    }
    return { chainId: CHAIN_ID, transactions, quote: { bids: bids.length, shares: quantity(shares, 18), refundUsd: fixed(refund, QUOTE_DECIMALS, 6) } };
  }

  async quote(agent: Agent, request: QuoteRequest & { slippageBps: number }): Promise<SwapQuote> {
    return this.upstream(async () => {
      const m = this.market;
      const trader = getAddress(request.trader);
      const share = getAddress(agent.share.token);
      const listed = await this.read<{ sharePool: { fee: number; tickSpacing: number } }>(m.market, vouchMarketAbi, "listingOf", [share]);
      const key = await this.read<PoolKey>(m.market, vouchMarketAbi, "sharePoolKey", [share, listed.sharePool.fee, listed.sharePool.tickSpacing]);
      const buy = request.side === "buy";
      const tokenIn = buy ? m.quote : share;
      const tokenOut = buy ? share : m.quote;
      const zeroForOne = tokenIn.toLowerCase() === key.currency0.toLowerCase();
      const exactIn = (request.amountIn === "usd") === buy;
      const amount = request.amountIn === "usd" ? parseUnits(request.amount, QUOTE_DECIMALS) : parseUnits(request.amount, 18);

      const result = await this.read<readonly [bigint, bigint]>(V4_QUOTER, quoterAbi, exactIn ? "quoteExactInputSingle" : "quoteExactOutputSingle", [{ poolKey: key, zeroForOne, exactAmount: amount, hookData: "0x" }]);
      const other = result[0];
      const inAmount = exactIn ? amount : other;
      const outAmount = exactIn ? other : amount;
      const slip = BigInt(request.slippageBps);
      const bound = exactIn ? (outAmount * (10_000n - slip)) / 10_000n : (inAmount * (10_000n + slip)) / 10_000n;
      await this.balanceCheck(tokenIn, trader, exactIn ? inAmount : bound, tokenIn === m.quote ? QUOTE_DECIMALS : 18);

      const usdIn = buy ? inAmount : outAmount;
      const sharesAmount = buy ? outAmount : inAmount;
      const priceRaw = sharesAmount > 0n ? (usdIn * SHARE) / sharesAmount : 0n;
      const nav = agent.nav ? parseUnits(agent.nav.navPerShareUsd, QUOTE_DECIMALS) : 0n;
      const spot = agent.sharePriceUsd ? parseUnits(agent.sharePriceUsd, QUOTE_DECIMALS) : 0n;
      const now = Math.floor(this.o.clock.now() / 1000);

      const [erc20Allowance, permit] = await Promise.all([
        this.read<bigint>(tokenIn, erc20Abi, "allowance", [trader, PERMIT2]),
        this.read<readonly [bigint, number, number]>(PERMIT2, permit2Abi, "allowance", [trader, tokenIn, UNIVERSAL_ROUTER]),
      ]);
      const spend = exactIn ? inAmount : bound;
      const needsPermit = permit[0] < spend || permit[1] <= now;
      const permitNeeded = needsPermit ? { amount: spend, expiration: now + PERMIT_TTL_SECONDS, nonce: permit[2], sigDeadline: now + PERMIT_TTL_SECONDS } : null;

      const id = "q_" + (this.o.newId ?? (() => crypto.randomUUID().replace(/-/g, "").slice(0, 26).toUpperCase()))();
      const out: SwapQuote = {
        quoteId: id,
        agent: agent.name,
        side: request.side,
        inUsd: fixed(usdIn, QUOTE_DECIMALS, 6),
        outShares: quantity(sharesAmount, 18),
        priceUsd: fixed(priceRaw, QUOTE_DECIMALS, 6),
        navPerShareUsd: agent.nav?.navPerShareUsd ?? "0.000000",
        premiumPct: nav > 0n ? Math.round((Number(priceRaw) / Number(nav) - 1) * 10_000) / 100 : 0,
        priceImpactPct: spot > 0n ? Math.round(Math.abs(Number(priceRaw) / Number(spot) - 1) * 10_000) / 100 : 0,
        minOut: exactIn ? quantity(bound, buy ? 18 : QUOTE_DECIMALS) : quantity(bound, buy ? QUOTE_DECIMALS : 18),
        route: `Uniswap v4 ${agent.share.symbol}/USDC`,
        expiresAt: isoTime((now + QUOTE_TTL_SECONDS) * 1000),
        permit: permitNeeded ? this.permitTypedData(tokenIn, permitNeeded) : null,
        approval: erc20Allowance < spend ? { to: tokenIn, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [PERMIT2, maxUint256] }), value: "0", description: `Let Permit2 move your ${buy ? "USDC" : agent.share.symbol}.` } : null,
      };
      this.sweep(now);
      this.quotes.set(id, { quote: out, trader, key, zeroForOne, exactIn, amount, bound, tokenIn, tokenOut, permitNeeded, expiresAtSeconds: now + QUOTE_TTL_SECONDS });
      return out;
    });
  }

  private sweep(now: number): void {
    for (const [id, q] of this.quotes) if (q.expiresAtSeconds + 60 < now) this.quotes.delete(id);
  }

  private permitTypedData(token: Address, p: { amount: bigint; expiration: number; nonce: number; sigDeadline: number }): TypedData {
    return {
      domain: { name: "Permit2", chainId: CHAIN_ID, verifyingContract: PERMIT2 },
      types: {
        EIP712Domain: [{ name: "name", type: "string" }, { name: "chainId", type: "uint256" }, { name: "verifyingContract", type: "address" }],
        PermitDetails: [{ name: "token", type: "address" }, { name: "amount", type: "uint160" }, { name: "expiration", type: "uint48" }, { name: "nonce", type: "uint48" }],
        PermitSingle: [{ name: "details", type: "PermitDetails" }, { name: "spender", type: "address" }, { name: "sigDeadline", type: "uint256" }],
      },
      primaryType: "PermitSingle",
      message: { details: { token, amount: p.amount.toString(), expiration: String(p.expiration), nonce: String(p.nonce) }, spender: UNIVERSAL_ROUTER, sigDeadline: String(p.sigDeadline) },
    };
  }

  async prepareSwap(request: PrepareSwapRequest): Promise<PreparedTransactions<SwapQuote>> {
    const stored = this.quotes.get(request.quoteId);
    const now = Math.floor(this.o.clock.now() / 1000);
    if (!stored || stored.expiresAtSeconds < now) throw new ApiException("quote_expired", "This quote has expired; ask for a new one.");
    if (stored.permitNeeded && !request.permitSignature) throw badRequest("permitSignature", "This quote carries a permit; sign it and send the signature.");

    const commands: string[] = [];
    const inputs: Hex[] = [];
    if (stored.permitNeeded && request.permitSignature) {
      const p = stored.permitNeeded;
      commands.push(PERMIT2_PERMIT);
      inputs.push(
        encodeAbiParameters(
          [
            { type: "tuple", components: [{ type: "tuple", name: "details", components: [{ type: "address", name: "token" }, { type: "uint160", name: "amount" }, { type: "uint48", name: "expiration" }, { type: "uint48", name: "nonce" }] }, { type: "address", name: "spender" }, { type: "uint256", name: "sigDeadline" }] },
            { type: "bytes" },
          ],
          [{ details: { token: stored.tokenIn, amount: p.amount, expiration: p.expiration, nonce: p.nonce }, spender: UNIVERSAL_ROUTER, sigDeadline: BigInt(p.sigDeadline) }, request.permitSignature as Hex],
        ),
      );
    }
    const swapParams = encodeAbiParameters(
      [{ type: "tuple", components: [{ ...poolKeyType, name: "poolKey" }, { type: "bool", name: "zeroForOne" }, { type: "uint128", name: "amount" }, { type: "uint128", name: "bound" }, { type: "bytes", name: "hookData" }] }],
      [{ poolKey: stored.key, zeroForOne: stored.zeroForOne, amount: stored.amount, bound: stored.bound, hookData: "0x" }],
    );
    const settle = encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [stored.tokenIn, stored.exactIn ? stored.amount : stored.bound]);
    const take = encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [stored.tokenOut, stored.exactIn ? stored.bound : stored.amount]);
    commands.push(V4_SWAP);
    inputs.push(
      encodeAbiParameters(
        [{ type: "bytes" }, { type: "bytes[]" }],
        [encodePacked(["uint8", "uint8", "uint8"], [stored.exactIn ? SWAP_EXACT_IN_SINGLE : SWAP_EXACT_OUT_SINGLE, SETTLE_ALL, TAKE_ALL]), [swapParams, settle, take]],
      ),
    );
    const data = encodeFunctionData({ abi: routerAbi, functionName: "execute", args: [("0x" + commands.join("")) as Hex, inputs, BigInt(now + QUOTE_TTL_SECONDS * 2)] });
    const q = stored.quote;
    const description = q.side === "buy" ? `Swap ${pretty(q.inUsd)} USDC for about ${pretty(q.outShares)} shares.` : `Swap ${pretty(q.outShares)} shares for about ${pretty(q.inUsd)} USDC.`;
    return { chainId: CHAIN_ID, transactions: [this.tx("swap", description, UNIVERSAL_ROUTER, data)], quote: q };
  }

  async prepareRedeem(agent: Agent, request: PrepareRedeemRequest): Promise<PreparedTransactions<RedeemQuote>> {
    return this.upstream(async () => {
      const m = this.market;
      const holder = getAddress(request.holder);
      const redemption = agent.delisting?.redemption;
      if (!redemption) throw new ApiException("redemption_not_open", `${agent.name} cannot be redeemed yet.`);
      const share = getAddress(agent.share.token);
      const balance = await this.read<bigint>(share, erc20Abi, "balanceOf", [holder]);
      const shares = request.shares === undefined ? balance : parseUnits(request.shares, 18);
      if (shares === 0n || balance < shares) throw new ApiException("insufficient_balance", "The wallet does not hold enough shares.", { balance: fixed(balance, 18, 18), required: fixed(shares, 18, 18) });
      const payoutPerShare = parseUnits(redemption.payoutPerShareUsd, QUOTE_DECIMALS);
      const payout = (shares * payoutPerShare) / SHARE;
      const allowance = await this.read<bigint>(share, erc20Abi, "allowance", [holder, m.market]);
      const transactions: PreparedTransaction[] = [];
      if (allowance < shares) transactions.push(this.tx("approve", `Let the redemption contract burn ${pretty(quantity(shares, 18))} ${agent.share.symbol}.`, share, encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [m.market, shares] })));
      transactions.push(this.tx("redeem", `Redeem ${pretty(quantity(shares, 18))} ${agent.share.symbol} for ${pretty(fixed(payout, QUOTE_DECIMALS, 6))} USDC.`, m.market, encodeFunctionData({ abi: vouchMarketAbi, functionName: "redeem", args: [share, shares] })));
      return { chainId: CHAIN_ID, transactions, quote: { shares: quantity(shares, 18), payoutPerShareUsd: redemption.payoutPerShareUsd, payoutUsd: fixed(payout, QUOTE_DECIMALS, 6) } };
    });
  }

  async prepareApproval(_approval: Approval, _request: PrepareApprovalRequest): Promise<ApprovalPrepared> {
    throw new ApiException("unavailable", "Approvals are signed through the treasury's relayer, which this server is not configured with.");
  }

  async submitApproval(_approval: Approval, _request: SubmitApprovalRequest): Promise<Approval> {
    throw new ApiException("unavailable", "Approvals are signed through the treasury's relayer, which this server is not configured with.");
  }

  private tx(step: string, description: string, to: Address, data: Hex): PreparedTransaction {
    return { step, description, to: getAddress(to), data, value: "0" };
  }
}
