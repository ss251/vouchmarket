import { describe, expect, it } from "vitest";
import { shortHex } from "./format";
import { revertPieces } from "./revert";

const TREASURY = "0xc274966E02f3faD328f6c3Dfa5559c9adEd18010";
const ASSET = "0x37E0C08A771e86c31185b327bc56AC1293F079ab";
const HASH = `0x${"9f".repeat(32)}`;

describe("the pieces of a revert string", () => {
  it("add up to the string, whatever it holds", () => {
    for (const text of [`TreasuryHalted(${TREASURY})`, "OverTradeLimit(1001000000, 1000000000)", `AssetNotInCharter(${ASSET})`, "execution reverted", `Mismatch(${HASH}, 0x1234)`, `${TREASURY}`, ""]) {
      expect(revertPieces(text).map((p) => p.text).join("")).toBe(text);
    }
  });

  it("let a line break after the opening bracket and after each comma, and nowhere else", () => {
    expect(revertPieces("OverTradeLimit(1001000000, 1000000000)").map((p) => [p.text, p.breakBefore])).toEqual([
      ["OverTradeLimit(", false],
      ["1001000000, ", true],
      ["1000000000)", true],
    ]);
    expect(revertPieces("execution reverted").map((p) => p.breakBefore)).toEqual([false]);
  });

  it("give an address with its two ends apart from its middle, the ends For agents shows", () => {
    const pieces = revertPieces(`TreasuryHalted(${TREASURY})`);
    expect(pieces.map((p) => [p.text, p.breakBefore, Boolean(p.hex)])).toEqual([
      ["TreasuryHalted(", false, false],
      [TREASURY, true, true],
      [")", false, false],
    ]);
    const { head, mid, tail } = pieces[1].hex!;
    expect(head + mid + tail).toBe(TREASURY);
    expect(`${head}\u2026${tail}`).toBe(shortHex(TREASURY, 8, 6));
  });

  it("treat a hash as a long word too, and leave a short hex and a figure alone", () => {
    const pieces = revertPieces(`Mismatch(${HASH}, 0x1234, ${ASSET})`);
    expect(pieces.filter((p) => p.hex).map((p) => p.text)).toEqual([HASH, ASSET]);
    expect(pieces.find((p) => p.text.startsWith("0x1234"))?.hex).toBeUndefined();
    expect(revertPieces(`Short(0x${"a".repeat(39)})`).some((p) => p.hex)).toBe(false);
    expect(revertPieces("OverTradeLimit(1001000000, 1000000000)").some((p) => p.hex)).toBe(false);
  });
});
