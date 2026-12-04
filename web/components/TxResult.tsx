export type ActionState = { kind: "idle" } | { kind: "busy"; step: string } | { kind: "error"; message: string } | { kind: "done"; text: string; hashes: string[] };

export function TxResult({ state }: { state: ActionState }) {
  if (state.kind === "error") return <p className="mt-3 rounded-xl bg-guard-bg px-3 py-2 text-[13px] text-guard" role="alert">{state.message}</p>;
  if (state.kind === "done")
    return (
      <div className="mt-3 rounded-xl bg-up-bg px-3 py-2 text-[13px] text-up" role="status">
        {state.text}{" "}
        {state.hashes.map((h) => (
          <a key={h} className="num underline" href={`https://sepolia.etherscan.io/tx/${h}`} target="_blank" rel="noreferrer">{h.slice(0, 10)}… </a>
        ))}
      </div>
    );
  return null;
}
