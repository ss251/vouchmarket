const usdFormatters = new Map<number, Intl.NumberFormat>();

export function fmtUsd(n: number, digits = 2): string {
  let f = usdFormatters.get(digits);
  if (!f) {
    f = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: digits, maximumFractionDigits: digits });
    usdFormatters.set(digits, f);
  }
  return f.format(n);
}

export function fmtSharePrice(n: number): string {
  return fmtUsd(n, n < 10 ? 4 : 2);
}

export function fmtCompactUsd(n: number): string {
  if (Math.abs(n) < 10_000) return fmtUsd(n, 0);
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", notation: "compact", maximumFractionDigits: 1 }).format(n);
}

export function fmtNum(n: number, digits = 0): string {
  return new Intl.NumberFormat("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(n);
}

export function fmtPct(n: number, digits = 2, signed = true): string {
  const s = Math.abs(n).toFixed(digits) + "%";
  if (!signed || n === 0) return (n < 0 ? "-" : "") + s;
  return (n > 0 ? "+" : "\u2212") + s;
}

export function premiumPct(price: number, nav: number): number {
  if (nav <= 0) return 0;
  return (price / nav - 1) * 100;
}

export function fmtCountdown(ms: number): string {
  if (ms <= 0) return "Ended";
  const total = Math.floor(ms / 1000);
  const d = Math.floor(total / 86400);
  const h = Math.floor((total % 86400) / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (x: number) => String(x).padStart(2, "0");
  if (d > 0) return `${d}d ${h}h ${pad(m)}m`;
  if (h > 0) return `${h}h ${pad(m)}m ${pad(s)}s`;
  return `${m}m ${pad(s)}s`;
}

export function shortHex(hex: string, head = 6, tail = 4): string {
  if (hex.length <= head + tail + 1) return hex;
  return `${hex.slice(0, head)}\u2026${hex.slice(-tail)}`;
}

export function timeAgo(iso: string, now: number = Date.now()): string {
  const diff = Math.max(0, now - new Date(iso).getTime());
  const s = Math.floor(diff / 1000);
  if (s < 60) return `${s}s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

export function fmtBps(bps: number): string {
  return `${(bps / 100).toFixed(bps % 100 === 0 ? 0 : 2)}%`;
}

export function fmtDate(iso: string): string {
  return new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "UTC", hour12: false }) + " UTC";
}

// The redesign writes money the way the API's own sentences do: "1,000.00 USDC", never "$1,000.00".
export function fmtUsdc(n: number, digits = 2): string {
  return `${fmtNum(n, digits)} USDC`;
}

// A share price or NAV per share without its unit, four places under 10: "1.3369".
export function fmtPrice(n: number): string {
  return fmtNum(n, n < 10 ? 4 : 2);
}

// A feed row's time as the frames write it: "4 Dec 10:17 UTC".
export function fmtStamp(iso: string): string {
  const d = new Date(iso);
  const day = d.toLocaleString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
  const time = d.toLocaleString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "UTC" });
  return `${day} ${time} UTC`;
}
