import { describe, expect, test } from "bun:test";
import { decodeAbiParameters, hashDomain, keccak256, recoverTypedDataAddress, stringToBytes } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { accountsKey, checkConsent, consentTypedData, decodeAccounts, encodeAccounts, encodeProof, proofKey, signConsent } from "../src/ensip28.ts";
import { nodeOf } from "../src/names.ts";

// Values published in ENSIP-28.
const CONSENT_TYPEHASH = "0x8dff32c14409d396587044aa7663b77f60b1d374ec13710f3f0acdc3a810a94d";
const SEPOLIA_DOMAIN_SEPARATOR = "0x0e8de794261382cbb6e04b05bebc36d7e32e3461ee7f992d81fb7236a1419cd6";
const MAINNET_DOMAIN_SEPARATOR = "0xefbd5fd6831eeaf1b039217878898cb25c5afb12a1789321e1e4b870d56bdab0";

describe("ENSIP-28", () => {
  test("Consent type hash matches the ENSIP", () => {
    expect(keccak256(stringToBytes("Consent(bytes32 node,uint256 accountChainId,address account,uint256 expiresAt)"))).toBe(CONSENT_TYPEHASH);
  });
  test("domain separators match the ENSIP for Sepolia and mainnet", () => {
    const types = { EIP712Domain: [{ name: "name", type: "string" }, { name: "version", type: "string" }, { name: "chainId", type: "uint256" }] } as const;
    const sep = consentTypedData({ node: nodeOf("x.eth"), accountChainId: 1n, account: "0x0000000000000000000000000000000000000001", expiresAt: 1n }, 11155111).domain;
    expect(hashDomain({ domain: { ...sep, chainId: BigInt(sep.chainId) }, types })).toBe(SEPOLIA_DOMAIN_SEPARATOR);
    expect(hashDomain({ domain: { ...sep, chainId: 1n }, types })).toBe(MAINNET_DOMAIN_SEPARATOR);
  });
  test("keys follow the ENSIP's format", () => {
    expect(accountsKey(11155111)).toBe("accounts[11155111]");
    expect(proofKey(1, "0xD8dA6BF26964aF9D7eEd9e03E53415D37aA96045")).toBe("accounts[1][0xd8da6bf26964af9d7eed9e03e53415d37aa96045]");
  });
  test("listing and proof values round-trip, and the proof recovers the account", async () => {
    const acct = privateKeyToAccount(generatePrivateKey());
    const c = { node: nodeOf("momentum.vouchmarket.eth"), accountChainId: 11155111n, account: acct.address, expiresAt: 1_900_000_000n };
    const sig = await signConsent(acct, c, 11155111);
    const [expiresAt, signature] = decodeAbiParameters([{ type: "uint256" }, { type: "bytes" }], encodeProof(c.expiresAt, sig));
    expect(expiresAt).toBe(c.expiresAt);
    expect(await recoverTypedDataAddress({ ...consentTypedData(c, 11155111), signature })).toBe(acct.address);
    expect(encodeAccounts([acct.address]).length).toBe(2 + 64);
  });
});

describe("ENSIP-28 consent, checked", () => {
  const acct = privateKeyToAccount(generatePrivateKey());
  const other = privateKeyToAccount(generatePrivateKey());
  const node = nodeOf("ai-bull.vouchmarket.eth");
  const base = { node, accountChainId: 11155111n, account: acct.address, recordsChainId: 11155111, nowSeconds: 1_800_000_000n };
  const proof = async (signer = acct, expiresAt = 1_900_000_000n, forNode = node) =>
    encodeProof(expiresAt, await signer.signTypedData(consentTypedData({ node: forNode, accountChainId: 11155111n, account: acct.address, expiresAt }, 11155111)));

  test("the listing decodes back to its accounts", () => {
    expect(decodeAccounts(encodeAccounts([acct.address, other.address]))).toEqual([acct.address, other.address]);
    expect(() => decodeAccounts("0x1234")).toThrow();
  });
  test("a proof the account signed for this name, unexpired, holds", async () => {
    expect(await checkConsent({ ...base, proof: await proof() })).toEqual({ account: acct.address, ok: true, expiresAt: 1_900_000_000n });
  });
  test("a missing, expired, foreign or other-name proof fails and says why", async () => {
    expect(await checkConsent({ ...base, proof: undefined })).toMatchObject({ ok: false, reason: "no consent proof" });
    expect(await checkConsent({ ...base, proof: await proof(acct, 1_700_000_000n) })).toMatchObject({ ok: false, reason: "consent expired" });
    expect(await checkConsent({ ...base, proof: await proof(other) })).toMatchObject({ ok: false, reason: "the proof was not signed by the account" });
    expect(await checkConsent({ ...base, proof: await proof(acct, 1_900_000_000n, nodeOf("fedwatch.vouchmarket.eth")) })).toMatchObject({ ok: false });
    expect(await checkConsent({ ...base, proof: "0xdead" })).toMatchObject({ ok: false, reason: "an unreadable consent proof" });
  });
});
