import { describe, expect, test } from "bun:test";
import { isStaleNonce } from "../src/seal.ts";

describe("recognising a stale meta nonce", () => {
  test("matches viem's report of the account's InvalidNonce, decoded or raw", () => {
    expect(isStaleNonce(new Error('The contract function "roleConfigBatchRequestAndApprove" reverted with the following signature:\n0x06427aeb\nVersion: viem@2.58.8 (InvalidNonce: Invalid nonce: 6 (expected: 5))'))).toBe(true);
    expect(isStaleNonce(new Error("reverted with InvalidNonce(6, 5)"))).toBe(true);
  });
  test("does not match other failures", () => {
    expect(isStaleNonce(new Error("seal reverted: 0xabc"))).toBe(false);
    expect(isStaleNonce(new Error("NoPermission(0x1)"))).toBe(false);
    expect(isStaleNonce("InvalidNonce")).toBe(false);
  });
});
