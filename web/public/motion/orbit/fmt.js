// Formatting for API values. Every string here is derived from a value the API returned.

const MINUS = "\u2212";
const TZ = "Asia/Kolkata";

export const num = (v) => (v === null || v === undefined || v === "" ? null : Number(v));

const group = (n, dp) =>
  new Intl.NumberFormat("en-US", { minimumFractionDigits: dp, maximumFractionDigits: dp }).format(n);

export function signed(n, dp = 2) {
  if (n === null || Number.isNaN(n)) return "\u2013";
  const r = Number(Math.abs(n).toFixed(dp));
  const s = group(r, dp);
  if (r === 0) return s;
  return (n < 0 ? MINUS : "+") + s;
}

export const pct = (n, dp = 2) => (n === null || n === undefined ? "\u2013" : signed(Number(n), dp) + "%");

export function plain(n, dp = 2) {
  if (n === null || n === undefined || Number.isNaN(Number(n))) return "\u2013";
  const v = Number(n);
  const s = group(Math.abs(v), dp);
  return v < 0 ? MINUS + s : s;
}

export const usd = (n, dp = 2) => plain(n, dp);
export const px4 = (n) => plain(n, 4);

// "1,000" for a whole amount, "998.16" otherwise, as Juice writes notionals.
export function notional(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return "\u2013";
  return Math.abs(v - Math.round(v)) < 0.005 ? group(Math.round(v), 0) : group(v, 2);
}

export const qty = (n) => plain(n, 4);

export const tone = (n) => (n === null || n === undefined || Number(n) <= 0 || Number(Number(n).toFixed(2)) === 0 ? "" : "val-lime");

const dateFmt = new Intl.DateTimeFormat("en-GB", { timeZone: TZ, day: "numeric", month: "short", year: "numeric" });
const timeFmt = new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hour12: false });

export const istDate = (iso) => dateFmt.format(new Date(iso)).toUpperCase();
export const istDateTitle = (iso) => dateFmt.format(new Date(iso));
export const istTime = (iso) => timeFmt.format(new Date(iso)) + " IST";
const clockFmt = new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
export const istClock = (iso) => clockFmt.format(new Date(iso)) + " IST";

// USDC carries 6 decimals; a revert's raw amounts read as whole USDC.
const usdcRaw = (raw) => {
  const s = String(raw).trim();
  if (!/^\d+$/.test(s)) return s;
  const whole = s.length > 6 ? s.slice(0, -6) : "0";
  const frac = s.padStart(7, "0").slice(-6).replace(/0+$/, "");
  return (Number(whole) || 0).toLocaleString("en-US") + (frac ? "." + frac : "");
};

// "OverTradeLimit(1500000000, 1000000000)" -> "OverTradeLimit(1500, 1000)", "AssetNotInCharter(0x..)" -> "AssetNotInCharter".
// A revert whose arguments are base units is said in words, never as a rescaled copy dressed as code:
// OverTradeLimit(1500000000, 1000000000) is the trade's notional against the charter's limit, so
// "OverTradeLimit · 1,500 > 1,000 USDC". The raw string stays in the title attribute.
export function revertShort(revert) {
  if (!revert) return "";
  const m = /^(\w+)\((.*)\)$/.exec(revert.trim());
  if (!m) return revert;
  const [, name, body] = m;
  const args = body ? body.split(",").map((a) => a.trim()) : [];
  if (/Limit$/.test(name) && args.length === 2 && args.every((a) => /^\d+$/.test(a))) {
    return name + " \u00b7 " + usdcRaw(args[0]) + " > " + usdcRaw(args[1]) + " USDC";
  }
  return name;
}

export const revertName = (revert) => (revert ? (/^(\w+)/.exec(revert) || [revert])[0] : "");

export const shortAddr = (a) => (a && a.length > 12 ? a.slice(0, 6) + "\u2026" + a.slice(-4) : a || "");

const words = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
export const countWord = (n) => words[n] ?? String(n);

export const labelOf = (name) => String(name || "").replace(/\.vouchmarket\.eth$/, "");

export const stripPeriod = (s) => String(s || "").replace(/\.\s*$/, "");
