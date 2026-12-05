import type { Hex } from "viem";

/** Attempts at replaying a reverted treasury call, the API indexer's own count. */
export const REPLAY_ATTEMPTS = 3;

/**
 * Replays a call as of the block before `blockNumber` and returns the revert data, or null when it does
 * not revert: the API's viemChain.replay, run through the indexer's cached client.
 */
export async function replayRevert(client: { call(args: { account: Hex; to: Hex; data: Hex; blockNumber: bigint }): Promise<unknown> }, call: { from: Hex; to: Hex; data: Hex; blockNumber: bigint }): Promise<Hex | null> {
  try {
    await client.call({ account: call.from, to: call.to, data: call.data, blockNumber: call.blockNumber - 1n });
    return null;
  } catch (e) {
    const hit = (e as { walk?: (fn: (x: unknown) => boolean) => unknown }).walk?.((x) => typeof (x as { data?: unknown }).data === "string");
    const raw = (hit as { data?: Hex } | undefined)?.data;
    return raw ?? "0x";
  }
}
