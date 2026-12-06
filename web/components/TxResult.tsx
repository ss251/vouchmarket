import "@/app/vm-rail.css";

export type ActionState = { kind: "idle" } | { kind: "busy"; step: string } | { kind: "error"; message: string } | { kind: "done"; text: string; hashes: string[] };

export function TxResult({ state }: { state: ActionState }) {
  if (state.kind === "error") return <p className="vm-result vm-result-error" role="alert">{state.message}</p>;
  if (state.kind === "done")
    return (
      <div className="vm-result vm-result-done" role="status">
        {state.text}{" "}
        {state.hashes.map((h) => (
          <a key={h} href={`https://sepolia.etherscan.io/tx/${h}`} target="_blank" rel="noreferrer">{h.slice(0, 10)}… </a>
        ))}
      </div>
    );
  return null;
}
