// Live data and motion helpers for the ledger page. Plain ES module, no build step.
import { dedupeFills } from "../lib/records.js";

export const API =
  document.querySelector('meta[name="vouch-api"]')?.content?.replace(/\/$/, "") ||
  "https://vouch-api-production-3bd738b5.up.railway.app/v1";
export const SITE = "https://vouchmarket.vercel.app";
export const STREAM_TYPES = ["nav", "trade", "treasury_refused", "delisting", "agent", "price", "ipo"];

export const motionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
export const reduced = () => motionQuery.matches;

/* ── API ─────────────────────────────────────────────────────────── */

export async function get(path, { signal } = {}) {
  const res = await fetch(API + path, { headers: { Accept: "application/json" }, signal });
  let body = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  if (!res.ok || !body || body.error) {
    const msg = body?.error?.message || res.status + " " + res.statusText;
    const err = new Error(msg);
    err.status = res.status;
    err.code = body?.error?.code;
    throw err;
  }
  return body;
}

// This tab's last load, kept 10 minutes, so a reload paints real values in its first frame.
// Values stay the API's own and the page shows their asOf time until the fresh read replaces them.
const SNAPSHOT_MS = 10 * 60 * 1000;
export const snapshot = {
  read(key) {
    try {
      const s = JSON.parse(sessionStorage.getItem("vm:" + key) ?? "null");
      return s && s.api === API && Date.now() - s.at < SNAPSHOT_MS ? s.value : null;
    } catch {
      return null;
    }
  },
  write(key, value) {
    try {
      sessionStorage.setItem("vm:" + key, JSON.stringify({ at: Date.now(), api: API, value }));
    } catch {
      /* storage blocked or full */
    }
  },
};

const DELISTED = "delisting,redeemable,closed";

// The market state the page renders, fetched in parallel.
export async function load() {
  const [listed, delisted, market, ipos, head, prices] = await Promise.all([
    get("/agents?status=listed&limit=100"),
    get("/agents?status=" + DELISTED + "&limit=100"),
    get("/market"),
    get("/ipos"),
    get("/events?after=0&limit=1"),
    get("/prices").catch(() => null),
  ]);
  const everyone = [...listed.data, ...delisted.data];
  const lead = listed.data[0] || null;
  const latestDelisted =
    [...delisted.data]
      .filter((a) => a.delisting)
      .sort((a, b) => Date.parse(b.delisting.triggeredAt) - Date.parse(a.delisting.triggeredAt))[0] || null;
  const last = head.data.last ?? 0;
  const [tradeLists, charter, delistedCharter, recent, delistingEvents] = await Promise.all([
    Promise.all(everyone.map((a) => get("/agents/" + a.label + "/trades?limit=50").then((r) => [a.name, dedupeFills(r.data)]))),
    lead ? get("/agents/" + lead.label + "/charter") : null,
    latestDelisted ? get("/agents/" + latestDelisted.label + "/charter") : null,
    last > 0 ? get("/events?after=" + Math.max(0, last - 160) + "&limit=200") : null,
    // Every delisting event of that agent, oldest first: when it was sold, each holder's redemption, the name's removal.
    latestDelisted
      ? get("/events?after=0&types=delisting&agent=" + encodeURIComponent(latestDelisted.name) + "&limit=200").catch(() => null)
      : null,
  ]);
  return {
    listed: listed.data,
    delisted: delisted.data,
    latestDelisted,
    lead,
    market: market.data,
    ipos: ipos.data,
    stocks: prices ? prices.data.map((p) => p.symbol) : null,
    trades: new Map(tradeLists),
    charter: charter?.data || null,
    delistedCharter: delistedCharter?.data || null,
    recentEvents: recent?.data?.events || [],
    delistingEvents: delistingEvents?.data?.events || [],
    last,
    asOf: listed.asOf,
  };
}

const detailCache = new Map();
// Everything the agent drawer shows, cached per agent.
export function loadAgent(label) {
  if (!detailCache.has(label)) {
    const p = Promise.all([get("/agents/" + label), get("/agents/" + label + "/history?range=1d")])
      .then(([agent, history]) => ({ agent: agent.data, history: history.data, asOf: agent.asOf }))
      .catch((err) => {
        detailCache.delete(label);
        throw err;
      });
    detailCache.set(label, p);
  }
  return detailCache.get(label);
}
export function forgetAgent(label) {
  detailCache.delete(label);
}

/* ── Live stream with polling fallback ───────────────────────────── */

export function connect({ after = 0, types = STREAM_TYPES, onEvent, onStatus = () => {} }) {
  let last = after;
  let es = null;
  let pollTimer = 0;
  let retryTimer = 0;
  let errors = 0;
  let stopped = false;
  const query = types.join(",");

  const deliver = (msg) => {
    if (!msg || typeof msg.seq !== "number") return;
    if (msg.type === "reset") {
      last = msg.seq;
      onEvent(msg);
      return;
    }
    if (msg.seq <= last) return;
    last = msg.seq;
    onEvent(msg);
  };

  const catchUp = async () => {
    try {
      let more = true;
      while (more && !stopped) {
        const r = await get("/events?after=" + last + "&types=" + query + "&limit=200");
        const events = r.data.events || [];
        events.forEach(deliver);
        more = events.length === 200;
        if (!events.length && typeof r.data.last === "number" && r.data.last < last) {
          deliver({ seq: r.data.last, type: "reset", time: new Date().toISOString(), agent: null, data: {} });
        }
      }
      return true;
    } catch {
      return false;
    }
  };

  const startPolling = () => {
    if (pollTimer || stopped) return;
    onStatus("polling");
    const tick = async () => {
      const ok = await catchUp();
      if (stopped) return;
      onStatus(ok ? "polling" : "offline");
      pollTimer = window.setTimeout(tick, 5000);
    };
    tick();
    retryTimer = window.setTimeout(() => {
      window.clearTimeout(pollTimer);
      pollTimer = 0;
      openStream();
    }, 60000);
  };

  const openStream = () => {
    if (stopped) return;
    if (!("EventSource" in window)) {
      startPolling();
      return;
    }
    errors = 0;
    es = new EventSource(API + "/stream?types=" + query);
    const handler = (e) => {
      try {
        deliver(JSON.parse(e.data));
      } catch {
        /* a malformed frame is skipped */
      }
    };
    [...types, "reset"].forEach((t) => es.addEventListener(t, handler));
    es.onopen = () => {
      errors = 0;
      onStatus("live");
      catchUp();
    };
    es.onerror = () => {
      errors += 1;
      if (es.readyState === EventSource.CLOSED || errors >= 3) {
        es.close();
        es = null;
        startPolling();
      } else {
        onStatus("reconnecting");
      }
    };
  };

  openStream();
  return {
    stop() {
      stopped = true;
      es?.close();
      window.clearTimeout(pollTimer);
      window.clearTimeout(retryTimer);
    },
    get last() {
      return last;
    },
  };
}

/* ── Formatting ──────────────────────────────────────────────────── */

const nf = new Map();
function numberFormat(min, max) {
  const key = min + ":" + max;
  if (!nf.has(key)) nf.set(key, new Intl.NumberFormat("en-US", { minimumFractionDigits: min, maximumFractionDigits: max }));
  return nf.get(key);
}
export const num = (v) => (v === null || v === undefined || v === "" ? NaN : Number(v));
export function fixed(v, dp) {
  const n = num(v);
  return Number.isFinite(n) ? numberFormat(dp, dp).format(n) : "—";
}
export const usdc = (v, dp = 2) => (Number.isFinite(num(v)) ? fixed(v, dp) + " USDC" : "—");
// Whole amounts drop their cents, as the design writes "1,000 USDC".
export function amount(v) {
  const n = num(v);
  if (!Number.isFinite(n)) return "—";
  const cents = Math.round(n * 100);
  return cents % 100 === 0 ? numberFormat(0, 0).format(cents / 100) + " USDC" : fixed(n, 2) + " USDC";
}
export function pct(v, dp = 2) {
  const n = num(v);
  if (!Number.isFinite(n)) return "—";
  const s = Math.abs(n).toFixed(dp);
  if (Number(s) === 0) return (0).toFixed(dp) + "%";
  return (n > 0 ? "+" : "-") + s + "%";
}

const IST = "Asia/Kolkata";
const timeFmt = new Intl.DateTimeFormat("en-GB", { timeZone: IST, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const dateFmt = new Intl.DateTimeFormat("en-GB", { timeZone: IST, day: "numeric", month: "short", year: "numeric" });
const shortDateFmt = new Intl.DateTimeFormat("en-GB", { timeZone: IST, day: "numeric", month: "short" });
export const istTime = (iso) => timeFmt.format(new Date(iso)) + " IST";
export const istClock = (iso) => timeFmt.format(new Date(iso));
export const istDate = (iso) => dateFmt.format(new Date(iso)).replace(/,/g, "");
export const istShortDate = (iso) => shortDateFmt.format(new Date(iso));
export const istStamp = (iso) => istShortDate(iso) + ", " + istTime(iso);

// The guardian's revert as the treasury raised it, with USDC arguments in whole units (6 decimals)
// and addresses shortened, as the design writes "OverTradeLimit(1500, 1000)".
const USDC_ARGS = new Set(["over_limit", "daily_limit"]);
function usdcUnits(s) {
  const n = BigInt(s);
  const frac = (n % 1000000n).toString().padStart(6, "0").replace(/0+$/, "");
  return (n / 1000000n).toString() + (frac ? "." + frac : "");
}
export function revertCode(refusal) {
  const raw = refusal?.revert?.trim();
  if (!raw) return refusal?.code ?? "";
  const m = /^([A-Za-z_]\w*)\((.*)\)$/.exec(raw);
  if (!m) return raw.length > 48 ? raw.slice(0, 22) + "…" + raw.slice(-8) : raw;
  const args = m[2] ? m[2].split(",").map((a) => a.trim()) : [];
  const out = args.map((a) => {
    if (/^0x[0-9a-fA-F]{40}$/.test(a)) return a.slice(0, 6) + "…" + a.slice(-4);
    if (USDC_ARGS.has(refusal.code) && /^\d+$/.test(a)) return usdcUnits(a);
    return a;
  });
  return m[1] + "(" + out.join(", ") + ")";
}

export const NETWORKS = { 11155111: "Sepolia Testnet", 1: "Ethereum Mainnet" };

const AGENT_COLORS = { "ai-bull": "--dot-aibull", momentum: "--dot-momentum", fedwatch: "--dot-fedwatch" };
const SPARE_COLORS = ["--chart-nav", "--chart-price", "--bg-lime", "--dot-red"];
export function agentColorVar(agent) {
  const id = agent?.strategy?.id || (agent?.label || "").replace(/-v\d+$/, "");
  if (AGENT_COLORS[id]) return AGENT_COLORS[id];
  let hash = 0;
  for (const ch of id) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return SPARE_COLORS[hash % SPARE_COLORS.length];
}
export const agentColor = (agent) => "var(" + agentColorVar(agent) + ")";
export function resolveColor(agent) {
  return getComputedStyle(document.documentElement).getPropertyValue(agentColorVar(agent)).trim() || "#a58bfc";
}

/* ── Springs ─────────────────────────────────────────────────────── */

// motion.dev's visualDuration + bounce spring, sampled into a CSS linear() easing.
const springCache = new Map();
export function spring({ visualDuration = 0.5, bounce = 0 } = {}) {
  const key = visualDuration + ":" + bounce;
  if (springCache.has(key)) return springCache.get(key);
  const root = (2 * Math.PI) / (visualDuration * 1.2);
  const stiffness = root * root;
  const damping = 2 * Math.min(1, Math.max(0.05, 1 - bounce)) * Math.sqrt(stiffness);
  const dt = 1 / 600;
  const samples = [0];
  let x = 0;
  let v = 0;
  let t = 0;
  let nextSample = 1 / 60;
  for (;;) {
    const a = -stiffness * (x - 1) - damping * v;
    v += a * dt;
    x += v * dt;
    t += dt;
    if (t >= nextSample) {
      samples.push(x);
      nextSample += 1 / 60;
      if (t > visualDuration && Math.abs(1 - x) < 0.0008 && Math.abs(v) < 0.02) break;
      if (t > 4) break;
    }
  }
  samples[samples.length - 1] = 1;
  const out = { easing: "linear(" + samples.map((s) => +s.toFixed(4)).join(", ") + ")", duration: Math.round(t * 1000) };
  springCache.set(key, out);
  return out;
}

export const EASE_OUT = "cubic-bezier(0.23, 1, 0.32, 1)";
export const EASE_IN_OUT = "cubic-bezier(0.645, 0.045, 0.355, 1)";
export const EASE_DRAWER = "cubic-bezier(0.32, 0.72, 0, 1)";

/* ── Numbers: digit roll between two real values ─────────────────── */

const DIGITS = "0123456789";
const shapeOf = (s) => s.replace(/\d/g, "0");

// Rolls each changed digit to its new value, upward when the value rose and downward
// when it fell, then collapses back to plain text. Reduced motion crossfades instead.
export function morphText(el, next, { direction = 0, flash = true } = {}) {
  if (!el) return;
  const prev = el.dataset.text ?? el.textContent;
  el.dataset.text = next;
  if (prev === next) {
    if (!el.querySelector(".roll") && el.textContent !== next) el.textContent = next;
    return;
  }
  el.querySelectorAll(".rd-col").forEach((c) => c.getAnimations().forEach((a) => a.cancel()));
  if (!prev || prev === "—" || !el.isConnected) {
    el.textContent = next;
    return;
  }
  const visible = el.getClientRects().length > 0;
  if (reduced() || shapeOf(prev) !== shapeOf(next) || !visible) {
    el.textContent = next;
    if (visible) el.animate([{ opacity: 0.25 }, { opacity: 1 }], { duration: 180, easing: "ease-out" });
    if (flash && direction && visible) flashColor(el, direction);
    return;
  }
  const lh = parseFloat(getComputedStyle(el).lineHeight) || el.getBoundingClientRect().height || 20;
  const { easing, duration } = spring({ visualDuration: 0.55, bounce: 0.12 });
  el.textContent = "";
  const sr = document.createElement("span");
  sr.className = "sr-only";
  sr.textContent = next;
  const vis = document.createElement("span");
  vis.className = "roll";
  vis.setAttribute("aria-hidden", "true");
  const runs = [];
  for (let i = 0; i < next.length; i += 1) {
    const a = prev[i];
    const b = next[i];
    const cell = document.createElement("span");
    cell.style.height = lh + "px";
    if (DIGITS.includes(b) && a !== b) {
      cell.className = "rd";
      const col = document.createElement("span");
      col.className = "rd-col";
      col.textContent = DIGITS + DIGITS + DIGITS;
      col.style.lineHeight = lh + "px";
      cell.appendChild(col);
      const from = +a + 10;
      let to = +b + 10;
      if (direction > 0 && +b < +a) to += 10;
      if (direction < 0 && +b > +a) to -= 10;
      runs.push({ col, from, to });
    } else {
      cell.className = "rc";
      cell.style.lineHeight = lh + "px";
      cell.textContent = b;
    }
    vis.appendChild(cell);
  }
  el.append(sr, vis);
  let pending = runs.length;
  const done = () => {
    pending -= 1;
    if (pending <= 0 && el.dataset.text === next && el.querySelector(".roll") === vis) el.textContent = next;
  };
  runs.forEach(({ col, from, to }, idx) => {
    const anim = col.animate(
      [{ transform: "translateY(" + -from * lh + "px)" }, { transform: "translateY(" + -to * lh + "px)" }],
      { duration, delay: (runs.length - 1 - idx) * 28, easing, fill: "both" },
    );
    anim.onfinish = done;
    anim.oncancel = done;
  });
  if (!runs.length) el.textContent = next;
  if (flash && direction) flashColor(el, direction);
}

export function flashColor(el, direction) {
  const base = getComputedStyle(el).color;
  if (base.replace(/\s/g, "") === "rgb(170,255,0)") return;
  const tint = direction > 0 ? "#aaff00" : "#ff5c5c";
  el.animate([{ color: tint }, { color: base }], { duration: reduced() ? 200 : 900, easing: "ease-out" });
}

// A first real value, or a value whose shape changed: a short crossfade.
export function setText(el, next) {
  if (!el) return;
  const prev = el.dataset.text ?? el.textContent;
  el.dataset.text = next;
  if (prev === next && el.textContent === next) return;
  el.textContent = next;
  if (prev && prev !== "—" && prev !== next && el.getClientRects().length) {
    el.animate([{ opacity: 0.2 }, { opacity: 1 }], { duration: 160, easing: "ease-out" });
  }
}

/* ── Misc ────────────────────────────────────────────────────────── */

export const sleep = (ms) => new Promise((r) => window.setTimeout(r, ms));
export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === "class") el.className = v;
    else if (k === "style" && typeof v === "object") Object.assign(el.style, v);
    else if (k === "text") el.textContent = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    el.appendChild(typeof c === "string" ? document.createTextNode(c) : c);
  }
  return el;
}
export function svg(tag, attrs = {}) {
  const el = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [k, v] of Object.entries(attrs)) if (v !== null && v !== undefined) el.setAttribute(k, v);
  return el;
}
export const supportsScrollTimeline = () => CSS.supports("animation-timeline: view()");
