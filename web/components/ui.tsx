import Link from "next/link";
import type { CSSProperties, ReactNode } from "react";
import { agentHue } from "@/lib/agent-hue";
import { IconExt } from "./Icons";

export function Card({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <section className={`vm-panel ${className}`}>{children}</section>;
}

// `literal` keeps an aside in its own letters: a route or a file name is case-sensitive, so it is never set in capitals.
export function SectionTitle({ children, aside, id, literal }: { children: ReactNode; aside?: ReactNode; id?: string; literal?: boolean }) {
  return (
    <div className="vm-section-head">
      <h2 id={id} className="vm-section-title">{children}</h2>
      {aside ? <div className={literal ? "vm-section-meta vm-meta-literal" : "vm-section-meta"}>{aside}</div> : null}
    </div>
  );
}

type Tone = "neutral" | "up" | "down" | "guard" | "held" | "live";

export function Pill({ tone = "neutral", children, className = "" }: { tone?: Tone; children: ReactNode; className?: string }) {
  return <span className={`vm-pill vm-pill-${tone} ${className}`}>{children}</span>;
}

export function Change({ value, className = "", suffix = "%" }: { value: number | null | undefined; className?: string; suffix?: string }) {
  if (value === null || value === undefined || Number.isNaN(value)) return <span className={`text-muted ${className}`}>—</span>;
  const tone = value > 0 ? "text-up" : value < 0 ? "text-down" : "text-muted";
  const sign = value > 0 ? "+" : value < 0 ? "−" : "";
  return <span className={`num ${tone} ${className}`}>{sign}{Math.abs(value).toFixed(2)}{suffix}</span>;
}

export function ExtLink({ href, children, className = "", title }: { href: string; children: ReactNode; className?: string; title?: string }) {
  return (
    <a href={href} title={title} target="_blank" rel="noreferrer" className={`inline-flex items-center gap-1 underline decoration-line underline-offset-4 hover:decoration-ink ${className}`}>
      {children}
      <IconExt className="h-3 w-3 shrink-0" />
    </a>
  );
}

export function Stat({ label, value, sub }: { label: string; value: ReactNode; sub?: ReactNode }) {
  return (
    <div className="min-w-0">
      <div className="vm-stat-label">{label}</div>
      <div className="vm-stat-val truncate">{value}</div>
      {sub ? <div className="vm-stat-sub">{sub}</div> : null}
    </div>
  );
}

// The agent's sphere, in the colour it has in the landing scene.
export function AgentMark({ label, size = 36, delisted = false }: { label: string; size?: number; delisted?: boolean }) {
  return <span aria-hidden className="vm-agent-sphere" style={{ width: size, height: size, "--hue": agentHue(label, delisted) } as CSSProperties} />;
}

export function AgentLink({ name, className = "" }: { name: string; className?: string }) {
  const label = name.replace(/\.vouchmarket\.eth$/, "");
  return <Link href={`/agents/${label}`} className={`font-semibold hover:underline underline-offset-4 ${className}`}>{label}</Link>;
}

export function DemoNote({ source }: { source: "live" | "demo" }) {
  if (source === "live") return null;
  return (
    <div className="mb-5 flex items-start gap-2 border border-dashed border-line px-3 py-2 text-[13px] text-muted">
      <span className="mt-[3px] inline-block h-2 w-2 shrink-0 rounded-full bg-held" />
      <span>Demo data in the shapes of the VouchMarket API. Set VOUCH_API_URL to read Sepolia live.</span>
    </div>
  );
}
