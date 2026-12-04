import { describe, expect, test } from "bun:test";
import { lastFullyFilledCheckpoint } from "../src/ipo.ts";

const END = 18446744073709551615n;
/** momentum's auction on Sepolia: the floor checkpoint where bid 2 started, then the final one, which cleared at bid 2's max price. */
const MOMENTUM: Record<string, { clearingPrice: bigint; next: bigint }> = {
  "12270094": { clearingPrice: 79228162514264300n, next: 12270097n },
  "12270097": { clearingPrice: 102996611268543590n, next: END },
  [END.toString()]: { clearingPrice: 0n, next: 0n },
};
const read = (chain: Record<string, { clearingPrice: bigint; next: bigint }>) => async (b: bigint) => chain[b.toString()] ?? { clearingPrice: 0n, next: 0n };

describe("the partial-exit hint", () => {
  test("a bid at exactly the final clearing price exits from the last checkpoint below its price", async () => {
    expect(await lastFullyFilledCheckpoint(read(MOMENTUM), 12270094n, 102996611268543590n)).toBe(12270094n);
  });

  test("the walk follows several checkpoints below the price and stops before the first at it", async () => {
    const chain = {
      "10": { clearingPrice: 100n, next: 12n },
      "12": { clearingPrice: 110n, next: 15n },
      "15": { clearingPrice: 119n, next: 20n },
      "20": { clearingPrice: 120n, next: 20n },
    };
    expect(await lastFullyFilledCheckpoint(read(chain), 10n, 120n)).toBe(15n);
  });

  test("a bid whose start checkpoint already clears at its price has no fully filled checkpoint", async () => {
    expect(await lastFullyFilledCheckpoint(read(MOMENTUM), 12270097n, 102996611268543590n)).toBeNull();
  });
});
