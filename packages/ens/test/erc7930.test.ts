import { describe, expect, test } from "bun:test";
import {
  decodePaymentPreference,
  encodeEntry,
  encodePaymentPreference,
  MalformedPaymentPreference,
  preferredAssetOn,
} from "../src/erc7930.ts";

// Vectors from the ENSIP-31 text (ensdomains/ensips, ensips/31.md, "Example").
const USDC_MAINNET = "0x00010000010114a0b86991c6218b36c1d19d4a2e9eb0ce3606eb48";
const USDC_BASE = "0x0001000002210514833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const ETH_MAINNET = "0x00010000010100";
const SPEC_RECORD =
  "0x00010000010114a0b86991c6218b36c1d19d4a2e9eb0ce3606eb480001000002210514833589fcd6edb6e08f4c7c32d4f71b54bda0291300010000010100";

describe("ERC-7930 entries", () => {
  test("match the ENSIP-31 spec vectors", () => {
    expect(encodeEntry({ chainId: 1n, token: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48" })).toBe(USDC_MAINNET);
    expect(encodeEntry({ chainId: 8453n, token: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" })).toBe(USDC_BASE);
    expect(encodeEntry({ chainId: 1n, token: null })).toBe(ETH_MAINNET);
  });

  test("encode Sepolia (3-byte chain reference)", () => {
    expect(encodeEntry({ chainId: 11155111n, token: "0x240b0316df57887dbbe58b586508b19e633a14aa" })).toBe(
      "0x0001000003aa36a714240b0316df57887dbbe58b586508b19e633a14aa",
    );
    expect(encodeEntry({ chainId: 11155111n, token: null })).toBe("0x0001000003aa36a700");
  });
});

describe("payment-preference record", () => {
  test("concatenates the spec example to 62 bytes", () => {
    const rec = encodePaymentPreference([
      { chainId: 1n, token: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48" },
      { chainId: 8453n, token: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" },
      { chainId: 1n, token: null },
    ]);
    expect(rec).toBe(SPEC_RECORD);
    expect((rec.length - 2) / 2).toBe(62);
  });

  test("round-trips through the decoder", () => {
    const assets = decodePaymentPreference(SPEC_RECORD);
    expect(assets.map((a) => a.chainId)).toEqual([1n, 8453n, 1n]);
    expect(assets[2]!.token).toBeNull();
    expect(encodePaymentPreference(assets)).toBe(SPEC_RECORD);
  });

  test("empty record means no preference", () => {
    expect(decodePaymentPreference("0x")).toEqual([]);
  });

  test("earliest entry on a chain wins", () => {
    const assets = decodePaymentPreference(SPEC_RECORD);
    expect(preferredAssetOn(assets, 1n)!.token).toBe("0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48");
    expect(preferredAssetOn(assets, 11155111n)).toBeUndefined();
  });

  test.each([
    ["truncated address", USDC_MAINNET.slice(0, -2)],
    ["bad version", "0x00020000010100"],
    ["non-EVM chain type", "0x00010002010100"],
    ["missing chain reference", "0x000100000000"],
    ["odd address length", "0x0001000001010211aa"],
    ["valid entry then garbage", `${ETH_MAINNET}00`],
  ])("rejects the whole record on %s", (_why, rec) => {
    expect(() => decodePaymentPreference(rec as `0x${string}`)).toThrow(MalformedPaymentPreference);
  });
});
