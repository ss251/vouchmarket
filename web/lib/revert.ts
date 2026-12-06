// The pieces of a revert string as a row draws it. A line may break before a piece marked breakBefore, which is after
// the opening bracket and after each comma, so an address or a figure stays whole. A long hex word (an address, a hash)
// comes with its two ends apart from its middle, so a screen too narrow for the word can show the ends alone.
export type RevertPiece = { text: string; breakBefore: boolean; hex?: { head: string; mid: string; tail: string } };

const LONG_HEX = /(0x[0-9a-fA-F]{40,})/;
// The same ends as shortHex(value, 8, 6), which For agents shows.
const HEAD = 8;
const TAIL = 6;

export function revertPieces(text: string): RevertPiece[] {
  const out: RevertPiece[] = [];
  text.split(/(?<=\()|(?<=, )/).forEach((segment, s) => {
    let first = true;
    segment.split(LONG_HEX).forEach((word, i) => {
      if (!word) return;
      const hex = i % 2 ? { head: word.slice(0, HEAD), mid: word.slice(HEAD, -TAIL), tail: word.slice(-TAIL) } : undefined;
      out.push({ text: word, breakBefore: s > 0 && first, ...(hex ? { hex } : {}) });
      first = false;
    });
  });
  return out;
}
