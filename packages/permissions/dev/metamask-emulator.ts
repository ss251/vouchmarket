// A stand-in for the MetaMask extension's side of ERC-7715, for tests and the recorded demo on a
// Sepolia fork, where no extension runs. It does what the extension does for an ERC-20 allowance or
// periodic request: upgrade the account to MetaMask's EIP-7702 implementation when it is not yet,
// build the same caveats with MetaMask's own @metamask/7715-permission-types (plus the expiry
// rule's TimestampEnforcer and the account's NonceEnforcer nonce), sign the delegation with the
// account's key, and answer with the permission context. It is never shipped to the dashboard.

import { createErc20TokenAllowanceCaveats, createErc20TokenPeriodicCaveats } from "@metamask/7715-permission-types";
import { concatHex, hexToBigInt, padHex, toHex, type Account, type Address, type Hex, type PublicClient, type WalletClient } from "viem";
import { delegationTypedData, encodeContext, ROOT_AUTHORITY, type Caveat, type Delegation } from "../src/delegation.ts";
import { delegationDesignator, isDelegatedTo } from "../src/execute.ts";
import type { RpcPermissionRequest, RpcPermissionResponse } from "../src/request.ts";
import { DELEGATION_MANAGER, ENFORCERS, STATELESS_DELEGATOR } from "../src/sepolia.ts";
import { nonceEnforcerAbi } from "../src/terms.ts";

const contracts = { erc20PeriodTransferEnforcer: ENFORCERS.ERC20PeriodTransferEnforcer, valueLteEnforcer: ENFORCERS.ValueLteEnforcer } as never;

/** Sends the EIP-7702 upgrade MetaMask performs for an account that has not delegated yet. */
export async function upgradeToMetaMaskSmartAccount(wallet: WalletClient, publicClient: PublicClient, account: Account): Promise<Hex | null> {
  const code = await publicClient.getCode({ address: account.address });
  if (isDelegatedTo(code, STATELESS_DELEGATOR)) return null;
  const authorization = await wallet.signAuthorization({ account: account as never, contractAddress: STATELESS_DELEGATOR, executor: "self" });
  const hash = await wallet.sendTransaction({ account: account as never, chain: wallet.chain, authorizationList: [authorization], to: account.address, data: "0x" });
  await publicClient.waitForTransactionReceipt({ hash });
  return hash;
}

export async function grantLikeMetaMask(wallet: WalletClient, publicClient: PublicClient, account: Account, request: RpcPermissionRequest): Promise<RpcPermissionResponse> {
  await upgradeToMetaMaskSmartAccount(wallet, publicClient, account);
  const p = request.permission;
  const base = (p.type === "erc20-token-allowance" ? createErc20TokenAllowanceCaveats({ permission: p as never, contracts }) : createErc20TokenPeriodicCaveats({ permission: p as never, contracts })) as Caveat[];
  const expiry = request.rules.find((r) => r.type === "expiry")?.data.timestamp;
  const nonce = await publicClient.readContract({ address: ENFORCERS.NonceEnforcer, abi: nonceEnforcerAbi, functionName: "currentNonce", args: [DELEGATION_MANAGER, account.address] });
  const caveats: Caveat[] = [
    ...base.map((c) => ({ enforcer: c.enforcer, terms: c.terms.toLowerCase() as Hex, args: "0x" as Hex })),
    ...(expiry ? [{ enforcer: ENFORCERS.TimestampEnforcer, terms: concatHex([padHex("0x0", { size: 16 }), padHex(toHex(expiry), { size: 16 })]), args: "0x" as Hex }] : []),
    { enforcer: ENFORCERS.NonceEnforcer, terms: padHex(toHex(nonce), { size: 32 }), args: "0x" },
  ];
  const salt = hexToBigInt(toHex(crypto.getRandomValues(new Uint8Array(32))));
  const unsigned = { delegate: request.to, delegator: account.address, authority: ROOT_AUTHORITY, caveats, salt };
  const signature = await wallet.signTypedData({ account: account as never, ...delegationTypedData(unsigned, Number(hexToBigInt(request.chainId)), DELEGATION_MANAGER) });
  const delegation: Delegation = { ...unsigned, signature };
  return {
    chainId: request.chainId,
    from: account.address,
    to: request.to,
    permission: p,
    rules: request.rules,
    context: encodeContext([delegation]),
    delegationManager: DELEGATION_MANAGER,
    dependencies: [],
  };
}

export { delegationDesignator };
export type { Address };
