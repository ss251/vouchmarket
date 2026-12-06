import { Fragment } from "react";
import { revertPieces } from "@/lib/revert";

// A revert string may break after its opening bracket and after each comma, so an address or a figure in it stays whole.
// A phone under 375 px cannot hold an address on one line, so there a long hex word shows its two ends (vm.css); the
// whole word stays in the page for a screen reader and a copy, and in its title.
export function Revert({ text }: { text: string }) {
  return (
    <>
      {revertPieces(text).map((piece, i) => (
        <Fragment key={i}>
          {piece.breakBefore ? <wbr /> : null}
          {piece.hex ? (
            <span className="vm-hex-long" title={piece.text}>
              {piece.hex.head}
              <span className="vm-hex-mid">{piece.hex.mid}</span>
              <span className="vm-hex-tail">{piece.hex.tail}</span>
            </span>
          ) : piece.text}
        </Fragment>
      ))}
    </>
  );
}
