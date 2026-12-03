import { bytesToHex, stringToBytes, type Hex } from "viem";
import { labelhash, namehash, normalize } from "viem/ens";

/**
 * DNS wire-format encoding of an ENS name (RFC 1035 section 3.1), as ENSv2 setters and the
 * Universal Resolver expect: each label is prefixed by its byte length, terminated by a zero byte.
 * `payrun.eth` becomes `0x06 payrun 0x03 eth 0x00`.
 */
export function dnsEncode(name: string): Hex {
  const normalized = name === "" ? "" : normalize(name);
  const labels = normalized === "" ? [] : normalized.split(".");
  const parts: number[] = [];
  for (const label of labels) {
    const bytes = stringToBytes(label);
    if (bytes.length === 0) throw new Error(`empty label in "${name}"`);
    if (bytes.length > 255) throw new Error(`label longer than 255 bytes in "${name}"`);
    parts.push(bytes.length, ...bytes);
  }
  parts.push(0);
  return bytesToHex(Uint8Array.from(parts));
}

/** Namehash of a normalised name (EIP-137). */
export function nodeOf(name: string): Hex {
  return namehash(name === "" ? "" : normalize(name));
}

/** Splits `a.b.eth` into its first label and the parent name. */
export function splitName(name: string): { label: string; parent: string } {
  const i = name.indexOf(".");
  if (i <= 0) throw new Error(`"${name}" has no parent`);
  return { label: name.slice(0, i), parent: name.slice(i + 1) };
}

export { labelhash };
