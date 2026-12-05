// The API's permission service against a fork of Sepolia: the grant a MetaMask account makes, the
// buy the API prepares and the session key sends, the trade read back from the receipt, the
// principal's revocation and the refusal after it, all against MetaMask's deployed
// DelegationManager, Uniswap's Universal Router and VouchMarket's ai-bull share pool. Runs when
// FORK_RPC_URL points at `anvil --fork-url <sepolia> --chain-id 11155111 --hardfork prague`.

import { describe, expect, test } from "bun:test";
import type { Agent } from "@agentic-markets/api-types";
import { allowanceRequest, DELEGATION_MANAGER, isDelegatedTo, STATELESS_DELEGATOR } from "@agentic-markets/permissions";
import { grantLikeMetaMask } from "../../../packages/permissions/dev/metamask-emulator.ts";
import { createPublicClient, createTestClient, createWalletClient, erc20Abi, http, parseUnits, type Address, type Hex, type PublicClient } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";
import { ApiException } from "../src/errors.ts";
import { PermissionService, viemPermissionChain } from "../src/permissions.ts";
import { systemClock } from "../src/clock.ts";
import { example, seedStore } from "./harness.ts";

const RPC = process.env["FORK_RPC_URL"];
const TUSDC: Address = "0xe9a5187Feb5C50EA57C0CD22B8Bb1c44aC08a71A";
const AI_BULL: Address = "0xE23203c57Fb4056A07014751f75ecb5aEf038C00";
const ISSUER: Address = "0xD0640A4E28191b213d320E0171f7B9666D3dA522";
// Anvil development keys, worthless anywhere real.
const principal = privateKeyToAccount("0xdbda1821b80551c9d65939329250298aa3472ba22feea921c0cf5d620ea67b97");
const session = privateKeyToAccount("0x2a871d0798f97d79848a013d4936a73bf4cc922c825d33c1cf7073dff6d409c6");

const market = { market: "0x7eC36f33EdfaB50230bD637E80Ecfdd83f6C1855" as Address, settlement: "0xB2330e3cD7CC5B3688925C5C12402eC0f5a61E7A" as Address, feed: "0x77C6203B5007A5Fbd1b02500F9b8E88e901D4C0B" as Address, launcher: null, lbpStrategy: null, poolManager: "0xE03A1074c86CFeDd5C142C4F04F1a1536e203543" as Address, quote: TUSDC, reporter: null, stocks: {}, pools: {} };

describe.skipIf(!RPC)("the permission service on a Sepolia fork", () => {
  test("registers a MetaMask grant, prepares a buy the session key sends, reads it back, and refuses after the revoke", async () => {
    const transport = http(RPC);
    const publicClient = createPublicClient({ chain: sepolia, transport }) as PublicClient;
    const testClient = createTestClient({ chain: sepolia, transport, mode: "anvil" });
    for (const a of [principal.address, session.address, ISSUER]) await testClient.setBalance({ address: a, value: parseUnits("5", 18) });
    // These are anvil's public keys: on live Sepolia anyone can have left code on the session account, and a
    // reused fork keeps it. Start both accounts from nothing, so the first buy needs the authorization this
    // test is about (FIR-162's finding 18).
    for (const a of [principal.address, session.address]) {
      await testClient.setCode({ address: a, bytecode: "0x" });
      await testClient.setNonce({ address: a, nonce: 0 });
    }
    await testClient.impersonateAccount({ address: ISSUER });
    const mint = await createWalletClient({ account: ISSUER, chain: sepolia, transport }).writeContract({ address: TUSDC, abi: [{ type: "function", name: "mint", stateMutability: "nonpayable", inputs: [{ name: "to", type: "address" }, { name: "amount", type: "uint256" }], outputs: [] }], functionName: "mint", args: [principal.address, parseUnits("200", 6)] });
    await publicClient.waitForTransactionReceipt({ hash: mint });

    // The indexer's view of ai-bull, with the live share token.
    const store = seedStore();
    const agent = example("agent-ai-bull.json").data as Agent;
    store.upsertAgent({ ...agent, status: "listed", share: { ...agent.share, token: AI_BULL }, pool: agent.pool ? { ...agent.pool, halted: false } : agent.pool });
    const service = new PermissionService({ chain: viemPermissionChain(publicClient), store, market, clock: systemClock, statusTtlMs: 0 });

    const now = Number((await publicClient.getBlock()).timestamp);
    const principalWallet = createWalletClient({ account: principal, chain: sepolia, transport });
    const granted = await grantLikeMetaMask(principalWallet, publicClient, principal, allowanceRequest({ chainId: 11155111, from: principal.address, session: session.address, token: TUSDC, amount: parseUnits("50", 6), startTime: now - 30, expiry: now + 3_600, justification: "fork test" }));
    const grant = await service.register({ context: granted.context, delegationManager: granted.delegationManager }, "ai-bull.vouchmarket.eth");
    expect(grant).toMatchObject({ principal: principal.address, session: session.address, capUsd: "50.000000", remainingUsd: "50.000000", status: "active" });

    const upgraded = isDelegatedTo(await publicClient.getCode({ address: session.address }), STATELESS_DELEGATOR);
    expect(upgraded).toBe(false);
    const prepared = await service.prepareBuy(grant.id, "ai-bull.vouchmarket.eth", { amountUsd: "20" });
    expect(prepared.authorization === null).toBe(upgraded);
    const sessionWallet = createWalletClient({ account: session, chain: sepolia, transport });
    const authorizationList = prepared.authorization ? [await sessionWallet.signAuthorization({ contractAddress: prepared.authorization.contractAddress, executor: "self" })] : undefined;
    const sharesBefore = await publicClient.readContract({ address: AI_BULL, abi: erc20Abi, functionName: "balanceOf", args: [principal.address] });
    const hash = await sessionWallet.sendTransaction({ to: prepared.transaction.to, data: prepared.transaction.data, ...(authorizationList ? { authorizationList } : {}) });
    expect((await publicClient.waitForTransactionReceipt({ hash })).status).toBe("success");
    const sharesAfter = await publicClient.readContract({ address: AI_BULL, abi: erc20Abi, functionName: "balanceOf", args: [principal.address] });
    expect(sharesAfter - sharesBefore).toBeGreaterThanOrEqual(parseUnits(prepared.quote.minimumShares, 18));

    const afterBuy = await service.reportTrade(grant.id, hash);
    expect(afterBuy).toMatchObject({ spentUsd: "20.000000", remainingUsd: "30.000000", status: "active" });
    expect(afterBuy.trades).toHaveLength(1);
    expect(afterBuy.trades[0]).toMatchObject({ txHash: hash, agent: "ai-bull.vouchmarket.eth", spentUsd: "20.000000" });

    // Now that the session key runs MetaMask's EIP-7702 code, the next buy needs no authorization and is simulated whole.
    const second = await service.prepareBuy(grant.id, "ai-bull.vouchmarket.eth", { amountUsd: "5" });
    expect(second.authorization).toBeNull();
    await expect(service.prepareBuy(grant.id, "ai-bull.vouchmarket.eth", { amountUsd: "31" })).rejects.toMatchObject({ code: "insufficient_balance" });

    const revoke = await service.prepareRevoke(grant.id);
    const tx = revoke.transactions[0]!;
    const revoked = await principalWallet.sendTransaction({ to: tx.to as Address, data: tx.data as Hex });
    expect((await publicClient.waitForTransactionReceipt({ hash: revoked })).status).toBe("success");
    expect(tx.to).toBe(DELEGATION_MANAGER);
    const after = await service.get(grant.id);
    expect(after).toMatchObject({ status: "revoked", revoked: true, spentUsd: "20.000000" });
    const refused = await service.prepareBuy(grant.id, "ai-bull.vouchmarket.eth", { amountUsd: "5" }).catch((e) => e);
    expect(refused).toBeInstanceOf(ApiException);
    expect((refused as ApiException).code).toBe("not_authorized");
    expect((await service.get(grant.id)).refusals[0]).toMatchObject({ code: "not_authorized", amountUsd: "5" });
    // Even the old prepared transaction, sent anyway, reverts on-chain.
    const stale = await sessionWallet.sendTransaction({ to: second.transaction.to, data: second.transaction.data, gas: 1_500_000n });
    expect((await publicClient.waitForTransactionReceipt({ hash: stale })).status).toBe("reverted");
  }, 180_000);
});
