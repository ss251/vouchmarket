// The ERC-7715 `wallet_requestExecutionPermissions` request and response, as raw JSON-RPC so it
// works on any EIP-1193 provider: the hand-rolled wallet code today, wagmi or AppKit's connector
// provider tomorrow. The shapes follow @metamask/smart-accounts-kit 2.0.0's
// permissionRequestToRpc; test/permissions.test.ts checks that this builds the same request. It
// imports nothing, so the dashboard can use it from any build without this package's dependencies.

type Address = `0x${string}`;
type Hex = `0x${string}`;

const isAddress = (v: unknown): v is Address => typeof v === "string" && /^0x[0-9a-fA-F]{40}$/.test(v);
const isHex = (v: unknown): v is Hex => typeof v === "string" && /^0x[0-9a-fA-F]*$/.test(v);
const toHex = (v: bigint | number): Hex => `0x${v.toString(16)}`;

export interface Eip1193 {
  request(args: { method: string; params?: unknown }): Promise<unknown>;
}

export interface RpcPermissionRequest {
  chainId: Hex;
  from?: Address;
  to: Address;
  permission: { type: "erc20-token-allowance" | "erc20-token-periodic"; data: Record<string, unknown>; isAdjustmentAllowed: boolean };
  rules: Array<{ type: "expiry"; data: { timestamp: number } }>;
}

export interface RpcPermissionResponse {
  chainId: Hex;
  from?: Address;
  to: Address;
  permission: { type: string; data: Record<string, unknown>; isAdjustmentAllowed: boolean };
  rules?: Array<{ type: string; data: Record<string, unknown> }> | null;
  context: Hex;
  delegationManager: Address;
  dependencies?: Array<{ factory: Hex; factoryData: Hex }>;
}

/** Addresses go to the wallet exactly as given; pass them checksummed. */
export interface GrantRequest {
  chainId: number;
  /** The principal's account, so the wallet asks the right one. */
  from?: Address;
  /** The session account that will redeem the permission: the agent's own key. */
  session: Address;
  token: Address;
  /** Raw token units. */
  amount: bigint;
  /** Unix seconds. */
  startTime: number;
  /** Unix seconds. */
  expiry: number;
  justification: string;
  /** Let the person lower the amount or shorten the time in their wallet. */
  adjustable?: boolean;
}

/** An ERC-20 allowance: one total cap until the expiry. MetaMask 13.32.1 or later. */
export function allowanceRequest(g: GrantRequest): RpcPermissionRequest {
  return {
    ...(g.from ? { from: g.from } : {}),
    chainId: toHex(g.chainId),
    permission: {
      type: "erc20-token-allowance",
      data: { tokenAddress: g.token, allowanceAmount: toHex(g.amount), startTime: g.startTime, justification: g.justification },
      isAdjustmentAllowed: g.adjustable ?? true,
    },
    to: g.session,
    rules: [{ type: "expiry", data: { timestamp: g.expiry } }],
  };
}

/**
 * The same cap as an ERC-20 periodic permission whose one period spans the whole window, for
 * MetaMask 13.23 to 13.32, which grant periodic permissions but not allowances.
 */
export function periodicRequest(g: GrantRequest): RpcPermissionRequest {
  return {
    ...(g.from ? { from: g.from } : {}),
    chainId: toHex(g.chainId),
    permission: {
      type: "erc20-token-periodic",
      data: { tokenAddress: g.token, periodAmount: toHex(g.amount), periodDuration: Math.max(1, g.expiry - g.startTime), startTime: g.startTime, justification: g.justification },
      isAdjustmentAllowed: g.adjustable ?? true,
    },
    to: g.session,
    rules: [{ type: "expiry", data: { timestamp: g.expiry } }],
  };
}

export class PermissionRequestError extends Error {
  constructor(
    message: string,
    readonly reason: "unsupported" | "rejected" | "failed",
  ) {
    super(message);
  }
}

const code = (e: unknown): number | undefined => {
  const x = e as { code?: unknown; cause?: { code?: unknown } };
  const c = typeof x?.code === "number" ? x.code : typeof x?.cause?.code === "number" ? x.cause.code : undefined;
  return c;
};

/** Is this error the wallet saying it does not know the method or the permission type? */
export function isUnsupported(e: unknown): boolean {
  const c = code(e);
  const text = String((e as { message?: unknown })?.message ?? e).toLowerCase();
  return c === -32601 || c === 4200 || c === -32602 && /permission type|not supported|unsupported/.test(text) || /method not found|does not exist|not supported|unsupported/.test(text);
}

const isRejection = (e: unknown) => code(e) === 4001 || /user rejected|user denied|rejected the request/i.test(String((e as { message?: unknown })?.message ?? e));

/** Checks the fields every later step relies on. */
export function parsePermissionResponse(raw: unknown): RpcPermissionResponse {
  const list = Array.isArray(raw) ? raw : null;
  const r = list?.[0] as Partial<RpcPermissionResponse> | undefined;
  if (!r || !isHex(r.context) || r.context.length < 10 || !isAddress(r.delegationManager ?? "") || !isAddress(r.to ?? "")) {
    throw new PermissionRequestError("The wallet answered without a permission context.", "failed");
  }
  return r as RpcPermissionResponse;
}

/**
 * Asks the wallet for the grant: an allowance first, then the periodic form when the wallet knows
 * ERC-7715 but not allowances. Throws PermissionRequestError with "unsupported" when the wallet
 * has no ERC-7715 at all.
 */
export async function requestGrant(provider: Eip1193, g: GrantRequest): Promise<RpcPermissionResponse> {
  const ask = async (req: RpcPermissionRequest) => parsePermissionResponse(await provider.request({ method: "wallet_requestExecutionPermissions", params: [req] }));
  try {
    return await ask(allowanceRequest(g));
  } catch (first) {
    if (isRejection(first)) throw new PermissionRequestError("You declined the permission in your wallet.", "rejected");
    if (first instanceof PermissionRequestError) throw first;
    if (!isUnsupported(first)) throw new PermissionRequestError(String((first as Error)?.message ?? first), "failed");
    try {
      return await ask(periodicRequest(g));
    } catch (second) {
      if (isRejection(second)) throw new PermissionRequestError("You declined the permission in your wallet.", "rejected");
      if (second instanceof PermissionRequestError) throw second;
      if (isUnsupported(second)) {
        throw new PermissionRequestError("This wallet does not grant ERC-7715 Advanced Permissions. MetaMask 13.23 or later does.", "unsupported");
      }
      throw new PermissionRequestError(String((second as Error)?.message ?? second), "failed");
    }
  }
}
