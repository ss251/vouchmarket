import { describe, expect, test } from "bun:test";
import { continuousClearingAuctionAbi, vouchMarketAbi } from "@agentic-markets/abis";
import type { Agent, Bid, Ipo } from "@agentic-markets/api-types";
import { decodeFunctionData, erc20Abi, getAddress, parseAbi, type Address } from "viem";
import type { Chain } from "../src/chain.ts";
import { ChainPreparer, UNIVERSAL_ROUTER, V4_QUOTER } from "../src/chainPreparer.ts";
import type { Deployments } from "../src/deployments.ts";
import { ApiException } from "../src/errors.ts";
import { MemoryMarketStore } from "../src/store.ts";
import { ManualClock, example } from "./harness.ts";

const PERMIT2 = "0x000000000022D473030F116dDEE9F6B43aC78BA3";
const MARKET = getAddress("0x00000000000000000000000000000000000000e1");
const USDC = getAddress("0x240b0316Df57887DBBE58b586508b19e633a14aa");
const BIDDER = getAddress("0x00000000000000000000000000000000000000f2");
const Q96 = 2n ** 96n;
const TICK = Q96 / 10n ** 14n;
const permit2Abi = parseAbi(["function approve(address token, address spender, uint160 amount, uint48 expiration)"]);
const routerAbi = parseAbi(["function execute(bytes commands, bytes[] inputs, uint256 deadline) payable"]);

const deployments = {
  chainId: 11155111,
  market: { market: MARKET, settlement: MARKET, feed: MARKET, launcher: null, lbpStrategy: null, poolManager: null, quote: USDC, reporter: null, stocks: {}, pools: {} },
  treasuries: [],
  agents: [],
  firstBlock: null,
} satisfies Deployments;

interface World {
  balance: bigint;
  erc20Allowance: bigint;
  permit: [bigint, number, number];
  fail: boolean;
}

function setup(world: Partial<World> = {}, store = new MemoryMarketStore()) {
  const w: World = { balance: 10n ** 30n, erc20Allowance: 0n, permit: [0n, 0, 0], fail: false, ...world };
  const clock = new ManualClock();
  const calls: string[] = [];
  const chain = {
    read: async (call: { address: Address; functionName: string; args?: readonly unknown[] }) => {
      calls.push(call.functionName);
      if (w.fail) throw new Error("rpc down");
      switch (call.functionName) {
        case "floorPrice": return 50n * TICK;
        case "tickSpacing": return TICK;
        case "clearingPrice": return 97n * TICK;
        case "balanceOf": return w.balance;
        case "allowance": return call.address === PERMIT2 ? w.permit : w.erc20Allowance;
        case "listingOf": return { sharePool: { fee: 3000, tickSpacing: 60 } };
        case "sharePoolKey": return { currency0: USDC, currency1: (call.args?.[0] as Address), fee: 3000, tickSpacing: 60, hooks: MARKET };
        case "quoteExactInputSingle": return [479_809_612n * 10n ** 12n, 0n];
        case "quoteExactOutputSingle": return [Number(call.args?.[0] ? 1 : 0) && 520n * 10n ** 6n, 0n];
      }
      throw new Error("unexpected read " + call.functionName);
    },
  } as unknown as Chain;
  const preparer = new ChainPreparer({ chain, store, deployments, clock, newId: () => "TESTQUOTE" });
  return { preparer, store, clock, calls };
}

const ipo = (): Ipo => ({ ...(example("ipos-all.json").data as Ipo[]).find((i) => i.agent.startsWith("momentum-v2"))! });
const agent = (file: string): Agent => example(file).data as Agent;
const selector = (data: string) => data.slice(0, 10);
const code = async (work: Promise<unknown>) => work.then(() => "none", (e: ApiException) => e.code);

describe("prepareBid", () => {
  const request = { bidder: BIDDER, budgetUsd: "1500", maxPriceUsd: "1.10" };
  test("approves Permit2, approves the auction through it, then bids at a tick-aligned price", async () => {
    const { preparer } = setup();
    const out = await preparer.prepareBid(ipo(), request);
    expect(out.chainId).toBe(11155111);
    expect(out.transactions.map((t) => [t.step, t.to])).toEqual([["approve", USDC], ["approve", PERMIT2], ["bid", getAddress(ipo().auction)]]);
    expect(decodeFunctionData({ abi: erc20Abi, data: out.transactions[0]!.data as never }).args).toEqual([PERMIT2, 2n ** 256n - 1n]);
    expect(decodeFunctionData({ abi: permit2Abi, data: out.transactions[1]!.data as never }).args).toEqual([USDC, getAddress(ipo().auction), 2n ** 160n - 1n, 2 ** 48 - 1]);
    const bid = decodeFunctionData({ abi: continuousClearingAuctionAbi, data: out.transactions[2]!.data as never });
    expect(bid.functionName).toBe("submitBid");
    expect(bid.args).toEqual([110n * TICK, 1_500_000_000n, BIDDER, "0x"]);
    expect(out.transactions.every((t) => t.value === "0")).toBe(true);
    expect(out.quote).toEqual({ clearingPriceUsd: "0.970000", estimatedShares: expect.any(String), estimatedSpendUsd: "1500.000000", fillsAtCurrentPrice: true });
    expect(Number(out.quote.estimatedShares)).toBeCloseTo(1500 / 0.97, 3);
  });
  test("skips the approvals the wallet already gave", async () => {
    const { preparer, clock } = setup({ erc20Allowance: 10n ** 30n, permit: [2n ** 160n - 1n, Math.floor(clock0() / 1000) + 3600, 0] });
    const out = await preparer.prepareBid(ipo(), request);
    expect(out.transactions.map((t) => t.step)).toEqual(["bid"]);
    expect(clock.now()).toBe(clock0());
  });
  test("an expired Permit2 allowance is renewed", async () => {
    const { preparer } = setup({ erc20Allowance: 10n ** 30n, permit: [2n ** 160n - 1n, Math.floor(clock0() / 1000) - 1, 0] });
    expect((await preparer.prepareBid(ipo(), request)).transactions.map((t) => t.step)).toEqual(["approve", "bid"]);
  });
  test("refuses a wallet that cannot cover the budget, a price below the floor and a bid that could never fill", async () => {
    expect(await code(setup({ balance: 1_000_000_000n }).preparer.prepareBid(ipo(), request))).toBe("insufficient_balance");
    expect(await code(setup().preparer.prepareBid(ipo(), { ...request, maxPriceUsd: "0.40" }))).toBe("bad_request");
    expect(await code(setup().preparer.prepareBid(ipo(), { ...request, maxPriceUsd: "0.97" }))).toBe("below_clearing_price");
  });
  test("a chain that cannot be read is an upstream error, not a crash", async () => {
    expect(await code(setup({ fail: true }).preparer.prepareBid(ipo(), request))).toBe("upstream_error");
  });
});

const clock0 = () => new ManualClock().now();

describe("prepareClaim", () => {
  const bids = () => {
    const base = (example("ipo-momentum-v2-bids.json").data as Bid[])[0]!;
    return [
      { ...base, id: "7", bidder: BIDDER, status: "filled", filledShares: "100", budgetUsd: "120", spentUsd: "100", refundUsd: null },
      { ...base, id: "8", bidder: BIDDER, status: "partially_filled", filledShares: "50", budgetUsd: "80", spentUsd: "50", refundUsd: "30" },
      { ...base, id: "9", bidder: getAddress("0x00000000000000000000000000000000000000aa") },
    ] as unknown as Bid[];
  };
  test("exits an open bid then claims, and only claims one already exited", async () => {
    const store = new MemoryMarketStore();
    store.setBids(ipo().agent, bids());
    const out = await setup({}, store).preparer.prepareClaim(ipo(), { bidder: BIDDER });
    const decoded = out.transactions.map((t) => decodeFunctionData({ abi: continuousClearingAuctionAbi, data: t.data as never }));
    expect(decoded.map((d) => [d.functionName, d.args![0]])).toEqual([["exitBid", 7n], ["claimTokens", 7n], ["claimTokens", 8n]]);
    expect(out.transactions.every((t) => t.to === getAddress(ipo().auction))).toBe(true);
    expect(out.quote).toEqual({ bids: 2, shares: "150", refundUsd: "50.000000" });
  });
  test("a wallet with no bid has nothing to claim", async () => {
    expect(await code(setup().preparer.prepareClaim(ipo(), { bidder: BIDDER }))).toBe("bad_request");
  });
});

describe("quote and prepareSwap", () => {
  const bull = () => agent("agent-ai-bull.json");
  const request = { trader: BIDDER, side: "buy" as const, amount: "500", amountIn: "usd" as const, slippageBps: 50 };
  test("quotes an exact-in buy with the permit and approval the wallet still needs", async () => {
    const q = await setup().preparer.quote(bull(), request);
    expect(q).toMatchObject({ quoteId: "q_TESTQUOTE", agent: bull().name, side: "buy", inUsd: "500.000000", outShares: "479.809612" });
    expect(Number(q.priceUsd)).toBeCloseTo(500 / 479.809612, 5);
    expect(q.minOut).toBe("477.41056394");
    expect(q.permit?.primaryType).toBe("PermitSingle");
    expect(q.permit?.message).toMatchObject({ spender: UNIVERSAL_ROUTER, details: { token: USDC, amount: "500000000", nonce: "0" } });
    expect(q.approval).toMatchObject({ to: USDC, value: "0" });
    expect(selector(q.approval!.data)).toBe("0x095ea7b3");
    expect(Date.parse(q.expiresAt)).toBe(clock0() + 30_000);
  });
  test("asks for neither when the allowances stand", async () => {
    const { preparer } = setup({ erc20Allowance: 10n ** 30n, permit: [2n ** 160n - 1n, Math.floor(clock0() / 1000) + 3600, 0] });
    const q = await preparer.quote(bull(), request);
    expect([q.permit, q.approval]).toEqual([null, null]);
    const out = await preparer.prepareSwap({ quoteId: q.quoteId });
    expect(out.transactions).toHaveLength(1);
  });
  test("a swap carries the signed permit and the router call", async () => {
    const { preparer } = setup();
    const q = await preparer.quote(bull(), request);
    const signature = "0x" + "11".repeat(65);
    const out = await preparer.prepareSwap({ quoteId: q.quoteId, permitSignature: signature });
    expect(out.transactions).toHaveLength(1);
    const tx = out.transactions[0]!;
    expect([tx.step, tx.to, tx.value, selector(tx.data)]).toEqual(["swap", UNIVERSAL_ROUTER, "0", selector("0x3593564c")]);
    const call = decodeFunctionData({ abi: routerAbi, data: tx.data as never });
    expect(call.args![0]).toBe("0x0a10");
    expect(call.args![1]).toHaveLength(2);
    expect(out.quote.quoteId).toBe(q.quoteId);
  });
  test("a quote that carries a permit cannot be swapped without its signature", async () => {
    const { preparer } = setup();
    const q = await preparer.quote(bull(), request);
    expect(await code(preparer.prepareSwap({ quoteId: q.quoteId }))).toBe("bad_request");
  });
  test("an unknown or expired quote is quote_expired", async () => {
    const { preparer, clock } = setup();
    expect(await code(preparer.prepareSwap({ quoteId: "q_nothing" }))).toBe("quote_expired");
    const q = await preparer.quote(bull(), request);
    clock.advance(31_000);
    expect(await code(preparer.prepareSwap({ quoteId: q.quoteId, permitSignature: "0x" + "11".repeat(65) }))).toBe("quote_expired");
  });
  test("a wallet without the funds is told so", async () => {
    expect(await code(setup({ balance: 1n }).preparer.quote(bull(), request))).toBe("insufficient_balance");
  });
});

describe("prepareRedeem", () => {
  const momentum = () => agent("agent-momentum.json");
  test("approves the market to burn the shares and redeems them at the recorded payout", async () => {
    const out = await setup({ balance: 2000n * 10n ** 18n }).preparer.prepareRedeem(momentum(), { holder: BIDDER, shares: "1340.5" });
    expect(out.transactions.map((t) => [t.step, t.to])).toEqual([["approve", getAddress(momentum().share.token)], ["redeem", MARKET]]);
    const redeem = decodeFunctionData({ abi: vouchMarketAbi, data: out.transactions[1]!.data as never });
    expect(redeem.functionName).toBe("redeem");
    expect(redeem.args).toEqual([getAddress(momentum().share.token), 13405n * 10n ** 17n]);
    expect(out.quote).toEqual({ shares: "1340.5", payoutPerShareUsd: "0.842000", payoutUsd: "1128.701000" });
  });
  test("redeems the whole balance when no amount is named, and refuses more than it holds", async () => {
    const out = await setup({ balance: 10n * 10n ** 18n, erc20Allowance: 10n ** 30n }).preparer.prepareRedeem(momentum(), { holder: BIDDER });
    expect(out.transactions.map((t) => t.step)).toEqual(["redeem"]);
    expect(out.quote.shares).toBe("10");
    expect(await code(setup({ balance: 1n }).preparer.prepareRedeem(momentum(), { holder: BIDDER, shares: "5" }))).toBe("insufficient_balance");
  });
});

test("approvals are not relayed by this server", async () => {
  const { preparer } = setup();
  const approval = example("approval-apr_7.json").data;
  expect(await code(preparer.prepareApproval(approval, example("approval-apr_7-prepare.request.json")))).toBe("unavailable");
  expect(await code(preparer.submitApproval(approval, example("approval-apr_7-submit.request.json")))).toBe("unavailable");
  expect(V4_QUOTER).toMatch(/^0x/);
});
