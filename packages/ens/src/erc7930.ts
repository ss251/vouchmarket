import { bytesToHex, getAddress, hexToBytes, type Address, type Hex } from "viem";

/**
 * ERC-7930 Interoperable Address, version 1, for EVM (eip155) chains, and the ENSIP-31
 * `payment-preference` record built from them.
 *
 *   version (2 bytes, 0x0001) | chainType (2 bytes, 0x0000 = eip155)
 *   | chainRefLength (1) | chainRef (big-endian chain id) | addressLength (1) | address
 *
 * A zero-length address is a Chain Identifier and stands for the chain's native asset.
 */

const VERSION_1 = 0x0001;
const CHAIN_TYPE_EIP155 = 0x0000;

export type PaymentAsset = {
  chainId: bigint;
  /** Token contract, or `null` for the chain's native asset. */
  token: Address | null;
};

export class MalformedPaymentPreference extends Error {}

function chainIdBytes(chainId: bigint): number[] {
  if (chainId <= 0n) throw new Error(`chain id must be positive, got ${chainId}`);
  const out: number[] = [];
  for (let v = chainId; v > 0n; v >>= 8n) out.unshift(Number(v & 0xffn));
  if (out.length > 255) throw new Error("chain id too long");
  return out;
}

/** Encodes one asset as an ERC-7930 v1 entry. */
export function encodeEntry(asset: PaymentAsset): Hex {
  const ref = chainIdBytes(asset.chainId);
  const addr = asset.token ? Array.from(hexToBytes(getAddress(asset.token))) : [];
  return bytesToHex(
    Uint8Array.from([
      VERSION_1 >> 8,
      VERSION_1 & 0xff,
      CHAIN_TYPE_EIP155 >> 8,
      CHAIN_TYPE_EIP155 & 0xff,
      ref.length,
      ...ref,
      addr.length,
      ...addr,
    ]),
  );
}

/** Encodes an ENSIP-31 record: entries concatenated without delimiters, in preference order. */
export function encodePaymentPreference(assets: PaymentAsset[]): Hex {
  return `0x${assets.map((a) => encodeEntry(a).slice(2)).join("")}`;
}

/**
 * Parses an ENSIP-31 record. Per the ENSIP, any malformed entry invalidates the whole record,
 * so this throws instead of returning a partial list. Entries on non-EVM chain types are
 * rejected because nothing in this system can pay them.
 */
export function decodePaymentPreference(record: Hex): PaymentAsset[] {
  const b = hexToBytes(record);
  const out: PaymentAsset[] = [];
  let i = 0;
  const need = (n: number) => {
    if (i + n > b.length) throw new MalformedPaymentPreference(`truncated entry at byte ${i}`);
  };
  while (i < b.length) {
    need(5);
    const version = (b[i]! << 8) | b[i + 1]!;
    const chainType = (b[i + 2]! << 8) | b[i + 3]!;
    if (version !== VERSION_1) throw new MalformedPaymentPreference(`unsupported version ${version}`);
    if (chainType !== CHAIN_TYPE_EIP155)
      throw new MalformedPaymentPreference(`unsupported chain type ${chainType}`);
    const refLen = b[i + 4]!;
    i += 5;
    if (refLen === 0) throw new MalformedPaymentPreference("entry has no chain reference");
    need(refLen + 1);
    let chainId = 0n;
    for (let k = 0; k < refLen; k++) chainId = (chainId << 8n) | BigInt(b[i + k]!);
    i += refLen;
    const addrLen = b[i]!;
    i += 1;
    if (addrLen !== 0 && addrLen !== 20)
      throw new MalformedPaymentPreference(`EVM address length ${addrLen}`);
    need(addrLen);
    const token = addrLen === 0 ? null : getAddress(bytesToHex(b.slice(i, i + 20)));
    i += addrLen;
    out.push({ chainId, token });
  }
  return out;
}

/** The earliest entry for `chainId`, which is the recipient's first choice on that chain. */
export function preferredAssetOn(assets: PaymentAsset[], chainId: bigint): PaymentAsset | undefined {
  return assets.find((a) => a.chainId === chainId);
}
