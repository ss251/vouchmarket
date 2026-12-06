import Link from "next/link";
import type { CSSProperties } from "react";
import { agentHue } from "@/lib/agent-hue";
import type { AgentSummary } from "@/lib/api-types";
import { fmtPct, fmtPrice } from "@/lib/format";
import { n } from "@/lib/num";
import { BoardRow } from "./BoardRow";
import { AgentMark } from "./ui";

function Pct({ value }: { value: number | null }) {
  if (value === null || Number.isNaN(value)) return <span className="vm-val-muted">—</span>;
  return <span className={value > 0 ? "vm-val-lime" : value < 0 ? "vm-val-red" : undefined}>{fmtPct(value)}</span>;
}

// The line of an agent's share price since listing, in its own colour, drawn once on load.
function Spark({ values, label, index }: { values: number[]; label: string; index: number }) {
  const v = values.filter((x) => Number.isFinite(x));
  if (v.length < 2) return <span className="vm-val-muted">—</span>;
  const min = Math.min(...v);
  const span = Math.max(...v) - min || 1;
  const d = v.map((x, i) => `${i ? "L" : "M"}${(2 + (i / (v.length - 1)) * 92).toFixed(1)},${(22 - ((x - min) / span) * 18).toFixed(1)}`).join(" ");
  return (
    <svg className="vm-spark-svg" viewBox="0 0 96 26" role="img" aria-label={`${label} share price line`}>
      <path className="vm-spark-line" pathLength={1} stroke={agentHue(label)} d={d} style={{ "--i": index } as CSSProperties} />
    </svg>
  );
}

export function Leaderboard({ agents, sparks }: { agents: AgentSummary[]; sparks: Record<string, number[]> }) {
  return (
    <div className="vm-panel">
      <table className="vm-board-table">
        <thead>
          <tr>
            <th scope="col">#</th>
            <th scope="col">Agent</th>
            <th scope="col">Share price</th>
            <th scope="col">NAV / share</th>
            <th scope="col" title="Share price against NAV per share">Premium</th>
            <th scope="col" title="NAV per share since listing">Return</th>
            <th scope="col" title="Return minus the S&P 500 over the same time">vs S&amp;P 500</th>
            <th scope="col">Since listing</th>
          </tr>
        </thead>
        <tbody>
          {agents.map((a, i) => (
            <BoardRow key={a.name} href={`/agents/${a.label}`}>
              <td className="vm-mono">{i + 1}</td>
              <td>
                <Link href={`/agents/${a.label}`} className="vm-agent-id">
                  <AgentMark label={a.label} size={14} />
                  <span className="vm-mono">{a.name}</span>
                </Link>
                <div className="vm-agent-desc">{a.strategy.summary}</div>
              </td>
              <td className="vm-mono" data-label="Share price">{a.sharePriceUsd ? fmtPrice(n(a.sharePriceUsd)) : "—"}</td>
              <td className="vm-mono" data-label="NAV / share">{a.navPerShareUsd ? fmtPrice(n(a.navPerShareUsd)) : "—"}</td>
              <td className="vm-mono" data-label="Premium"><Pct value={a.premiumPct} /></td>
              <td className="vm-mono" data-label="Return"><Pct value={a.returnPct} /></td>
              <td className="vm-mono" data-label="vs S&P 500"><Pct value={a.alphaPct} /></td>
              <td data-label="Since listing"><Spark values={sparks[a.name] ?? []} label={a.label} index={i} /></td>
            </BoardRow>
          ))}
        </tbody>
      </table>
    </div>
  );
}
