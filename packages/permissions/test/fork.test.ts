// The whole grant, trade and revoke on a fork of Sepolia, against MetaMask's deployed
// DelegationManager, Uniswap's Universal Router and VouchMarket's live share pools. Runs when
// FORK_RPC_URL points at an anvil fork of Sepolia started with --hardfork prague, for example
//   anvil --fork-url $SEPOLIA_RPC_URL --chain-id 11155111 --hardfork prague
// and is skipped otherwise.

import { describe, expect, test } from "bun:test";
import { vouchMarketAbi } from "@agentic-markets/abis";
import { createPublicClient, createTestClient, createWalletClient, erc20Abi, http, parseUnits, publicActions, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";
import { grantLikeMetaMask } from "../dev/metamask-emulator.ts";
import {
  allowanceRequest,
  decodeContext,
  decodeGrantTerms,
  DELEGATION_MANAGER,
  delegationManagerAbi,
  disableDelegationCalldata,
  hashDelegation,
  periodEnforcerAbi,
  periodTerms,
  ENFORCERS,
  redeemCalldata,
  routerPaidSwapCalldata,
  selfBatchCalldata,
  STATELESS_DELEGATOR,
  tokenTransfer,
  UNIVERSAL_ROUTER,
  type PoolKey,
} from "../src/index.ts";

const RPC = process.env["FORK_RPC_URL"];
const MARKET: Address = "0x7eC36f33EdfaB50230bD637E80Ecfdd83f6C1855";
const TUSDC: Address = "0xe9a5187Feb5C50EA57C0CD22B8Bb1c44aC08a71A";
const AI_BULL: Address = "0xE23203c57Fb4056A07014751f75ecb5aEf038C00";
const ISSUER: Address = "0xD0640A4E28191b213d320E0171f7B9666D3dA522";
const V4_QUOTER: Address = "0x61B3f2011A92d183C7dbaDBdA940a7555Ccf9227";

// Anvil's well-known development keys; they hold nothing on any real network.
const principal = privateKeyToAccount("0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a");
const session = privateKeyToAccount("0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6");
const stranger = privateKeyToAccount("0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a");

const quoterAbi = [
  { type: "function", name: "quoteExactInputSingle", stateMutability: "nonpayable", inputs: [{ name: "params", type: "tuple", components: [{ name: "poolKey", type: "tuple", components: [{ name: "currency0", type: "address" }, { name: "currency1", type: "address" }, { name: "fee", type: "uint24" }, { name: "tickSpacing", type: "int24" }, { name: "hooks", type: "address" }] }, { name: "zeroForOne", type: "bool" }, { name: "exactAmount", type: "uint128" }, { name: "hookData", type: "bytes" }] }], outputs: [{ name: "amountOut", type: "uint256" }, { name: "gasEstimate", type: "uint256" }] },
] as const;

describe.skipIf(!RPC)("on a Sepolia fork: grant, agent trade, revoke", () => {
  const transport = http(RPC);
  const publicClient = createPublicClient({ chain: sepolia, transport });
  const testClient = createTestClient({ chain: sepolia, transport, mode: "anvil" }).extend(publicActions);
  const wallet = (account: typeof principal) => createWalletClient({ account, chain: sepolia, transport });

  test("the agent buys shares for the principal within the cap, and nothing after the principal revokes", async () => {
    for (const a of [principal, session, stranger]) await testClient.setBalance({ address: a.address, value: parseUnits("10", 18) });
    await testClient.impersonateAccount({ address: ISSUER });
    await testClient.setBalance({ address: ISSUER, value: parseUnits("10", 18) });
    const mint = await createWalletClient({ account: ISSUER, chain: sepolia, transport }).writeContract({ address: TUSDC, abi: [{ type: "function", name: "mint", stateMutability: "nonpayable", inputs: [{ name: "to", type: "address" }, { name: "amount", type: "uint256" }], outputs: [] }], functionName: "mint", args: [principal.address, parseUnits("500", 6)] });
    await publicClient.waitForTransactionReceipt({ hash: mint });

    const now = Number((await publicClient.getBlock()).timestamp);
    const request = allowanceRequest({ chainId: 11155111, from: principal.address, session: session.address, token: TUSDC, amount: parseUnits("100", 6), startTime: now - 60, expiry: now + 86_400, justification: "Buy ai-bull shares for me" });
    const granted = await grantLikeMetaMask(wallet(principal), publicClient, principal, request);
    const [delegation] = decodeContext(granted.context);
    expect(delegation!.delegator).toBe(principal.address);
    expect(delegation!.delegate).toBe(session.address);
    const terms = decodeGrantTerms(delegation!.caveats);
    expect(terms.amount).toBe(parseUnits("100", 6));
    expect(terms.expiry).toBe(now + 86_400);
    const id = hashDelegation(delegation!);
    expect(await publicClient.readContract({ address: DELEGATION_MANAGER, abi: delegationManagerAbi, functionName: "getDelegationHash", args: [{ ...delegation!, caveats: delegation!.caveats.map((c) => ({ ...c })) }] })).toBe(id);

    const listing = (await publicClient.readContract({ address: MARKET, abi: vouchMarketAbi, functionName: "listingOf", args: [AI_BULL] })) as { sharePool: { fee: number; tickSpacing: number } };
    const key = (await publicClient.readContract({ address: MARKET, abi: vouchMarketAbi, functionName: "sharePoolKey", args: [AI_BULL, listing.sharePool.fee, listing.sharePool.tickSpacing] })) as PoolKey;
    const spend = parseUnits("40", 6);
    const zeroForOne = key.currency0.toLowerCase() === TUSDC.toLowerCase();
    const { result } = await publicClient.simulateContract({ address: V4_QUOTER, abi: quoterAbi, functionName: "quoteExactInputSingle", args: [{ poolKey: key, zeroForOne, exactAmount: spend, hookData: "0x" }] });
    const minOut = (result[0] * 99n) / 100n;

    const buy = (amount: bigint, min: bigint) =>
      selfBatchCalldata([
        { target: DELEGATION_MANAGER, value: 0n, callData: redeemCalldata(granted.context, tokenTransfer(TUSDC, UNIVERSAL_ROUTER, amount)) },
        { target: UNIVERSAL_ROUTER, value: 0n, callData: routerPaidSwapCalldata({ key, tokenIn: TUSDC, tokenOut: AI_BULL, amountIn: amount, minAmountOut: min, recipient: principal.address, deadline: now + 3_600 }) },
      ]);

    const usdcBefore = await publicClient.readContract({ address: TUSDC, abi: erc20Abi, functionName: "balanceOf", args: [principal.address] });
    const sharesBefore = await publicClient.readContract({ address: AI_BULL, abi: erc20Abi, functionName: "balanceOf", args: [principal.address] });
    const sessionWallet = wallet(session);
    const authorization = await sessionWallet.signAuthorization({ contractAddress: STATELESS_DELEGATOR, executor: "self" });
    const tx = await sessionWallet.sendTransaction({ authorizationList: [authorization], to: session.address, data: buy(spend, minOut) });
    const receipt = await publicClient.waitForTransactionReceipt({ hash: tx });
    expect(receipt.status).toBe("success");

    const usdcAfter = await publicClient.readContract({ address: TUSDC, abi: erc20Abi, functionName: "balanceOf", args: [principal.address] });
    const sharesAfter = await publicClient.readContract({ address: AI_BULL, abi: erc20Abi, functionName: "balanceOf", args: [principal.address] });
    expect(usdcBefore - usdcAfter).toBe(spend);
    expect(sharesAfter - sharesBefore).toBeGreaterThanOrEqual(minOut);
    for (const holder of [session.address, UNIVERSAL_ROUTER]) {
      expect(await publicClient.readContract({ address: AI_BULL, abi: erc20Abi, functionName: "balanceOf", args: [holder] })).toBe(0n);
    }
    const [available] = await publicClient.readContract({ address: ENFORCERS.ERC20PeriodTransferEnforcer, abi: periodEnforcerAbi, functionName: "getAvailableAmount", args: [id, DELEGATION_MANAGER, periodTerms(delegation!.caveats)] });
    expect(available).toBe(parseUnits("60", 6));

    // Over the cap: the enforcer refuses and the whole batch reverts, so nothing moves.
    await expect(sessionWallet.sendTransaction({ to: session.address, data: buy(parseUnits("61", 6), 1n), gas: 2_000_000n }).then((h) => publicClient.waitForTransactionReceipt({ hash: h })).then((r) => r.status)).resolves.toBe("reverted");
    // Only the session account can redeem it.
    await expect(publicClient.call({ account: stranger.address, to: DELEGATION_MANAGER, data: redeemCalldata(granted.context, tokenTransfer(TUSDC, stranger.address, 1n)) })).rejects.toThrow();

    // The principal revokes from their own account; the next redemption is refused.
    const revoke = await wallet(principal).sendTransaction({ to: DELEGATION_MANAGER, data: disableDelegationCalldata(delegation!) });
    expect((await publicClient.waitForTransactionReceipt({ hash: revoke })).status).toBe("success");
    expect(await publicClient.readContract({ address: DELEGATION_MANAGER, abi: delegationManagerAbi, functionName: "disabledDelegations", args: [id] })).toBe(true);
    await expect(publicClient.call({ account: session.address, to: session.address, data: buy(parseUnits("1", 6), 1n) })).rejects.toThrow(/CannotUseADisabledDelegation|0x05baa052|revert/i);
    expect(await publicClient.readContract({ address: TUSDC, abi: erc20Abi, functionName: "balanceOf", args: [principal.address] })).toBe(usdcAfter);
  }, 120_000);
});
