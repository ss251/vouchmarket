// The check an agent runs on a prepared buy before it signs: a real prepared buy, built with the same
// encoders the API uses, is accepted, and each way a compromised or mistyped preparer could bend it is
// refused with its reason.

import { describe, expect, test } from "bun:test";
import { parseUnits, type Address, type Hex } from "viem";
import { encodeContext, ROOT_AUTHORITY, type Delegation } from "../src/delegation.ts";
import { redeemCalldata, selfBatchCalldata, tokenTransfer } from "../src/execute.ts";
import { checkPreparedBuy } from "../src/guard.ts";
import { routerPaidSwapCalldata, type PoolKey } from "../src/router.ts";
import { DELEGATION_MANAGER, STATELESS_DELEGATOR, UNIVERSAL_ROUTER } from "../src/sepolia.ts";
import type { PermissionBuyPrepared } from "../src/types.ts";

const TUSDC: Address = "0xe9a5187Feb5C50EA57C0CD22B8Bb1c44aC08a71A";
const SHARE: Address = "0x303A3D49aDe0186A2e75679Db9aeF2Bf0225c3A3";
const PRINCIPAL: Address = "0x6F7B40Bdc6BcF6963c84d411bf3388E104A1C1c4";
const SESSION: Address = "0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65";
const STRANGER: Address = "0x92db14e403b83dfe3df233f83dfa3a0d7096f21ca9b0d6d6b8d88b2b4ec1564e";
const key: PoolKey = { currency0: SHARE, currency1: TUSDC, fee: 3000, tickSpacing: 60, hooks: "0x451d47f0Cb17096ecf516BA0E2B0CFBc8fC02880" };

const signed = (delegator: Address = PRINCIPAL, salt = 1n): Delegation => ({ delegate: SESSION, delegator, authority: ROOT_AUTHORITY, caveats: [], salt, signature: ("0x" + "11".repeat(65)) as Hex });
const context = encodeContext([signed()]);
const otherContext = encodeContext([signed(PRINCIPAL, 2n)]);

/** The buy the API prepares, with the pieces a test can bend. */
function buy(o: { amount?: bigint; paid?: bigint; paidTo?: Address; token?: Address; tokenOut?: Address; recipient?: Address; to?: Address; value?: string; authorization?: PermissionBuyPrepared["authorization"]; data?: Hex } = {}): PermissionBuyPrepared {
  const amount = o.amount ?? parseUnits("20", 6);
  return {
    chainId: 11155111,
    permission: "0x" as Hex,
    agent: "ai-bull.vouchmarket.eth",
    quote: { spendUsd: "20.000000", estimatedShares: "15", minimumShares: "14", priceUsd: "1.3", navUsd: null, premiumPct: null },
    transaction: {
      from: SESSION,
      to: o.to ?? SESSION,
      data:
        o.data ??
        selfBatchCalldata([
          { target: DELEGATION_MANAGER, value: 0n, callData: redeemCalldata(context, tokenTransfer(o.token ?? TUSDC, o.paidTo ?? UNIVERSAL_ROUTER, o.paid ?? amount)) },
          { target: UNIVERSAL_ROUTER, value: 0n, callData: routerPaidSwapCalldata({ key, tokenIn: o.token ?? TUSDC, tokenOut: o.tokenOut ?? SHARE, amountIn: amount, minAmountOut: parseUnits("14", 18), recipient: o.recipient ?? PRINCIPAL, deadline: 1_800_000_000 }) },
        ]),
      // A payload off the network is not type-checked: the check reads the value as it arrives.
      value: (o.value ?? "0") as "0",
      description: "buy",
    },
    authorization: o.authorization ?? null,
    remainingUsdAfter: "0.000000",
    expiresAt: null,
  };
}

const grant = { principal: PRINCIPAL, token: TUSDC, tokenSymbol: "tUSDC", remainingUsd: "20.000000", id: "" };
/** The grant's id is the delegation's hash, which the context carries. */
async function idOf(c: Hex): Promise<string> {
  const { hashDelegation, decodeContext } = await import("../src/delegation.ts");
  return hashDelegation(decodeContext(c)[0]!);
}

describe("the agent's check on a prepared buy", () => {
  test("accepts the buy the API prepares", async () => {
    const prepared = buy();
    expect(checkPreparedBuy({ prepared, session: SESSION, grant: { ...grant, id: await idOf(context) } })).toBeNull();
  });

  test("accepts the first buy from a key that has not delegated its code yet", async () => {
    const prepared = buy({ authorization: { contractAddress: STATELESS_DELEGATOR, chainId: 11155111 } });
    expect(checkPreparedBuy({ prepared, session: SESSION, grant: { ...grant, id: await idOf(context) } })).toBeNull();
  });

  test("refuses an authorization that would point the key's code at another contract", async () => {
    const prepared = buy({ authorization: { contractAddress: STRANGER, chainId: 11155111 } });
    expect(checkPreparedBuy({ prepared, session: SESSION, grant: { ...grant, id: await idOf(context) } })).toContain("StatelessDeleGator");
  });

  test("refuses a transaction that is not from this session account, or that carries ETH", async () => {
    const id = await idOf(context);
    expect(checkPreparedBuy({ prepared: buy({ to: STRANGER }), session: SESSION, grant: { ...grant, id } })).toContain("not to this session account");
    expect(checkPreparedBuy({ prepared: buy({ value: "1" }), session: SESSION, grant: { ...grant, id } })).toContain("wei");
    expect(checkPreparedBuy({ prepared: buy({ data: "0xdeadbeef" }), session: SESSION, grant: { ...grant, id } })).not.toBeNull();
  });

  test("refuses a redemption for a permission that is not this one", async () => {
    const prepared = buy({ data: selfBatchCalldata([{ target: DELEGATION_MANAGER, value: 0n, callData: redeemCalldata(otherContext, tokenTransfer(TUSDC, UNIVERSAL_ROUTER, parseUnits("20", 6))) }, { target: UNIVERSAL_ROUTER, value: 0n, callData: routerPaidSwapCalldata({ key, tokenIn: TUSDC, tokenOut: SHARE, amountIn: parseUnits("20", 6), minAmountOut: 1n, recipient: PRINCIPAL, deadline: 1_800_000_000 }) }]) });
    expect(checkPreparedBuy({ prepared, session: SESSION, grant: { ...grant, id: await idOf(context) } })).toContain("not for this permission");
  });

  test("refuses a redemption that moves more than the swap spends", async () => {
    const prepared = buy({ amount: parseUnits("20", 6), paid: parseUnits("50", 6) });
    expect(checkPreparedBuy({ prepared, session: SESSION, grant: { ...grant, id: await idOf(context) } })).toContain("the redemption would move");
  });

  test("refuses a redemption that pays anywhere but the buy's router", async () => {
    const prepared = buy({ paidTo: SESSION });
    expect(checkPreparedBuy({ prepared, session: SESSION, grant: { ...grant, id: await idOf(context) } })).toContain("not the buy's router");
  });

  test("refuses a redemption over another token", async () => {
    const prepared = buy({ token: SHARE });
    expect(checkPreparedBuy({ prepared, session: SESSION, grant: { ...grant, id: await idOf(context) } })).toContain("not tUSDC");
  });

  test("refuses a swap that pays out the permission's own token, or pays someone else", async () => {
    const id = await idOf(context);
    expect(checkPreparedBuy({ prepared: buy({ tokenOut: TUSDC }), session: SESSION, grant: { ...grant, id } })).toContain("pay out");
    expect(checkPreparedBuy({ prepared: buy({ recipient: SESSION }), session: SESSION, grant: { ...grant, id } })).toContain("not the principal");
  });

  test("refuses a swap for more than the permission has left", async () => {
    const prepared = buy({ amount: parseUnits("30", 6) });
    expect(checkPreparedBuy({ prepared, session: SESSION, grant: { ...grant, remainingUsd: "20.000000", id: await idOf(context) } })).toContain("more than the 20.000000 tUSDC");
  });

  test("refuses a batch that is not one redemption and one swap", async () => {
    const one = selfBatchCalldata([{ target: DELEGATION_MANAGER, value: 0n, callData: redeemCalldata(context, tokenTransfer(TUSDC, UNIVERSAL_ROUTER, 1n)) }]);
    expect(checkPreparedBuy({ prepared: buy({ data: one }), session: SESSION, grant: { ...grant, id: await idOf(context) } })).toContain("one redemption and one swap");
  });
});
