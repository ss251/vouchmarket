// Shared plumbing for the buyer agent's Bloxchain governed account (a BasicAccount clone).
// Addresses come only from the official-deployed-addresses.json that ships in @bloxchain/contracts.

import {
  BasicFactory,
  GuardController,
  MetaTransactionSigner,
  RuntimeRBAC,
  getOfficialAddress,
  getOfficialBasicMint,
  basicFactorySendGasLimit,
  resolveOfficialNetwork,
  assertNetworkIsOfficial,
  type MetaTransaction,
  type MetaTxParams,
  type OfficialAddressesFile,
  type TxAction,
} from "@bloxchain/sdk";
import officialFile from "@bloxchain/contracts/official-deployed-addresses.json" with { type: "json" };
import { keccak256, stringToBytes, toFunctionSelector, type Account, type Address, type Hex, type PublicClient, type WalletClient } from "viem";
import { sepolia } from "viem/chains";

export const chain = sepolia;
const network = resolveOfficialNetwork(officialFile as unknown as OfficialAddressesFile, sepolia.id);
assertNetworkIsOfficial(network);

export const official = {
  catalog: network.catalog,
  ...getOfficialBasicMint(network),
  mintGasLimit: basicFactorySendGasLimit(network),
  runtimeRBACDefinitions: getOfficialAddress(network, "RuntimeRBACDefinitions"),
  guardControllerDefinitions: getOfficialAddress(network, "GuardControllerDefinitions"),
  explorer: network.explorer,
};

/** A role's id on the account: keccak256 of its name, as RuntimeRBAC stores it. */
export const roleHash = (name: string): Hex => keccak256(stringToBytes(name));

/** Bit i set for every TxAction i: the uint16 bitmap a FunctionPermission carries. */
export function actionsBitmap(actions: readonly TxAction[]): number {
  return actions.reduce<number>((bits, a) => bits | (1 << a), 0);
}

export function permission(selector: Hex, actions: readonly TxAction[], handlers: Hex[] = [selector]) {
  return { functionSelector: selector, grantedActionsBitmap: actionsBitmap(actions), handlerForSelectors: handlers };
}

export const selectorOf = (signature: string): Hex => toFunctionSelector(signature);

export function factory(pc: PublicClient, wc?: WalletClient) {
  return new BasicFactory(pc, wc, official.factory, chain, official.mintGasLimit);
}
export function guard(pc: PublicClient, account: Address, wc?: WalletClient) {
  return new GuardController(pc, wc, account, chain);
}
export function rbac(pc: PublicClient, account: Address, wc?: WalletClient) {
  return new RuntimeRBAC(pc, wc, account, chain);
}

/**
 * Signs a meta-transaction's contract-generated digest with a local viem account. The digest is
 * signed raw (no EIP-191 prefix), which is what EngineBlox recovers against; the key never leaves
 * the viem account object.
 */
export async function signMeta(pc: PublicClient, accountAddress: Address, unsigned: MetaTransaction, signer: Account): Promise<MetaTransaction> {
  if (!signer.sign) throw new Error("signer cannot sign a raw digest");
  const metaSigner = new MetaTransactionSigner(pc, undefined, accountAddress, chain);
  const signature = await signer.sign({ hash: unsigned.message });
  return metaSigner.createSignedMetaTransactionWithSignature(unsigned, signature);
}

/** Meta-tx params for a new request, valid for `ttl` seconds of chain time. */
export async function newMetaParams(
  pc: PublicClient,
  accountAddress: Address,
  handlerSelector: Hex,
  action: TxAction,
  signer: Address,
  ttl = 900n,
): Promise<MetaTxParams> {
  return guard(pc, accountAddress).createMetaTxParams(accountAddress, handlerSelector, action, ttl, 0n, signer);
}

export const explorerTx = (hash: Hex) => `${official.explorer}/tx/${hash}`;
export const explorerAddress = (a: Address) => `${official.explorer}/address/${a}`;
