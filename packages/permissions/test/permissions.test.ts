// Every encoder in this package against MetaMask's own SDK (@metamask/smart-accounts-kit 2.0.0 and
// @metamask/7715-permission-types 2.0.0), so a delegation the MetaMask extension signs decodes,
// hashes and redeems the way the DelegationManager expects.

import { describe, expect, test } from "bun:test";
import { createErc20TokenAllowanceCaveats, createErc20TokenPeriodicCaveats } from "@metamask/7715-permission-types";
import { getSmartAccountsEnvironment } from "@metamask/smart-accounts-kit";
import { erc7715ProviderActions } from "@metamask/smart-accounts-kit/actions";
import { DelegationManager } from "@metamask/smart-accounts-kit/contracts";
import { encodeBatchExecution as kitBatch, encodeDelegations, decodeDelegations, encodeSingleExecution as kitSingle, hashDelegation as kitHash, SIGNABLE_DELEGATION_TYPED_DATA } from "@metamask/smart-accounts-kit/utils";
import { concatHex, decodeFunctionData, encodeAbiParameters, maxUint256, padHex, toHex, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
  allowanceRequest,
  decodeContext,
  decodeGrantTerms,
  delegationDigest,
  delegationTypedData,
  DELEGATION_MANAGER,
  disableDelegationCalldata,
  encodeBatchExecution,
  encodeContext,
  encodeSingleExecution,
  ENFORCERS,
  GrantTermsError,
  hashDelegation,
  isDelegatedTo,
  delegationDesignator,
  periodicRequest,
  PermissionRequestError,
  redeemCalldata,
  requestGrant,
  ROOT_AUTHORITY,
  routerPaidSwapCalldata,
  selfBatchCalldata,
  STATELESS_DELEGATOR,
  tokenTransfer,
  UNIVERSAL_ROUTER,
  universalRouterAbi,
  smartAccountAbi,
  BATCH_DEFAULT_MODE,
  type Caveat,
  type Delegation,
  type Eip1193,
} from "../src/index.ts";

const env = getSmartAccountsEnvironment(11155111);
const TUSDC: Address = "0xe9a5187Feb5C50EA57C0CD22B8Bb1c44aC08a71A";
const principal = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");
const SESSION: Address = "0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65";
const START = 1_765_000_000;
const EXPIRY = START + 86_400;

const contracts = {
  erc20PeriodTransferEnforcer: ENFORCERS.ERC20PeriodTransferEnforcer,
  valueLteEnforcer: ENFORCERS.ValueLteEnforcer,
} as never;

/** The caveats the MetaMask extension puts on an ERC-20 allowance with an expiry rule. */
function metamaskAllowanceCaveats(amount: bigint, expiry = EXPIRY): Caveat[] {
  const permission = createErc20TokenAllowanceCaveats({ permission: { type: "erc20-token-allowance", isAdjustmentAllowed: false, data: { tokenAddress: TUSDC, allowanceAmount: toHex(amount), startTime: START } } as never, contracts }) as Caveat[];
  return [
    ...permission.map((c) => ({ ...c, terms: c.terms.toLowerCase() as Hex, args: "0x" as Hex })),
    { enforcer: ENFORCERS.TimestampEnforcer, terms: concatHex([padHex("0x0", { size: 16 }), padHex(toHex(expiry), { size: 16 })]), args: "0x" },
    { enforcer: ENFORCERS.NonceEnforcer, terms: padHex("0x0", { size: 32 }), args: "0x" },
  ];
}

function unsigned(caveats: Caveat[]): Omit<Delegation, "signature"> {
  return { delegate: SESSION, delegator: principal.address, authority: ROOT_AUTHORITY, caveats, salt: 7n };
}

async function signed(caveats: Caveat[]): Promise<Delegation> {
  const d = unsigned(caveats);
  const signature = await principal.signTypedData(delegationTypedData(d, 11155111, DELEGATION_MANAGER));
  return { ...d, signature };
}

const kitShape = (d: Delegation) => ({ ...d, salt: toHex(d.salt) });

describe("the Delegation Framework on Sepolia", () => {
  test("our addresses are MetaMask's v1.3.0 deployment", () => {
    expect(DELEGATION_MANAGER as string).toBe(env.DelegationManager as string);
    expect(STATELESS_DELEGATOR as string).toBe(env.implementations.EIP7702StatelessDeleGatorImpl as string);
    for (const [name, address] of Object.entries(ENFORCERS)) expect(address as string).toBe((env.caveatEnforcers as Record<string, string>)[name]!);
  });
});

describe("delegations", () => {
  test("a context encodes and decodes exactly as the SDK does", async () => {
    const d = await signed(metamaskAllowanceCaveats(100_000_000n));
    const ours = encodeContext([d]);
    expect(ours.toLowerCase()).toBe((encodeDelegations([kitShape(d)] as never) as Hex).toLowerCase());
    const back = decodeContext(encodeDelegations([kitShape(d)] as never) as Hex);
    expect(back).toEqual([d]);
    expect(decodeDelegations(ours).length).toBe(1);
  });

  test("the hash is the SDK's hashDelegation", async () => {
    const d = await signed(metamaskAllowanceCaveats(100_000_000n));
    expect(hashDelegation(d)).toBe(kitHash(kitShape(d) as never));
  });

  test("the typed data is the SDK's signable delegation, so the principal's signature verifies", async () => {
    const d = unsigned(metamaskAllowanceCaveats(5n));
    const td = delegationTypedData(d, 11155111, DELEGATION_MANAGER);
    expect(td.types).toEqual(SIGNABLE_DELEGATION_TYPED_DATA as never);
    const sig = await principal.signTypedData(td);
    const { recoverAddress } = await import("viem");
    expect(await recoverAddress({ hash: delegationDigest(d, 11155111, DELEGATION_MANAGER), signature: sig })).toBe(principal.address);
  });

  test("disableDelegation and redeemDelegations encode as the SDK's DelegationManager", async () => {
    const d = await signed(metamaskAllowanceCaveats(1n));
    expect(disableDelegationCalldata(d).toLowerCase()).toBe(DelegationManager.encode.disableDelegation({ delegation: kitShape(d) } as never).toLowerCase());
    const context = encodeContext([d]);
    const call = tokenTransfer(TUSDC, UNIVERSAL_ROUTER, 25_000_000n);
    expect(encodeSingleExecution(call)).toBe(kitSingle(call) as Hex);
    expect(encodeBatchExecution([call, call])).toBe(kitBatch([call, call]) as Hex);
    expect(redeemCalldata(context, call).toLowerCase()).toBe(DelegationManager.encode.redeemDelegations({ delegations: [[kitShape(d)]], modes: ["0x0000000000000000000000000000000000000000000000000000000000000000"], executions: [[call]] } as never).toLowerCase());
  });
});

describe("grant terms are read from the caveats", () => {
  test("a MetaMask allowance with an expiry", async () => {
    const t = decodeGrantTerms(metamaskAllowanceCaveats(250_000_000n));
    expect(t).toEqual({ kind: "allowance", token: TUSDC, amount: 250_000_000n, periodSeconds: null, startTime: START, expiry: EXPIRY, redeemers: null, nonce: 0n, otherEnforcers: [] });
  });

  test("a MetaMask periodic grant", () => {
    const permission = createErc20TokenPeriodicCaveats({ permission: { type: "erc20-token-periodic", isAdjustmentAllowed: false, data: { tokenAddress: TUSDC, periodAmount: toHex(10_000_000n), periodDuration: 86_400, startTime: START } } as never, contracts }) as Caveat[];
    const t = decodeGrantTerms(permission);
    expect(t.kind).toBe("periodic");
    expect(t.periodSeconds).toBe(86_400);
    expect(t.amount).toBe(10_000_000n);
    expect(t.expiry).toBeNull();
  });

  test("the tightest expiry and the shared redeemers win; unknown caveats are reported, never widened", () => {
    const caveats: Caveat[] = [
      ...metamaskAllowanceCaveats(1_000_000n, EXPIRY),
      { enforcer: ENFORCERS.TimestampEnforcer, terms: concatHex([padHex(toHex(START + 60), { size: 16 }), padHex(toHex(EXPIRY - 100), { size: 16 })]), args: "0x" },
      { enforcer: ENFORCERS.RedeemerEnforcer, terms: concatHex([SESSION, principal.address]), args: "0x" },
      { enforcer: "0x0000000000000000000000000000000000000Abc", terms: "0x", args: "0x" },
    ];
    const t = decodeGrantTerms(caveats);
    expect(t.expiry).toBe(EXPIRY - 100);
    expect(t.startTime).toBe(START + 60);
    expect(t.redeemers).toEqual([SESSION, principal.address]);
    expect(t.otherEnforcers).toEqual(["0x0000000000000000000000000000000000000Abc"]);
  });

  test("refuses a grant that is not an ERC-20 transfer cap, or that could move ETH", () => {
    const caveats = metamaskAllowanceCaveats(1n);
    expect(() => decodeGrantTerms(caveats.filter((c) => c.enforcer !== ENFORCERS.ERC20PeriodTransferEnforcer))).toThrow(GrantTermsError);
    expect(() => decodeGrantTerms(caveats.filter((c) => c.enforcer !== ENFORCERS.ValueLteEnforcer))).toThrow(GrantTermsError);
    const valued = caveats.map((c) => (c.enforcer === ENFORCERS.ValueLteEnforcer ? { ...c, terms: padHex("0x1", { size: 32 }) } : c));
    expect(() => decodeGrantTerms(valued)).toThrow(/ValueLte/);
  });
});

describe("the ERC-7715 request", () => {
  const grant = { chainId: 11155111, from: principal.address, session: SESSION, token: TUSDC, amount: 100_000_000n, startTime: START, expiry: EXPIRY, justification: "Let the agent buy ai-bull shares for you" };

  test("is byte for byte the SDK's requestExecutionPermissions request", async () => {
    let seen: unknown;
    const client = { chain: { id: 11155111 }, request: async (args: unknown) => ((seen = args), [{ chainId: "0xaa36a7", to: SESSION, permission: { type: "erc20-token-allowance", data: {}, isAdjustmentAllowed: true }, rules: [], context: "0x1234", dependencies: [], delegationManager: DELEGATION_MANAGER }]) };
    await erc7715ProviderActions()(client as never).requestExecutionPermissions([
      { chainId: 11155111, from: principal.address, expiry: EXPIRY, to: SESSION, permission: { type: "erc20-token-allowance", data: { tokenAddress: TUSDC, allowanceAmount: 100_000_000n, startTime: START, justification: grant.justification }, isAdjustmentAllowed: true } },
    ] as never);
    expect((seen as { method: string }).method).toBe("wallet_requestExecutionPermissions");
    expect(JSON.parse(JSON.stringify((seen as { params: unknown[] }).params[0]))).toEqual(JSON.parse(JSON.stringify(allowanceRequest(grant))));
  });

  test("the periodic fallback spans the whole window in one period", () => {
    const r = periodicRequest(grant);
    expect(r.permission.type).toBe("erc20-token-periodic");
    expect(r.permission.data).toMatchObject({ periodAmount: toHex(100_000_000n), periodDuration: 86_400, startTime: START });
  });

  const response = [{ chainId: "0xaa36a7", to: SESSION, permission: {}, rules: [], context: "0xdeadbeef00", dependencies: [], delegationManager: DELEGATION_MANAGER }];

  test("asks for an allowance first and falls back to periodic only when the type is unsupported", async () => {
    const asked: string[] = [];
    const wallet: Eip1193 = {
      request: async ({ params }) => {
        const type = (params as Array<{ permission: { type: string } }>)[0]!.permission.type;
        asked.push(type);
        if (type === "erc20-token-allowance") throw Object.assign(new Error("Permission type erc20-token-allowance is not supported"), { code: -32602 });
        return response;
      },
    };
    const r = await requestGrant(wallet, grant);
    expect(asked).toEqual(["erc20-token-allowance", "erc20-token-periodic"]);
    expect(r.context).toBe("0xdeadbeef00");
  });

  test("names a wallet without ERC-7715, and a person who declines", async () => {
    const none: Eip1193 = { request: async () => { throw Object.assign(new Error("The method wallet_requestExecutionPermissions does not exist"), { code: -32601 }); } };
    await expect(requestGrant(none, grant)).rejects.toMatchObject({ reason: "unsupported" });
    const no: Eip1193 = { request: async () => { throw Object.assign(new Error("User rejected the request."), { code: 4001 }); } };
    await expect(requestGrant(no, grant)).rejects.toMatchObject({ reason: "rejected" });
    const empty: Eip1193 = { request: async () => [] };
    await expect(requestGrant(empty, grant)).rejects.toBeInstanceOf(PermissionRequestError);
  });
});

describe("the session account's one transaction", () => {
  test("redeems into the router and swaps to the principal, as one self-call batch", async () => {
    const d = await signed(metamaskAllowanceCaveats(100_000_000n));
    const context = encodeContext([d]);
    const key = { currency0: TUSDC, currency1: "0xf00000000000000000000000000000000000000d" as Address, fee: 3000, tickSpacing: 60, hooks: "0x451d47f0Cb17096ecf516BA0E2B0CFBc8fC02880" as Address };
    const swap = routerPaidSwapCalldata({ key, tokenIn: TUSDC, tokenOut: key.currency1, amountIn: 25_000_000n, minAmountOut: 19n * 10n ** 18n, recipient: principal.address, deadline: START + 600 });
    const data = selfBatchCalldata([
      { target: DELEGATION_MANAGER, value: 0n, callData: redeemCalldata(context, tokenTransfer(TUSDC, UNIVERSAL_ROUTER, 25_000_000n)) },
      { target: UNIVERSAL_ROUTER, value: 0n, callData: swap },
    ]);
    const outer = decodeFunctionData({ abi: smartAccountAbi, data });
    expect(outer.args[0]).toBe(BATCH_DEFAULT_MODE);
    const router = decodeFunctionData({ abi: universalRouterAbi, data: swap });
    expect(router.args[0]).toBe("0x10");
    const [actions, params] = (await import("viem")).decodeAbiParameters([{ type: "bytes" }, { type: "bytes[]" }], router.args[1][0]!);
    expect(actions).toBe("0x060b0e");
    expect(params[1]).toBe(encodeAbiParameters([{ type: "address" }, { type: "uint256" }, { type: "bool" }], [TUSDC, 25_000_000n, false]));
    expect(params[2]).toBe(encodeAbiParameters([{ type: "address" }, { type: "address" }, { type: "uint256" }], [key.currency1, principal.address, 0n]));
  });

  test("recognises an account delegated to MetaMask's EIP-7702 implementation", () => {
    expect(isDelegatedTo(delegationDesignator(STATELESS_DELEGATOR), STATELESS_DELEGATOR)).toBe(true);
    expect(isDelegatedTo(delegationDesignator(STATELESS_DELEGATOR).toLowerCase() as Hex, STATELESS_DELEGATOR)).toBe(true);
    expect(isDelegatedTo("0x", STATELESS_DELEGATOR)).toBe(false);
    expect(maxUint256).toBeGreaterThan(0n);
  });
});
