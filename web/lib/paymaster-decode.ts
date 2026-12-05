import { decodeAbiParameters, decodeFunctionData, encodeAbiParameters, encodeFunctionData, getAddress, hexToBigInt, parseAbi, parseAbiParameters, size, slice, toFunctionSelector, type Abi, type Address, type Hex } from "viem";

/** One call a smart account would make on the user's behalf. */
export interface Call {
  to: Address;
  value: bigint;
  data: Hex;
}

export type AccountFormat =
  | "execute(address,uint256,bytes)"
  | "executeBatch((address,uint256,bytes)[])"
  | "executeBatch(address[],bytes[])"
  | "executeBatch(address[],uint256[],bytes[])"
  | "erc7579.single"
  | "erc7579.batch"
  | "erc7821.batchWithOpData"
  | "safe4337.call"
  | "safe4337.multiSend"
  | "safe7579.setupSafe";

export type Decoded = { ok: true; format: AccountFormat; calls: Call[] } | { ok: false; reason: string };

/** Safe's canonical MultiSend and MultiSendCallOnly deployments (v1.3.0, its EIP-155 variant, and v1.4.1). */
export const SAFE_MULTISEND = new Set(
  [
    "0xA238CBeb142c10Ef7Ad8442C6D1f9E89e07e7761",
    "0x40A2aCCbd92BCA938b02010E17A5b8929b49130D",
    "0x998739BFdAAdde7C933B942a68053933098f9EDa",
    "0xA1dabEF33b3B82c7814B6D82A79e50F4AC44102B",
    "0x38869bf66a61cF6bDB996A6aE40D5853Fd43B526",
    "0x9641d764fc13c8B624c04430C7356C1C7C8102e2",
  ].map((a) => a.toLowerCase()),
);

const abis = {
  execute: parseAbi(["function execute(address target, uint256 value, bytes data)"]),
  executeBatchTuple: parseAbi(["function executeBatch((address target, uint256 value, bytes data)[] calls)"]),
  executeBatchPairs: parseAbi(["function executeBatch(address[] dest, bytes[] func)"]),
  executeBatchTriples: parseAbi(["function executeBatch(address[] dest, uint256[] value, bytes[] func)"]),
  execute7579: parseAbi(["function execute(bytes32 mode, bytes executionData)"]),
  safeExecute: parseAbi(["function executeUserOp(address to, uint256 value, bytes data, uint8 operation)"]),
  safeExecuteWithError: parseAbi(["function executeUserOpWithErrorString(address to, uint256 value, bytes data, uint8 operation)"]),
  multiSend: parseAbi(["function multiSend(bytes transactions)"]),
  setupSafe: parseAbi([
    "function setupSafe((address singleton, address[] owners, uint256 threshold, address setupTo, bytes setupData, address safe7579, (address module, bytes initData)[] validators, bytes callData) initData)",
  ]),
  initSafe7579: parseAbi([
    "function initSafe7579(address safe7579, (address module, bytes initData)[] executors, (address module, bytes initData)[] fallbacks, (address module, bytes initData)[] hooks, address[] attesters, uint8 threshold)",
  ]),
};

/** EntryPoint v0.7's IAccountExecute.executeUserOp(PackedUserOperation,bytes32): the account runs callData[4:] on itself (Kernel v3 with hooks). */
export const ACCOUNT_EXECUTE_SELECTOR = "0x8dd7712f";

const selectorOf = (abi: Abi): Hex => toFunctionSelector(abi[0] as Parameters<typeof toFunctionSelector>[0]);
const selectors = Object.fromEntries(Object.entries(abis).map(([k, abi]) => [k, selectorOf(abi)])) as Record<keyof typeof abis, Hex>;

const executionsParams = parseAbiParameters("(address target, uint256 value, bytes callData)[]");
const executionsWithOpDataParams = parseAbiParameters("(address to, uint256 value, bytes data)[], bytes");

const lower = (hex: string) => hex.toLowerCase();

/**
 * Rhinestone's Safe7579 v1, which Reown's v7 email and social accounts run on. A new account's proxy starts on the
 * launchpad, and its first userOp calls setupSafe: that moves it to Safe 1.4.1 with the adapter as its 7579 layer,
 * then runs initData.callData, the ERC-7579 execute carrying the user's calls.
 */
export const SAFE7579_LAUNCHPAD = "0x7579011aB74c46090561ea277Ba79D510c6C00ff";
export const SAFE7579_ADAPTER = "0x7579EE8307284F293B1927136486880611F20002";
/** Safe v1.4.1's singleton and its L2 variant. */
export const SAFE_141_SINGLETONS = new Set(["0x41675C099F32341bf84BFc5382aF534df5C7461a", "0x29fcB43b46531BcA003ddC8FCB67FFE91900C762"].map(lower));

/**
 * Decodes calldata against one function and accepts it only if re-encoding the decoded arguments
 * gives back the same bytes, so a non-canonical or padded payload is refused rather than guessed at.
 */
export function decodeStrict(abi: Abi, data: Hex): readonly unknown[] | null {
  try {
    const { args } = decodeFunctionData({ abi, data });
    const again = encodeFunctionData({ abi, args } as Parameters<typeof encodeFunctionData>[0]);
    return lower(again) === lower(data) ? (args ?? []) : null;
  } catch {
    return null;
  }
}

function exactParams<const P extends readonly { type: string }[]>(params: P, data: Hex): readonly unknown[] | null {
  try {
    const values = decodeAbiParameters(params, data);
    const again = encodeAbiParameters(params, values as never);
    return lower(again) === lower(data) ? values : null;
  } catch {
    return null;
  }
}

type Tuple = { target?: Address; to?: Address; value: bigint; callData?: Hex; data?: Hex };
const fromTuple = (t: Tuple): Call => ({ to: getAddress((t.target ?? t.to)!), value: t.value, data: (t.callData ?? t.data)! });

function decode7579(mode: Hex, executionData: Hex): Decoded {
  const callType = slice(mode, 0, 1);
  const execType = slice(mode, 1, 2);
  const unused = slice(mode, 2, 6);
  const modeSelector = slice(mode, 6, 10);
  if (execType !== "0x00" && execType !== "0x01") return { ok: false, reason: `ERC-7579 exec type ${execType} is not supported.` };
  if (unused !== "0x00000000") return { ok: false, reason: "ERC-7579 mode has non-zero unused bytes." };
  if (callType === "0x00") {
    if (modeSelector !== "0x00000000") return { ok: false, reason: `ERC-7579 mode selector ${modeSelector} is not supported for a single call.` };
    if (size(executionData) < 52) return { ok: false, reason: "ERC-7579 single execution is shorter than target and value." };
    const to = getAddress(slice(executionData, 0, 20));
    const value = hexToBigInt(slice(executionData, 20, 52));
    const data = size(executionData) === 52 ? "0x" : slice(executionData, 52);
    return { ok: true, format: "erc7579.single", calls: [{ to, value, data }] };
  }
  if (callType === "0x01") {
    if (modeSelector === "0x00000000") {
      const decoded = exactParams(executionsParams, executionData);
      if (!decoded) return { ok: false, reason: "ERC-7579 batch execution data does not decode." };
      return { ok: true, format: "erc7579.batch", calls: (decoded[0] as readonly Tuple[]).map(fromTuple) };
    }
    if (modeSelector === "0x78210001") {
      const decoded = exactParams(executionsWithOpDataParams, executionData);
      if (!decoded) return { ok: false, reason: "ERC-7821 batch execution data does not decode." };
      return { ok: true, format: "erc7821.batchWithOpData", calls: (decoded[0] as readonly Tuple[]).map(fromTuple) };
    }
    return { ok: false, reason: `ERC-7579 mode selector ${modeSelector} is not supported.` };
  }
  return { ok: false, reason: `ERC-7579 call type ${callType} (delegatecall or staticcall) is not sponsored.` };
}

/** Parses Safe MultiSend's packed transactions: operation (1) | to (20) | value (32) | data length (32) | data. */
export function decodeMultiSendTransactions(packed: Hex): Call[] | string {
  const calls: Call[] = [];
  const total = size(packed);
  let at = 0;
  while (at < total) {
    if (total - at < 85) return "MultiSend transaction is truncated.";
    const operation = Number(hexToBigInt(slice(packed, at, at + 1)));
    const to = getAddress(slice(packed, at + 1, at + 21));
    const value = hexToBigInt(slice(packed, at + 21, at + 53));
    const length = hexToBigInt(slice(packed, at + 53, at + 85));
    if (length > BigInt(total - at - 85)) return "MultiSend transaction data runs past the end.";
    const end = at + 85 + Number(length);
    const data = length === 0n ? "0x" : slice(packed, at + 85, end);
    if (operation !== 0) return "MultiSend delegatecall is not sponsored.";
    calls.push({ to, value, data });
    at = end;
  }
  return calls;
}

function decodeSafe(args: readonly unknown[], format: "safe4337.call"): Decoded {
  const [to, value, data, operation] = args as [Address, bigint, Hex, number];
  if (operation === 0) return { ok: true, format, calls: [{ to: getAddress(to), value, data }] };
  if (operation !== 1) return { ok: false, reason: `Safe operation ${operation} is not supported.` };
  if (!SAFE_MULTISEND.has(lower(to))) return { ok: false, reason: "Safe delegatecall is sponsored only into Safe's MultiSend." };
  if (value !== 0n) return { ok: false, reason: "Safe delegatecall into MultiSend carries ETH." };
  const inner = decodeStrict(abis.multiSend, data);
  if (!inner) return { ok: false, reason: "Safe MultiSend payload does not decode." };
  const calls = decodeMultiSendTransactions(inner[0] as Hex);
  if (typeof calls === "string") return { ok: false, reason: calls };
  return { ok: true, format: "safe4337.multiSend", calls };
}

/**
 * A new Safe7579 account's setupSafe, accepted only on Safe 1.4.1 with Safe7579 v1's adapter and launchpad, no modules
 * to install (installing one calls into it), and an ERC-7579 execute as the call it runs. Reown's v7 accounts install
 * none: the Safe's own owner signs through the adapter.
 */
function decodeSafe7579Setup(args: readonly unknown[]): Decoded {
  const init = args[0] as { singleton: Address; setupTo: Address; setupData: Hex; safe7579: Address; validators: readonly unknown[]; callData: Hex };
  if (!SAFE_141_SINGLETONS.has(lower(init.singleton))) return { ok: false, reason: "Safe7579 setupSafe names a singleton other than Safe 1.4.1." };
  if (lower(init.safe7579) !== lower(SAFE7579_ADAPTER)) return { ok: false, reason: "Safe7579 setupSafe names an adapter other than Safe7579 v1." };
  if (lower(init.setupTo) !== lower(SAFE7579_LAUNCHPAD)) return { ok: false, reason: "Safe7579 setupSafe delegates its setup somewhere other than the launchpad." };
  const setup = decodeStrict(abis.initSafe7579, init.setupData);
  if (!setup) return { ok: false, reason: "Safe7579 setup data is not the launchpad's initSafe7579." };
  const [adapter, executors, fallbacks, hooks] = setup as [Address, readonly unknown[], readonly unknown[], readonly unknown[]];
  if (lower(adapter) !== lower(SAFE7579_ADAPTER)) return { ok: false, reason: "Safe7579 setup names an adapter other than Safe7579 v1." };
  if (init.validators.length + executors.length + fallbacks.length + hooks.length > 0) return { ok: false, reason: "Safe7579 setup installs modules, which VouchMarket does not sponsor." };
  const inner = decodeAccountCalls(init.callData, false);
  if (!inner.ok) return inner;
  if (inner.format !== "erc7579.single" && inner.format !== "erc7579.batch") return { ok: false, reason: "Safe7579 setupSafe runs something other than an ERC-7579 execute." };
  return { ok: true, format: "safe7579.setupSafe", calls: inner.calls };
}

/**
 * Decodes a userOp's callData into the calls the account will make, for the account formats VouchMarket's
 * wallets use: Coinbase Smart Wallet and Base Account, SimpleAccount and LightAccount, ERC-7579 and ERC-7821
 * accounts (MetaMask's 7702 delegator, Kernel v3, Nexus, Safe7579, including a new Safe7579's setupSafe), and Safe
 * with the Safe4337Module.
 */
export function decodeAccountCalls(callData: Hex, allowAccountExecutePrefix = true): Decoded {
  if (size(callData) < 4) return { ok: false, reason: "callData is shorter than a function selector." };
  const selector = lower(slice(callData, 0, 4));
  if (selector === ACCOUNT_EXECUTE_SELECTOR) {
    if (!allowAccountExecutePrefix) return { ok: false, reason: "Nested executeUserOp prefix." };
    return decodeAccountCalls(slice(callData, 4), false);
  }
  switch (selector) {
    case selectors.execute: {
      const args = decodeStrict(abis.execute, callData);
      if (!args) break;
      const [to, value, data] = args as [Address, bigint, Hex];
      return { ok: true, format: "execute(address,uint256,bytes)", calls: [{ to: getAddress(to), value, data }] };
    }
    case selectors.executeBatchTuple: {
      const args = decodeStrict(abis.executeBatchTuple, callData);
      if (!args) break;
      return { ok: true, format: "executeBatch((address,uint256,bytes)[])", calls: (args[0] as readonly Tuple[]).map(fromTuple) };
    }
    case selectors.executeBatchPairs: {
      const args = decodeStrict(abis.executeBatchPairs, callData);
      if (!args) break;
      const [dest, func] = args as [readonly Address[], readonly Hex[]];
      if (dest.length !== func.length) return { ok: false, reason: "executeBatch arrays differ in length." };
      return { ok: true, format: "executeBatch(address[],bytes[])", calls: dest.map((to, i) => ({ to: getAddress(to), value: 0n, data: func[i]! })) };
    }
    case selectors.executeBatchTriples: {
      const args = decodeStrict(abis.executeBatchTriples, callData);
      if (!args) break;
      const [dest, value, func] = args as [readonly Address[], readonly bigint[], readonly Hex[]];
      if (dest.length !== func.length || (value.length !== 0 && value.length !== dest.length)) return { ok: false, reason: "executeBatch arrays differ in length." };
      return { ok: true, format: "executeBatch(address[],uint256[],bytes[])", calls: dest.map((to, i) => ({ to: getAddress(to), value: value[i] ?? 0n, data: func[i]! })) };
    }
    case selectors.execute7579: {
      const args = decodeStrict(abis.execute7579, callData);
      if (!args) break;
      return decode7579(args[0] as Hex, args[1] as Hex);
    }
    case selectors.setupSafe: {
      const args = decodeStrict(abis.setupSafe, callData);
      if (!args) break;
      return decodeSafe7579Setup(args);
    }
    case selectors.safeExecute:
    case selectors.safeExecuteWithError: {
      const args = decodeStrict(selector === selectors.safeExecute ? abis.safeExecute : abis.safeExecuteWithError, callData);
      if (!args) break;
      return decodeSafe(args, "safe4337.call");
    }
    default:
      return { ok: false, reason: `callData selector ${selector} is not a smart-account execute function VouchMarket decodes.` };
  }
  return { ok: false, reason: `callData for selector ${selector} is not canonically ABI-encoded.` };
}
