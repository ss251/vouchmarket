import Link from "next/link";
import type { ReactNode } from "react";
import { IconExt } from "./Icons";

export function Card({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <section className={`rounded-2xl border border-line bg-surface ${className}`}>{children}</section>;
}

export function SectionTitle({ children, aside, id }: { children: ReactNode; aside?: ReactNode; id?: string }) {
  return (
    <div className="mb-3 flex items-end justify-between gap-4">
      <h2 id={id} className="text-[17px] font-semibold tracking-tight">{children}</h2>
      {aside ? <div className="text-[13px] text-muted">{aside}</div> : null}
    </div>
  );
}

type Tone = "neutral" | "up" | "down" | "guard" | "held" | "live";
const tones: Record<Tone, string> = {
  neutral: "bg-surface-2 text-muted",
  up: "bg-up-bg text-up",
  down: "bg-down-bg text-down",
  guard: "bg-guard-bg text-guard",
  held: "bg-held-bg text-held",
  live: "bg-up-bg text-up",
};

export function Pill({ tone = "neutral", children, className = "" }: { tone?: Tone; children: ReactNode; className?: string }) {
  return <span className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[12px] font-medium ${tones[tone]} ${className}`}>{children}</span>;
}

export function Change({ value, className = "", suffix = "%" }: { value: number | null | undefined; className?: string; suffix?: string }) {
  if (value === null || value === undefined || Number.isNaN(value)) return <span className={`text-faint ${className}`}>—</span>;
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
      <div className="text-[13px] text-muted">{label}</div>
      <div className="num mt-1 truncate text-[17px] font-semibold tracking-tight">{value}</div>
      {sub ? <div className="mt-0.5 text-[12px] text-muted">{sub}</div> : null}
    </div>
  );
}

export function AgentMark({ label, size = 36 }: { label: string; size?: number }) {
  let h = 0;
  for (const c of label) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  const hue = h % 360;
  const letters = label.replace(/-v\d+$/, "").split("-").map((w) => w[0]).join("").slice(0, 2).toUpperCase();
  return (
    <span
      aria-hidden
      className="inline-flex shrink-0 items-center justify-center rounded-xl font-semibold text-white"
      style={{ width: size, height: size, fontSize: size * 0.36, background: `linear-gradient(135deg, hsl(${hue} 62% 46%), hsl(${(hue + 40) % 360} 58% 34%))` }}
    >
      {letters}
    </span>
  );
}

export function AgentLink({ name, className = "" }: { name: string; className?: string }) {
  const label = name.replace(/\.vouchmarket\.eth$/, "");
  return <Link href={`/agents/${label}`} className={`font-semibold hover:underline underline-offset-4 ${className}`}>{label}</Link>;
}

export function DemoNote({ source }: { source: "live" | "demo" }) {
  if (source === "live") return null;
  return (
    <div className="mb-5 flex items-start gap-2 rounded-xl border border-dashed border-line px-3 py-2 text-[13px] text-muted">
      <span className="mt-[3px] inline-block h-2 w-2 shrink-0 rounded-full bg-held" />
      <span>Demo data in the shapes of the VouchMarket API. Set VOUCH_API_URL to read Sepolia live.</span>
    </div>
  );
}
