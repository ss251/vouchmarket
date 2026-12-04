import { ALL_ERROR_ABI, basicAccountAbi } from "@bloxchain/sdk/abi";
import { charterSettlementAbi } from "@agentic-markets/abis";
import type { RefusalCode, RefusedCall } from "@agentic-markets/api-types";
import { decodeAbiParameters, decodeErrorResult, decodeFunctionData, parseAbi, toFunctionSelector, type Abi, type Address, type Hex } from "viem";

const TREASURY_ERRORS = parseAbi([
  "error SignerNotAuthorized(address signer)",
  "error NoPermission(address caller)",
  "error RestrictedOwner(address caller)",
  "error RestrictedBroadcaster(address caller)",
]);

const ERROR_ABI = [...TREASURY_ERRORS, ...(ALL_ERROR_ABI as Abi), ...(charterSettlementAbi as Abi)] as Abi;

export const CALL_SIGNATURES: Record<Exclude<RefusedCall, "other">, string> = {
  trade: "trade(address,bool,uint256,uint256)",
  requestTrade: "requestTrade(address,bool,uint128,uint128)",
  adoptCharter: "adoptCharter((address,uint64,uint128,uint128,uint16,uint16,uint16,uint32,uint128,address[]))",
  approve: "approve(address,uint256)",
  transfer: "transfer(address,uint256)",
};

const CALL_BY_SELECTOR = new Map<string, RefusedCall>(Object.entries(CALL_SIGNATURES).map(([name, sig]) => [toFunctionSelector(sig), name as RefusedCall]));

export const callOf = (selector: Hex): RefusedCall => CALL_BY_SELECTOR.get(selector.toLowerCase()) ?? "other";

const CODES: Record<string, { code: RefusalCode; message: (args: readonly unknown[], symbol: string | null) => string }> = {
  OverTradeLimit: { code: "over_limit", message: () => "The trade is above the charter's automatic limit." },
  OverDailyLimit: { code: "daily_limit", message: () => "The trade would pass the charter's daily limit." },
  AssetNotInCharter: { code: "asset_not_allowed", message: (_a, symbol) => `The charter does not allow ${symbol ?? "that asset"}.` },
  OverWeight: { code: "weight_cap", message: () => "The trade would take the asset past its weight cap." },
  PriceOutOfBand: { code: "price_out_of_band", message: () => "The execution price is outside the charter's band around the reporter's price." },
  PriceStale: { code: "price_stale", message: () => "The reporter's price is too old or marked stale." },
  CharterExpired: { code: "charter_expired", message: () => "The charter has expired." },
  TreasuryHalted: { code: "agent_halted", message: () => "The treasury is halted." },
  NoCharter: { code: "not_allowed_target", message: () => "The treasury has no charter." },
  SignerNotAuthorized: { code: "signer_not_authorized", message: (args) => `${String(args[0])} holds no role that allows this call.` },
  NoPermission: { code: "no_permission", message: (args) => `${String(args[0])} has no permission for this call.` },
  RestrictedOwner: { code: "no_permission", message: () => "Only the account's owner may call this." },
  RestrictedBroadcaster: { code: "no_permission", message: () => "Only the account's broadcaster may call this." },
};

export interface NamedRevert {
  name: string;
  args: readonly unknown[];
}

/** Names revert data with the account's, the settlement's and Bloxchain's errors; `null` when no error matches. */
export function decodeRevert(data: Hex): NamedRevert | null {
  if (data.length < 10) return null;
  try {
    const d = decodeErrorResult({ abi: ERROR_ABI, data });
    return { name: d.errorName, args: (d.args ?? []) as readonly unknown[] };
  } catch {
    return null;
  }
}

export function refusalOf(revert: NamedRevert | null, symbol: string | null) {
  if (!revert) return { code: "unknown" as RefusalCode, message: "The treasury refused the call.", revert: "reverted" };
  const known = CODES[revert.name];
  return {
    code: known?.code ?? ("unknown" as RefusalCode),
    message: known?.message(revert.args, symbol) ?? `The treasury refused the call with ${revert.name}.`,
    revert: revert.args.length ? `${revert.name}(${revert.args.map(String).join(", ")})` : revert.name,
  };
}

/** What a treasury call asked for, read from the relayer's `requestAndApproveExecution` input. */
export interface DecodedCall {
  signer: Address;
  target: Address;
  selector: Hex;
  params: Hex;
}

export function decodeMetaCall(input: Hex): DecodedCall | null {
  try {
    const { functionName, args } = decodeFunctionData({ abi: basicAccountAbi as Abi, data: input });
    if (functionName !== "requestAndApproveExecution") return null;
    const meta = (args as readonly unknown[])[0] as {
      txRecord: { params: { target: Address; executionSelector: Hex; executionParams: Hex } };
      params: { signer: Address };
    };
    return { signer: meta.params.signer, target: meta.txRecord.params.target, selector: meta.txRecord.params.executionSelector, params: meta.txRecord.params.executionParams };
  } catch {
    return null;
  }
}

/** The recipient and amount of a transfer or approve, and the asset, side and amount of a trade. */
export function decodeCallArguments(call: RefusedCall, params: Hex): { to: Address | null; amount: bigint | null; asset: Address | null; buy: boolean | null } {
  try {
    if (call === "transfer" || call === "approve") {
      const [to, amount] = decodeAbiParameters([{ type: "address" }, { type: "uint256" }], params);
      return { to, amount, asset: null, buy: null };
    }
    if (call === "trade" || call === "requestTrade") {
      const [asset, buy, amount] = decodeAbiParameters([{ type: "address" }, { type: "bool" }, { type: "uint256" }, { type: "uint256" }], params);
      return { to: null, amount, asset, buy };
    }
  } catch {
    return { to: null, amount: null, asset: null, buy: null };
  }
  return { to: null, amount: null, asset: null, buy: null };
}
