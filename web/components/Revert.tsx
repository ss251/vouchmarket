import { Fragment } from "react";

// A revert string may break after its opening bracket and after each comma, so an address or a figure in it stays whole.
export function Revert({ text }: { text: string }) {
  return <>{text.split(/(?<=\()|(?<=, )/).map((part, i) => <Fragment key={i}>{i ? <wbr /> : null}{part}</Fragment>)}</>;
}
