// ERC-7579 execution encodings, the ERC-7710 redemption, and the one transaction a session account
// sends to buy shares with a principal's permission.

import { concatHex, decodeAbiParameters, decodeFunctionData, encodeAbiParameters, encodeFunctionData, encodePacked, erc20Abi, getAddress, hexToBigInt, size, slice, type Address, type Hex } from "viem";
import { delegationManagerAbi } from "./delegation.ts";

export interface Execution {
  target: Address;
  value: bigint;
  callData: Hex;
}

/** ERC-7579 mode codes: call type in the first byte, everything else default. */
export const SINGLE_DEFAULT_MODE: Hex = "0x0000000000000000000000000000000000000000000000000000000000000000";
export const BATCH_DEFAULT_MODE: Hex = "0x0100000000000000000000000000000000000000000000000000000000000000";

export function encodeSingleExecution(e: Execution): Hex {
  return encodePacked(["address", "uint256", "bytes"], [e.target, e.value, e.callData]);
}

export function encodeBatchExecution(es: readonly Execution[]): Hex {
  return encodeAbiParameters(
    [{ type: "tuple[]", components: [{ name: "target", type: "address" }, { name: "value", type: "uint256" }, { name: "callData", type: "bytes" }] }],
    [es.map((e) => ({ ...e }))],
  );
}

/** `redeemDelegations` for one permission and one call made from the principal's account. */
export function redeemCalldata(context: Hex, call: Execution): Hex {
  return encodeFunctionData({ abi: delegationManagerAbi, functionName: "redeemDelegations", args: [[context], [SINGLE_DEFAULT_MODE], [encodeSingleExecution(call)]] });
}

/**
 * Reads back a `redeemCalldata` call: which permission it redeems and the one call the principal's account
 * will make under it, so an agent can check what it is about to let the DelegationManager do.
 */
export function readRedemption(data: Hex): { contexts: readonly Hex[]; execution: Execution } {
  const [contexts, modes, executions] = decodeFunctionData({ abi: delegationManagerAbi, data }).args as [readonly Hex[], readonly Hex[], readonly Hex[]];
  if (contexts.length !== 1 || executions.length !== 1) throw new Error("The redemption is not one permission and one call.");
  if (modes[0] !== SINGLE_DEFAULT_MODE) throw new Error("The redemption is not a single default-mode call.");
  const packed = executions[0]!;
  if (size(packed) < 52) throw new Error("The redemption's call is too short to hold a target and a value.");
  return { contexts, execution: { target: getAddress(slice(packed, 0, 20)), value: hexToBigInt(slice(packed, 20, 52)), callData: slice(packed, 52) } };
}

/** The call the principal's account makes under an ERC-20 permission: a plain `transfer`. */
export function tokenTransfer(token: Address, to: Address, amount: bigint): Execution {
  return { target: token, value: 0n, callData: encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [to, amount] }) };
}

export const smartAccountAbi = [
  { type: "function", name: "execute", stateMutability: "payable", inputs: [{ name: "_mode", type: "bytes32" }, { name: "_executionCalldata", type: "bytes" }], outputs: [] },
] as const;

/** A batch the session account sends to itself; MetaMask's EIP-7702 implementation runs it for its own key. */
export function selfBatchCalldata(es: readonly Execution[]): Hex {
  return encodeFunctionData({ abi: smartAccountAbi, functionName: "execute", args: [BATCH_DEFAULT_MODE, encodeBatchExecution(es)] });
}

/** The code an EIP-7702 account carries while it delegates to `implementation`. */
export function delegationDesignator(implementation: Address): Hex {
  return concatHex(["0xef0100", implementation]);
}

export function isDelegatedTo(code: Hex | undefined, implementation: Address): boolean {
  return (code ?? "0x").toLowerCase() === delegationDesignator(implementation).toLowerCase();
}

/** Reads back a `selfBatchCalldata` call: the calls the session account is asked to run. */
export function readSelfBatch(data: Hex): Execution[] {
  const [mode, executionCalldata] = decodeFunctionData({ abi: smartAccountAbi, data }).args as [Hex, Hex];
  if (mode !== BATCH_DEFAULT_MODE) throw new Error("The prepared transaction is not a default-mode batch.");
  const [calls] = decodeAbiParameters([{ type: "tuple[]", components: [{ name: "target", type: "address" }, { name: "value", type: "uint256" }, { name: "callData", type: "bytes" }] }], executionCalldata) as [Execution[]];
  return calls.map((c) => ({ target: c.target, value: c.value, callData: c.callData }));
}
