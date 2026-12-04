import { describe, expect, test } from "bun:test";
import { getAddress, isAddress } from "viem";
import * as abi from "../src/abi.ts";
import { spotPrice } from "../src/indexer.ts";

describe("the share pool's price", () => {
  test("every address the API reads passes viem's checksum check, so no read is refused before it is sent", () => {
    for (const [name, value] of Object.entries(abi)) {
      if (typeof value !== "string" || !value.startsWith("0x") || value.length !== 42) continue;
      expect({ name, ok: isAddress(value, { strict: true }) }).toEqual({ name, ok: true });
      expect(value as string).toBe(getAddress(value));
    }
  });
  test("a listed agent's pool slot gives its share price in quote units, share as token0", () => {
    // fedwatch's pool on Sepolia (0xc803597e…), read through StateView.getSlot0 on 4 Dec 2026.
    const price = spotPrice(84829371690866948785657n, true);
    expect(Number(price) / 1e6).toBeCloseTo(1.1463, 3);
  });
});
