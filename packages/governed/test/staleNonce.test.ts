import { describe, expect, test } from "bun:test";
import type { TransactionReceipt } from "viem";
import { retryOnStaleNonce, type CallOutcome } from "../src/treasury.ts";

const outcome = (n: number, ok: boolean, refusal?: string): CallOutcome => ({
  hash: `0x${n.toString(16).padStart(64, "0")}`,
  receipt: {} as TransactionReceipt,
  inner: [],
  ok,
  ...(refusal ? { refusal } : {}),
});
const run = (outcomes: CallOutcome[]) => {
  const queue = [...outcomes];
  let sends = 0;
  let waits = 0;
  const result = retryOnStaleNonce(
    async () => (sends++, queue.shift()!),
    async () => void waits++,
  );
  return { result, counts: () => ({ sends, waits }) };
};

describe("a meta request signed on a lagging RPC node", () => {
  test("is signed and sent again after InvalidNonce, and the good send is returned", async () => {
    const r = run([outcome(1, false, "InvalidNonce(4, 5)"), outcome(2, true)]);
    expect((await r.result).hash).toBe(outcome(2, true).hash);
    expect(r.counts()).toEqual({ sends: 2, waits: 1 });
  });
  test("stops after three sends and returns the last refusal", async () => {
    const r = run([1, 2, 3, 4].map((n) => outcome(n, false, "InvalidNonce(4, 5)")));
    expect((await r.result).hash).toBe(outcome(3, false).hash);
    expect(r.counts()).toEqual({ sends: 3, waits: 2 });
  });
  test("a charter refusal or any other failure is never resent", async () => {
    for (const refusal of ["SignerNotAuthorized(0x1)", "AssetNotInCharter", "reverted"]) {
      const r = run([outcome(1, false, refusal), outcome(2, true)]);
      expect((await r.result).refusal).toBe(refusal);
      expect(r.counts()).toEqual({ sends: 1, waits: 0 });
    }
  });
  test("a send that succeeds first time is not repeated", async () => {
    const r = run([outcome(1, true)]);
    expect((await r.result).ok).toBe(true);
    expect(r.counts()).toEqual({ sends: 1, waits: 0 });
  });
});
