// VouchMarket motion pages: live data, replay and motion helpers.
// A plain ES module with no build step, shared by /motion/<dir>/motion.js.
import { dedupeFills } from "./records.js";

const DEFAULT_API = "https://vouch-api-production-3bd738b5.up.railway.app/v1";
const hasDOM = typeof document !== "undefined";

const meta = (name) => (hasDOM && document.querySelector('meta[name="' + name + '"]')?.getAttribute("content")?.trim()) || "";
export const API = (meta("vouch-api") || DEFAULT_API).replace(/\/+$/, "");
// The stream stays a direct connection from each visitor to the API; only the reads may go through a same-origin proxy.
export const STREAM = (meta("vouch-stream") || DEFAULT_API).replace(/\/+$/, "");
export const SITE = "https://vouchmarket.vercel.app";
export const STREAM_TYPES = "nav,trade,treasury_refused,delisting,agent,price";
export const TZ = "Asia/Kolkata";
export const IMG = "/motion/img/";

export const EASE_OUT = "cubic-bezier(0.23, 1, 0.32, 1)";
export const EASE_IN_OUT = "cubic-bezier(0.65, 0, 0.35, 1)";
export const EASE_EXIT = "cubic-bezier(0.4, 0, 1, 1)";

export const reducedMotion = () =>
  hasDOM && typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/* ───────────────────────── API ───────────────────────── */

export async function get(path, { timeout = 15000, signal } = {}) {
  for (let attempt = 0; ; attempt++) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeout);
    signal?.addEventListener("abort", () => ctl.abort(), { once: true });
    try {
      const res = await fetch(API + path, { signal: ctl.signal, headers: { accept: "application/json" } });
      if (res.status === 429 && attempt < 2) {
        const wait = Math.min(10, Number(res.headers.get("retry-after")) || 1) * 1000;
        await new Promise((r) => setTimeout(r, wait));
        continue;
      }
      if (!res.ok) throw new Error(path + " answered " + res.status);
      return await res.json();
    } finally {
      clearTimeout(timer);
    }
  }
}

// Everything a market page shows on load. Each per-agent read degrades to empty on its own failure.
export async function load({ trades = true, charters = true, tradeLimit = 50 } = {}) {
  const [listed, shelf, ipos, events] = await Promise.all([
    get("/agents?status=listed"),
    get("/agents?status=delisting,redeemable,closed").catch(() => ({ data: [] })),
    get("/ipos").catch(() => null),
    get("/events?limit=1").catch(() => null),
  ]);
  const agents = listed.data;
  // Each delisted agent's own delisting events: the Delisting object as it stood at every step, so a redemption
  // keeps the time it happened and the running totals of that moment (the agent object carries only the latest).
  const delistingEvents = Object.fromEntries(await Promise.all(
    (shelf.data ?? []).filter((a) => a.delisting).map(async (a) => [
      a.name,
      await get("/events?types=delisting&agent=" + encodeURIComponent(a.name) + "&limit=200").then((r) => r.data.events ?? [], () => []),
    ]),
  ));
  const rows = await Promise.all(
    agents.map(async (a) => {
      const [tr, ch] = await Promise.all([
        trades ? get("/agents/" + a.name + "/trades?limit=" + tradeLimit).then((r) => dedupeFills(r.data), () => []) : [],
        charters ? get("/agents/" + a.name + "/charter").then((r) => r.data, () => null) : null,
      ]);
      return [a.name, tr, ch];
    }),
  );
  return {
    asOf: listed.asOf,
    listed: agents,
    shelf: shelf.data,
    ipos: ipos ? ipos.data : null,
    trades: Object.fromEntries(rows.map(([n, t]) => [n, t])),
    charters: Object.fromEntries(rows.map(([n, , c]) => [n, c])),
    delistingEvents,
    last: events?.data?.last ?? null,
  };
}

// Every figure stays live: a read through the same-origin proxy can be up to EDGE_MS old (lib/api-proxy.ts holds the
// same budget), and the page's own caches below add at most 5 s, so nothing painted is older than 10 s. A refresh that
// an event asks for waits EVENT_REFRESH_MS, so the copy it reads was fetched after that event.
export const EDGE_MS = 5 * 1000;
export const EVENT_REFRESH_MS = EDGE_MS + 1000;
const DETAIL_MS = 5 * 1000;

// This tab's last load, kept 5 s: a reload paints the real page at once, in the shape fresh data
// will have, so nothing moves when the fresh read lands. Values stay the API's own; the page keeps their asOf.
const SNAPSHOT_MS = 5 * 1000;
export const snapshot = {
  read(key) {
    try {
      const s = JSON.parse(sessionStorage.getItem("vm:" + key) ?? "null");
      return s && s.api === API && Date.now() - s.at < SNAPSHOT_MS ? s.value : null;
    } catch { return null; }
  },
  write(key, value) {
    try { sessionStorage.setItem("vm:" + key, JSON.stringify({ at: Date.now(), api: API, value })); } catch { /* storage blocked or full */ }
  },
};

// Re-reads the leaderboard so derived fields (spyReturnPct, navUsd) match the API exactly.
export async function refreshListed(state) {
  const r = await get("/agents?status=listed");
  state.listed = r.data;
  state.asOf = r.asOf;
  return r.data;
}

const detailCache = new Map();
// Charter, holdings, the 1d chart and the ENS records of one agent, cached for DETAIL_MS.
export function loadDetail(name, { force = false } = {}) {
  const hit = detailCache.get(name);
  if (hit && !force && Date.now() - hit.at < DETAIL_MS) return hit.promise;
  const promise = Promise.all([
    get("/agents/" + name + "/charter").then((r) => r.data, () => null),
    get("/agents/" + name + "/holdings").then((r) => r.data, () => null),
    get("/agents/" + name + "/history?range=1d").then((r) => r.data, () => null),
    get("/agents/" + name + "/ens").then((r) => r.data, () => null),
  ]).then(([charter, holdings, history, ens]) => {
    const value = { charter, holdings, history, ens };
    detailCache.set(name, { at: Date.now(), promise, value, valueAt: Date.now() });
    return value;
  });
  detailCache.set(name, { at: Date.now(), promise, value: hit?.value ?? null, valueAt: hit?.valueAt ?? 0 });
  return promise;
}
export const cachedDetail = (name) => {
  const hit = detailCache.get(name);
  return hit && Date.now() - hit.valueAt < DETAIL_MS ? hit.value : null;
};
export const prefetchDetails = (names) => Promise.allSettled(names.map((n) => loadDetail(n)));

/* ─────────────────────── Identity ─────────────────────── */

export const labelOf = (x) => {
  const n = typeof x === "string" ? x : x?.name ?? x?.agent ?? x?.label ?? "";
  return String(n).replace(/\.vouchmarket\.eth$/, "");
};
export const agentUrl = (x) => SITE + "/agents/" + labelOf(x);
const MARK_BY_STRATEGY = { "ai-bull": "0", momentum: "1", fedwatch: "2" };
const DOT_BY_STRATEGY = { "ai-bull": "var(--dot-aibull)", momentum: "var(--dot-momentum)", fedwatch: "var(--dot-fedwatch)" };
const OFF_MARKET = new Set(["delisting", "redeemable", "closed"]);
export function markSrc(agent) {
  if (OFF_MARKET.has(agent?.status)) return IMG + "6.jpg";
  const id = MARK_BY_STRATEGY[agent?.strategy?.id];
  return id ? IMG + id + ".jpg" : API + "/agents/" + agent?.name + "/avatar.svg";
}
export const dotColor = (agent) => DOT_BY_STRATEGY[agent?.strategy?.id] ?? "var(--ink-muted)";

/* ─────────────────────── Formatting ─────────────────────── */

const isNum = (v) => v !== null && v !== undefined && v !== "" && Number.isFinite(Number(v));
const nfCache = new Map();
const nf = (min, max) => {
  const k = min + ":" + max;
  if (!nfCache.has(k)) nfCache.set(k, new Intl.NumberFormat("en-US", { minimumFractionDigits: min, maximumFractionDigits: max }));
  return nfCache.get(k);
};
export const DASH = "—";
export const fmt = {
  // 9,211.96
  usd: (v, dp = 2) => (isNum(v) ? nf(dp, dp).format(Number(v)) : DASH),
  // 1,000 when whole, 998.16 otherwise (the Juice pages' amount style)
  amount: (v) => {
    if (!isNum(v)) return DASH;
    const cents = Math.round(Number(v) * 100);
    return cents % 100 === 0 ? nf(0, 0).format(cents / 100) : nf(2, 2).format(cents / 100);
  },
  // 1.2802
  price: (v, dp = 4) => (isNum(v) ? Number(v).toFixed(dp) : DASH),
  qty: (v, dp = 4) => (isNum(v) ? nf(dp, dp).format(Number(v)) : DASH),
  // +12.31%, 0.00%, -0.77%
  pct: (v, dp = 2) => {
    if (!isNum(v)) return DASH;
    const n = Number(v);
    const s = Math.abs(n).toFixed(dp);
    return (n > 0 && Number(s) !== 0 ? "+" : n < 0 && Number(s) !== 0 ? "-" : "") + s + "%";
  },
  count: (n) => ["no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"][n] ?? String(n),
};

const dtParts = (iso) => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", {
      timeZone: TZ, day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    }).formatToParts(d).map((x) => [x.type, x.value]),
  );
  return { day: p.day, month: p.month.replace(".", "").toUpperCase(), year: p.year, time: p.hour + ":" + p.minute };
};
export const time = {
  // 15:33 IST · 5 DEC 2026
  stamp: (iso) => { const p = dtParts(iso); return p ? p.time + " IST · " + p.day + " " + p.month + " " + p.year : DASH; },
  // 4 DEC 2026
  day: (iso) => { const p = dtParts(iso); return p ? p.day + " " + p.month + " " + p.year : DASH; },
  // 4 DEC 15:15 IST
  short: (iso) => { const p = dtParts(iso); return p ? p.day + " " + p.month + " " + p.time + " IST" : DASH; },
  clock: (iso) => { const p = dtParts(iso); return p ? p.time : DASH; },
  // 18:26–20:12 IST, or 5 DEC 03:35 – 6 DEC 03:33 IST when the span crosses midnight
  span: (a, b, sep = "–") => {
    const pa = dtParts(a), pb = dtParts(b);
    if (!pa || !pb) return DASH;
    if (pa.day === pb.day && pa.month === pb.month && pa.year === pb.year) return pa.time + sep + pb.time + " IST";
    return pa.day + " " + pa.month + " " + pa.time + (sep === "–" ? " – " : sep) + pb.day + " " + pb.month + " " + pb.time + " IST";
  },
  // 4 Dec 2026 (sentence case, for prose)
  prose: (iso) => { const p = dtParts(iso); return p ? p.day + " " + p.month[0] + p.month.slice(1).toLowerCase() + " " + p.year : DASH; },
};

/* ─────────────────────── Trades and refusals ─────────────────────── */

// 1500000000 → "1,500", 1000800282 → "1,000.800282": base units of 6-decimal USDC, exact, never rounded.
const usdcUnits = (s) => {
  const n = BigInt(s);
  const frac = (n % 1000000n).toString().padStart(6, "0").replace(/0+$/, "");
  return (n / 1000000n).toLocaleString("en-US") + (frac ? "." + frac : "");
};
const isAddress = (a) => /^0x[0-9a-fA-F]{40}$/.test(a);
const shortAddress = (a) => a.slice(0, 6) + "…" + a.slice(-4);

// The chain's revert, for a chip. A revert whose arguments read as they are stays verbatim, in code form
// ("revert InvalidNonce(3, 4)"). One whose arguments are base units or addresses is said in words instead,
// never as a rescaled copy dressed as code: OverTradeLimit(1500000000, 1000000000) is the trade's notional
// against the charter's automatic limit, so "OverTradeLimit · 1,500 > 1,000 USDC"; an address that is the
// trade's own token is named by its symbol ("AssetNotInCharter · tCOIN"), any other is shortened.
// raw is always the chain's own string, for a title or a screen reader.
export function revertLabel(refusal, { token = null, symbol = null } = {}) {
  const raw = refusal?.revert?.trim() ?? "";
  const m = /^([A-Za-z_]\w*)\((.*)\)$/.exec(raw);
  if (!m) return { text: raw ? "revert " + raw : refusal?.code ?? "", raw, verbatim: true };
  const [, name, body] = m;
  const args = body ? body.split(",").map((a) => a.trim()) : [];
  if (refusal.code === "over_limit" && args.length === 2 && args.every((a) => /^\d+$/.test(a))) {
    return { text: name + " · " + usdcUnits(args[0]) + " > " + usdcUnits(args[1]) + " USDC", raw, verbatim: false };
  }
  if (args.some(isAddress)) {
    const words = args.map((a) => (!isAddress(a) ? a : token && symbol && a.toLowerCase() === String(token).toLowerCase() ? symbol : shortAddress(a)));
    return { text: name + " · " + words.join(", "), raw, verbatim: false };
  }
  return { text: "revert " + raw, raw, verbatim: true };
}
// Kept for callers that prefix "revert " themselves: the label above without its own "revert ".
export const revertCode = (refusal, ctx) => revertLabel(refusal, ctx).text.replace(/^revert /, "");

const verbs = { buy: ["Bought", "buy"], sell: ["Sold", "sell"] };
export function tradeAction(t) {
  const [past, base] = verbs[t.side] ?? ["Traded", t.side];
  if (t.status === "refused") return /^Tried\s/.test(t.reason ?? "") ? t.reason : "Tried to " + base + " " + fmt.usd(t.notionalUsd) + " USDC of " + t.symbol + ".";
  if (t.status === "held") return "Asked to " + base + " " + fmt.usd(t.notionalUsd) + " USDC of " + t.symbol + "; waiting for approval.";
  if (t.status === "denied" || t.status === "expired") return "Asked to " + base + " " + fmt.usd(t.notionalUsd) + " USDC of " + t.symbol + "; " + t.status + ".";
  return past + " " + fmt.qty(t.quantity) + " " + t.symbol + " for " + fmt.amount(t.notionalUsd) + " USDC at " + fmt.usd(t.fillPriceUsd, 2);
}
// True when the trade's reason is the agent's own rationale, not a restatement of the fill.
export const hasRationale = (t) => Boolean(t?.reason) && !/^(Bought|Sold|Tried)\s/.test(t.reason.trim());
// The agent's rationale, or the treasury's refusal message, or what the API's fields establish.
export function tradeWhy(t, { charter } = {}) {
  if (t.refusal) return t.refusal.message;
  if (hasRationale(t)) return t.reason.trim();
  if (t.path === "auto" && charter?.autoLimitUsd && Number(t.notionalUsd) <= Number(charter.autoLimitUsd)) {
    return "Settled automatically within " + labelOf(t.agent) + "'s " + fmt.amount(charter.autoLimitUsd) + " USDC per-trade charter limit.";
  }
  return t.reason ?? "";
}

/* ─────────────────────── Events and replay ─────────────────────── */

const byTime = (a, b) => Date.parse(a.time) - Date.parse(b.time) || String(a.id).localeCompare(String(b.id));
export function fromTrade(t, { live = false, seq = null } = {}) {
  const kind = t.status === "refused" ? "refusal" : t.status === "filled" || t.status === "approved" ? "fill" : t.status;
  return { id: t.id, kind, agent: t.agent, label: labelOf(t.agent), time: t.time, trade: t, live, seq };
}
// The holder redemptions in an agent's delisting events: one step wherever holdersPaid rose, at that event's
// time, carrying the Delisting object as it stood then (so paidUsd is the running total after that redemption).
export function redemptionSteps(events) {
  const out = [];
  let paid = 0;
  for (const ev of [...(events ?? [])].sort((a, b) => a.seq - b.seq)) {
    const r = ev?.data?.redemption;
    if (!r || !(Number(r.holdersPaid) > paid)) continue;
    paid = Number(r.holdersPaid);
    out.push({ time: ev.time, seq: ev.seq, holdersPaid: paid, paidUsd: r.paidUsd, payoutPerShareUsd: r.payoutPerShareUsd, delisting: ev.data });
  }
  return out;
}
// A delisting's milestones, each at the time it happened: triggered, liquidation settled, then (with its delisting
// events) every holder redemption, and the ENS name's removal. "removed" carries only what was true then, so a
// page never pins the final payout total to the removal time.
export function delistingMilestones(agent, { live = false, events = null } = {}) {
  const d = agent?.delisting;
  if (!d) return [];
  const base = { kind: "delist", agent: agent.name, label: labelOf(agent), delisting: d, summary: agent, live };
  const out = [];
  if (d.triggeredAt) out.push({ ...base, id: agent.name + ":triggered", step: "triggered", time: d.triggeredAt });
  if (d.liquidation?.settledAt) out.push({ ...base, id: agent.name + ":settled", step: "settled", time: d.liquidation.settledAt });
  const paid = events ? redemptionSteps(events) : [];
  for (const r of paid) out.push({ ...base, id: agent.name + ":redeemed:" + r.holdersPaid, step: "redeemed", time: r.time, delisting: r.delisting, redemption: r });
  if (d.nameRemovedAt) {
    const then = paid.filter((r) => Date.parse(r.time) <= Date.parse(d.nameRemovedAt)).at(-1);
    out.push({ ...base, id: agent.name + ":removed", step: "removed", time: d.nameRemovedAt, redemption: then ?? null });
  }
  return out;
}
// The replay: listed agents' recent filled and refused trades plus every delisting milestone, oldest first.
// Trades from before an agent listed (its tests, with quantity 0) are left out: they would read as a listed
// agent being refused. With redemptions, each holder payout is its own milestone (needs load()'s delistingEvents).
export function buildTimeline(state, { maxTrades = 40, redemptions = false } = {}) {
  const listedAt = new Map((state.listed ?? []).map((a) => [a.name, Date.parse(a.listedAt)]));
  const trades = Object.values(state.trades ?? {})
    .flat()
    .map((t) => fromTrade(t))
    .filter((e) => (e.kind === "fill" || e.kind === "refusal") && !(listedAt.get(e.agent) > Date.parse(e.time)))
    .sort(byTime)
    .slice(-maxTrades);
  const milestones = (state.shelf ?? []).flatMap((a) => delistingMilestones(a, { events: redemptions ? state.delistingEvents?.[a.name] ?? null : null }));
  return [...trades, ...milestones].sort(byTime);
}

// Turns one stream or /v1/events event into the shape the pages render. Null when nothing to show.
export function normalize(ev, state) {
  const d = ev.data ?? {};
  switch (ev.type) {
    case "trade":
      return fromTrade(d, { live: true, seq: ev.seq });
    case "treasury_refused":
      if (d.call === "trade" || d.call === "requestTrade") return null; // the trade event carries it
      return { id: d.id, kind: "treasury", agent: d.agent, label: labelOf(d.agent), time: d.time, refusal: d, live: true, seq: ev.seq };
    case "delisting": {
      const name = ev.agent;
      const prev = (state?.shelf ?? []).find((a) => a.name === name)?.delisting ?? null;
      let step = "triggered";
      if (prev) {
        if (!prev.liquidation?.settledAt && d.liquidation?.settledAt) step = "settled";
        else if (!prev.nameRemovedAt && d.nameRemovedAt) step = "removed";
        else if (prev.redemption?.paidUsd !== d.redemption?.paidUsd) step = "redeemed";
        else step = "update";
      }
      const t = step === "settled" ? d.liquidation.settledAt : step === "removed" ? d.nameRemovedAt : step === "triggered" ? d.triggeredAt : ev.time;
      return { id: name + ":" + step, kind: "delist", step, agent: name, label: labelOf(name), time: t ?? ev.time, delisting: d, live: true, seq: ev.seq };
    }
    case "nav":
      return {
        kind: "nav", agent: ev.agent ?? d.agent, label: labelOf(ev.agent ?? d.agent), time: ev.time, live: true, seq: ev.seq,
        navPerShareUsd: d.nav?.navPerShareUsd ?? null, navUsd: d.nav?.navUsd ?? null,
        sharePriceUsd: d.sharePriceUsd ?? null, premiumPct: d.premiumPct ?? null, returnPct: d.returnPct ?? null, alphaPct: d.alphaPct ?? null,
      };
    case "agent":
      return { kind: "agent", agent: d.agent ?? ev.agent, label: labelOf(d.agent ?? ev.agent), status: d.status, previous: d.previous, time: ev.time, live: true, seq: ev.seq };
    case "price":
      return { kind: "price", symbol: d.symbol, priceUsd: d.priceUsd, time: ev.time, live: true, seq: ev.seq };
    case "reset":
      return { kind: "reset", live: true, seq: ev.seq };
    default:
      return null;
  }
}

// Folds a nav event into the leaderboard copy held in state. spyReturnPct is not on the event,
// so callers follow up with refreshListed() to reconcile every field with the API.
export function applyNav(state, e) {
  const a = state.listed.find((x) => x.name === e.agent);
  if (!a) return null;
  for (const k of ["navPerShareUsd", "navUsd", "sharePriceUsd", "premiumPct", "returnPct", "alphaPct"]) if (e[k] != null) a[k] = e[k];
  return a;
}
export function applyTrade(state, e) {
  const list = (state.trades[e.agent] ??= []);
  const i = list.findIndex((t) => t.id === e.trade.id);
  if (i >= 0) list[i] = e.trade;
  else list.unshift(e.trade);
}

// The live connection: an EventSource that resumes by itself, with /v1/events polling every 5 s
// as the fallback. onStatus gets "connecting" | "live" | "reconnecting" | "polling".
export function connect({ types = STREAM_TYPES, after = null, onEvent, onStatus = () => {} } = {}) {
  let es = null, pollTimer = 0, retryTimer = 0, last = after, status = "", failures = 0, closed = false, polling = false;
  const setStatus = (s) => { if (s !== status) { status = s; onStatus(s); } };
  const deliver = (ev) => {
    if (ev?.seq != null) {
      if (last != null && ev.seq <= last && ev.type !== "reset") return;
      last = ev.seq;
    }
    try { onEvent(ev); } catch (err) { console.warn("[live] event handler failed", err); }
  };
  async function poll() {
    try {
      if (last == null) { last = (await get("/events?limit=1")).data.last ?? 0; return; }
      for (;;) {
        const r = await get("/events?after=" + last + "&types=" + types + "&limit=200");
        r.data.events.forEach(deliver);
        if (r.data.events.length < 200) break;
      }
      if (polling) setStatus("polling");
    } catch {
      if (polling) setStatus("reconnecting");
    }
  }
  function startPolling() {
    if (closed || polling) return;
    polling = true;
    setStatus("polling");
    poll();
    pollTimer = setInterval(poll, 5000);
    retryTimer = setTimeout(() => { if (!closed) openStream(); }, 60000);
  }
  function stopPolling() { polling = false; clearInterval(pollTimer); clearTimeout(retryTimer); }
  function openStream() {
    if (closed) return;
    if (typeof EventSource === "undefined") return startPolling();
    es?.close();
    failures = 0;
    if (!polling) setStatus("connecting");
    const src = new EventSource(STREAM + "/stream?types=" + types);
    es = src;
    let opened = false;
    src.onopen = () => {
      failures = 0;
      if (polling) stopPolling();
      setStatus("live");
      if (!opened && last != null) poll(); // catch anything between load() and this stream opening
      opened = true;
    };
    src.onerror = () => {
      failures += 1;
      if (src.readyState === EventSource.CLOSED || failures >= 3) {
        src.close();
        if (es === src) es = null;
        startPolling();
      } else if (!polling) setStatus("reconnecting");
    };
    for (const t of types.split(",").concat("reset")) {
      src.addEventListener(t, (m) => { try { deliver(JSON.parse(m.data)); } catch (err) { console.warn("[live] bad event", err); } });
    }
  }
  openStream();
  return {
    close() { closed = true; es?.close(); stopPolling(); },
    get status() { return status; },
    get last() { return last; },
  };
}

// Plays timeline events one at a time. A live event interrupts it; after liveHoldMs of quiet it resumes.
// interval is a number of ms or a function of the event on show, so each kind can hold as long as it takes to
// read. hold(reason, on) holds the event on show (hover, focus, a drawer); several reasons can overlap, and the
// countdown resumes from what was left when the last one lets go, as it does when a hidden tab comes back.
export function createReplay({ events = [], interval = 2400, onPlay, onMode = () => {}, onHold = () => {}, liveHoldMs = 15000, autoplay = !reducedMotion() } = {}) {
  let list = events, index = -1, playing = autoplay, mode = "replay", timer = 0, liveTimer = 0, dueAt = 0, left = null;
  const holds = new Set();
  const now = () => (typeof performance !== "undefined" ? performance.now() : Date.now());
  const setMode = (m) => { if (m !== mode) { mode = m; onMode(m); } };
  const dwell = () => Math.max(0, Number(typeof interval === "function" ? interval(list[index] ?? null) : interval) || 0);
  const blocked = () => !playing || mode !== "replay" || holds.size > 0 || (hasDOM && document.hidden) || list.length === 0;
  const stopTimer = (keepLeft) => {
    if (timer && keepLeft) left = Math.max(0, dueAt - now());
    clearTimeout(timer);
    timer = 0;
  };
  const schedule = () => {
    if (blocked()) { stopTimer(true); return; }
    if (timer) return;
    const ms = left ?? dwell();
    left = null;
    dueAt = now() + ms;
    timer = setTimeout(() => { timer = 0; step(1); restart(); }, ms);
  };
  const restart = () => { stopTimer(false); left = null; schedule(); };
  const play = (i) => {
    if (!list.length) return;
    index = ((i % list.length) + list.length) % list.length;
    onPlay(list[index], { index, total: list.length, mode: "replay" });
  };
  const step = (d) => play(index + d);
  const leaveLive = () => { clearTimeout(liveTimer); setMode("replay"); };
  if (hasDOM) document.addEventListener("visibilitychange", schedule);
  return {
    start(i = 0) { play(i); restart(); },
    next() { leaveLive(); step(1); restart(); },
    prev() { leaveLive(); step(-1); restart(); },
    playIndex(i) { leaveLive(); play(i); restart(); },
    // Moves the cursor to i without playing it; the next step comes a full dwell later.
    seek(i) { leaveLive(); if (i >= 0 && i < list.length) index = i; restart(); },
    pause() { playing = false; stopTimer(false); left = null; },
    resume() { playing = true; if (mode === "replay") { step(1); restart(); } },
    toggle() { this.playing ? this.pause() : this.resume(); return playing; },
    hold(reason, on) {
      const was = holds.size > 0;
      if (on) holds.add(reason); else holds.delete(reason);
      schedule();
      if (was !== holds.size > 0) onHold(holds.size > 0);
    },
    live(ev) {
      stopTimer(false);
      left = null;
      clearTimeout(liveTimer);
      setMode("live");
      onPlay(ev, { index: -1, total: list.length, mode: "live" });
      liveTimer = setTimeout(() => { setMode("replay"); restart(); }, liveHoldMs);
    },
    setEvents(next) { list = next; if (index >= list.length) index = list.length - 1; },
    get playing() { return playing; },
    get held() { return holds.size > 0; },
    get mode() { return mode; },
    get index() { return index; },
    get events() { return list; },
  };
}

/* ─────────────────────── Motion ─────────────────────── */

// A spring as a CSS linear() easing, using motion.dev's visualDuration/bounce parametrisation
// (stiffness = (2π / (1.2 · visualDuration))², damping ratio = 1 − bounce, mass 1).
export function springEasing({ bounce = 0.15, visualDuration = 0.5, samples = 48 } = {}) {
  const w0 = (2 * Math.PI) / (visualDuration * 1.2);
  const z = Math.min(1, Math.max(0.05, 1 - bounce));
  const x = (t) => {
    if (z < 1) {
      const wd = w0 * Math.sqrt(1 - z * z);
      return 1 - Math.exp(-z * w0 * t) * (Math.cos(wd * t) + ((z * w0) / wd) * Math.sin(wd * t));
    }
    return 1 - Math.exp(-w0 * t) * (1 + w0 * t);
  };
  let end = 4;
  for (let t = 0, still = 0; t < 4; t += 1 / 240) {
    if (Math.abs(1 - x(t)) < 0.001) { still += 1 / 240; if (still >= 0.06) { end = t; break; } } else still = 0;
  }
  const stops = [];
  for (let i = 0; i <= samples; i++) stops.push(i === samples ? 1 : Number(x((i / samples) * end).toFixed(4)));
  return { easing: "linear(" + stops.join(", ") + ")", duration: Math.round(end * 1000) };
}
const springOk = hasDOM && typeof CSS !== "undefined" && CSS.supports?.("transition-timing-function", "linear(0, 1)");
export const SPRING = springOk ? springEasing({ bounce: 0.15, visualDuration: 0.5 }) : { easing: EASE_OUT, duration: 500 };
export const SPRING_SOFT = springOk ? springEasing({ bounce: 0, visualDuration: 0.5 }) : { easing: EASE_OUT, duration: 450 };

const STYLE = String.raw`
:root { --vm-spring: __SPRING__; --vm-spring-ms: __SPRING_MS__ms; --vm-ease-out: cubic-bezier(0.23, 1, 0.32, 1); --vm-ease-in-out: cubic-bezier(0.65, 0, 0.35, 1); }
.vm-roll { display: inline-block; overflow: hidden; vertical-align: top; }
.vm-roll > span, .vm-roll > span > span { display: block; }
.vm-stack { position: relative; }
.vm-stack > * { position: absolute; top: 0; left: 0; right: 0; }
.vm-struck { position: relative; }
.vm-strike { position: absolute; inset: 0; color: transparent !important; text-decoration-line: line-through; pointer-events: none; user-select: none; }
.vm-ring { position: absolute; inset: 0; pointer-events: none; z-index: 2; }
.vm-sr { position: absolute !important; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
::view-transition-old(root), ::view-transition-new(root) { animation: none; }
::view-transition-group(vm-mark), ::view-transition-group(vm-name) { animation-duration: 340ms; animation-timing-function: cubic-bezier(0.23, 1, 0.32, 1); }
::view-transition-group(vm-drawer) { animation-duration: 320ms; }
::view-transition-new(vm-drawer) { animation: vm-drawer-in 320ms cubic-bezier(0.23, 1, 0.32, 1); }
::view-transition-old(vm-drawer) { animation: vm-drawer-out 240ms cubic-bezier(0.4, 0, 1, 1) both; }
::view-transition-new(vm-backdrop) { animation: vm-fade-in 240ms ease-out; }
::view-transition-old(vm-backdrop) { animation: vm-fade-out 180ms ease-in both; }
@keyframes vm-drawer-in { from { transform: translateX(100%); } }
@keyframes vm-drawer-out { to { transform: translateX(100%); } }
@keyframes vm-fade-in { from { opacity: 0; } }
@keyframes vm-fade-out { to { opacity: 0; } }
@media (prefers-reduced-motion: reduce) {
  ::view-transition-group(*), ::view-transition-old(*), ::view-transition-new(*) { animation: none !important; }
}
`;
export function injectStyles() {
  if (!hasDOM || document.getElementById("vm-live-style")) return;
  const el = document.createElement("style");
  el.id = "vm-live-style";
  el.textContent = STYLE.replace("__SPRING__", SPRING.easing).replace("__SPRING_MS__", String(SPRING.duration));
  document.head.appendChild(el);
}
if (hasDOM) injectStyles();

const numeric = (s) => {
  const n = Number(String(s).replace(/[^0-9.\-]/g, ""));
  return Number.isFinite(n) ? n : null;
};
const lineHeightOf = (el) => {
  const probe = document.createElement("span");
  probe.style.cssText = "display:inline-block;visibility:hidden;position:absolute";
  probe.textContent = "0";
  el.appendChild(probe);
  const h = probe.getBoundingClientRect().height;
  probe.remove();
  return h;
};
const morphs = new WeakMap();

// Changes el's text from one real value to another: changed digits roll (up when the value rises,
// down when it falls); a change of length, or reduced motion, crossfades instead. Never from zero.
export function numberMorph(el, from, to) {
  to = String(to);
  from = from == null ? el.textContent : String(from);
  morphs.get(el)?.cancel();
  if (from === to || !el.isConnected) { el.textContent = to; return Promise.resolve(); }
  if (reducedMotion() || from.length !== to.length || from === DASH) return crossfade(el, to);
  const a = numeric(from), b = numeric(to);
  const up = a == null || b == null ? true : b >= a;
  const h = lineHeightOf(el);
  const frag = document.createDocumentFragment();
  const cols = [];
  let changedFromRight = 0;
  for (let i = from.length - 1; i >= 0; i--) if (from[i] !== to[i]) changedFromRight++;
  let order = 0;
  for (let i = 0; i < to.length; i++) {
    if (from[i] === to[i]) { frag.append(to[i]); continue; }
    const roll = document.createElement("span");
    roll.className = "vm-roll";
    roll.style.height = h + "px";
    const col = document.createElement("span");
    const o = document.createElement("span"), n = document.createElement("span");
    o.textContent = from[i]; n.textContent = to[i];
    o.style.height = n.style.height = h + "px";
    o.style.lineHeight = n.style.lineHeight = h + "px";
    col.append(...(up ? [o, n] : [n, o]));
    roll.append(col);
    frag.append(roll);
    cols.push({ col, order: changedFromRight - 1 - order++ });
  }
  el.replaceChildren(frag);
  const anims = cols.map(({ col, order: k }) =>
    col.animate(
      up ? [{ transform: "translateY(0)" }, { transform: "translateY(-" + h + "px)" }]
         : [{ transform: "translateY(-" + h + "px)" }, { transform: "translateY(0)" }],
      { duration: 300, delay: k * 28, easing: EASE_OUT, fill: "both" },
    ),
  );
  let cancelled = false;
  const done = Promise.all(anims.map((x) => x.finished)).then(
    () => { if (!cancelled) el.textContent = to; },
    () => {},
  );
  morphs.set(el, { cancel() { cancelled = true; anims.forEach((x) => x.cancel()); el.textContent = to; } });
  return done;
}

// Swaps text with an opacity-only crossfade that stays within 200 ms.
export function crossfade(el, to) {
  morphs.get(el)?.cancel();
  const out = el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 80, easing: "ease-in", fill: "forwards" });
  let cancelled = false;
  const done = out.finished.then(() => {
    if (cancelled) return;
    el.textContent = to;
    out.cancel();
    return el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 120, easing: "ease-out" }).finished;
  }, () => {});
  morphs.set(el, { cancel() { cancelled = true; out.cancel(); el.textContent = to; } });
  return done;
}

// Sets a number's text: the first real value is written as is; later real values morph from the last.
export function setNumber(el, text) {
  if (!el) return;
  const prev = el.dataset.vmValue;
  el.dataset.vmValue = text;
  if (prev === undefined || prev === text) { if (prev === undefined) el.textContent = text; return; }
  return numberMorph(el, prev, text);
}

// A transform-only stack: children are absolutely placed by translateY, so inserting one slides the
// others down (First, Last, Invert, Play on transforms) without moving any layout box: zero CLS.
// The container's height is reserved by the page's CSS; children past it are clipped by the page.
export function createStack(container, { gap = 14, max = 10 } = {}) {
  container.classList.add("vm-stack");
  const live = () => [...container.children].filter((c) => !c.hasAttribute("data-vm-exit"));
  const currentY = (el) => {
    const t = getComputedStyle(el).transform;
    if (!t || t === "none") return 0;
    const m = t.match(/matrix(3d)?\(([^)]+)\)/);
    if (!m) return 0;
    const v = m[2].split(",").map(Number);
    return m[1] ? v[13] : v[5];
  };
  const targets = () => {
    let y = 0;
    return live().map((el) => { const r = { el, y }; y += el.offsetHeight + gap; return r; });
  };
  const shown = (el, y) => { const h = container.clientHeight; el.inert = h > 0 && y + el.offsetHeight / 2 > h && !el.contains(document.activeElement); };
  const place = (el, y) => { el.style.transform = "translate3d(0, " + y + "px, 0)"; el.dataset.vmY = String(y); shown(el, y); };
  function layout() { for (const { el, y } of targets()) { el.getAnimations().forEach((a) => a.cancel()); place(el, y); } }
  function set(els) { container.replaceChildren(...els); layout(); }
  function insert(el, { animate = !reducedMotion() } = {}) {
    const before = new Map(live().map((c) => [c, currentY(c)]));
    container.prepend(el);
    const placed = targets();
    const height = container.clientHeight || Infinity;
    placed.forEach(({ el: c, y }, i) => {
      const from = before.get(c);
      const leaving = i >= max;
      if (c === el) {
        place(c, y);
        if (animate) c.animate([{ opacity: 0, transform: "translate3d(0, " + (y - 14) + "px, 0)" }, { opacity: 1, transform: "translate3d(0, " + y + "px, 0)" }], { duration: 280, delay: 60, easing: EASE_OUT, fill: "backwards" });
        else c.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 180, easing: "ease-out" });
        return;
      }
      c.getAnimations().forEach((a) => a.cancel());
      place(c, y);
      if (animate && from !== y) c.animate([{ transform: "translate3d(0, " + from + "px, 0)" }, { transform: "translate3d(0, " + y + "px, 0)" }], { duration: 340, easing: EASE_IN_OUT });
      if (leaving || y >= height + 400) {
        c.setAttribute("data-vm-exit", "");
        const fade = c.animate([{ opacity: 1 }, { opacity: 0 }], { duration: animate ? 200 : 1, easing: EASE_EXIT, fill: "forwards" });
        fade.finished.then(() => c.remove(), () => c.remove());
      }
    });
  }
  if (typeof ResizeObserver !== "undefined") {
    let w = container.clientWidth;
    new ResizeObserver(() => { if (container.clientWidth !== w) { w = container.clientWidth; layout(); } }).observe(container);
  }
  return { insert, set, layout, items: live, container };
}
// The spec's name for it: insert el at the top of a stack.
export const flipInsert = (stack, el, opts) => stack.insert(el, opts);

// FLIP for in-flow elements moved by user input (shifts within 500 ms of input do not count as CLS).
export function flip(elements, mutate, { duration = 320, easing = EASE_IN_OUT } = {}) {
  const first = new Map(elements.map((e) => [e, e.getBoundingClientRect()]));
  mutate();
  if (reducedMotion()) return;
  for (const [e, r] of first) {
    if (!e.isConnected) continue;
    const l = e.getBoundingClientRect();
    const dx = r.left - l.left, dy = r.top - l.top;
    if (dx || dy) e.animate([{ transform: "translate(" + dx + "px, " + dy + "px)" }, { transform: "none" }], { duration, easing });
  }
}

// A damped-spring shake: about 4 px, settled in under 400 ms.
export function shake(el, { amplitude = 4, duration = 360, cycles = 3 } = {}) {
  if (reducedMotion()) return null;
  const frames = [];
  const n = 18, decay = 4.6;
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const x = i === n ? 0 : amplitude * Math.exp(-decay * t) * Math.sin(2 * Math.PI * cycles * t);
    frames.push({ transform: "translateX(" + x.toFixed(2) + "px)" });
  }
  return el.animate(frames, { duration, easing: "linear" });
}

// A ring that springs out from host's edge and fades: the arrival of a settled trade.
export function ringOut(host, { color = "currentColor", width = 1 } = {}) {
  const ring = document.createElement("span");
  ring.className = "vm-ring";
  ring.setAttribute("aria-hidden", "true");
  ring.style.boxShadow = "0 0 0 " + width + "px " + color;
  host.appendChild(ring);
  const anim = reducedMotion()
    ? ring.animate([{ opacity: 0.9 }, { opacity: 0 }], { duration: 200, easing: "ease-out" })
    : ring.animate(
        [{ transform: "scale(1)", opacity: 0.95 }, { transform: "scale(1.035, 1.06)", opacity: 0 }],
        { duration: 620, easing: SPRING_SOFT.easing },
      );
  anim.finished.then(() => ring.remove(), () => ring.remove());
  return anim;
}

// Draws an SVG stroke in (stroke-dashoffset). With reduced motion it only fades.
export function drawStroke(path, { duration = 700, delay = 0, easing = EASE_OUT } = {}) {
  if (reducedMotion()) return path.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200, delay: Math.min(delay, 100), fill: "backwards" });
  const len = path.getTotalLength();
  path.style.strokeDasharray = String(len);
  const a = path.animate([{ strokeDashoffset: len }, { strokeDashoffset: 0 }], { duration, delay, easing, fill: "backwards" });
  a.finished.then(() => { path.style.strokeDasharray = ""; }, () => {});
  return a;
}

// Draws a strike-through across el (via an overlay with the same text), left to right.
export function strikeThrough(el, { delay = 0, duration = 260, animate = true } = {}) {
  let o = el.querySelector(":scope > .vm-strike");
  if (!o) {
    o = document.createElement("span");
    o.className = "vm-strike";
    o.setAttribute("aria-hidden", "true");
    el.classList.add("vm-struck");
    el.appendChild(o);
  }
  o.textContent = [...el.childNodes].filter((n) => n !== o).map((n) => n.textContent).join("");
  if (!animate) return null;
  if (reducedMotion()) return o.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 160, delay, fill: "backwards" });
  return o.animate([{ clipPath: "inset(0 100% 0 0)" }, { clipPath: "inset(0 0 0 0)" }], { duration, delay, easing: EASE_IN_OUT, fill: "backwards" });
}

// Pops an element in (scale 0.94 → 1 with opacity). Reduced motion: opacity only.
export function popIn(el, { delay = 0, duration = 220 } = {}) {
  return reducedMotion()
    ? el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 160, delay, fill: "backwards" })
    : el.animate([{ opacity: 0, transform: "scale(0.94)" }, { opacity: 1, transform: "scale(1)" }], { duration, delay, easing: EASE_OUT, fill: "backwards" });
}

// Types text into el without moving layout: the whole text is laid out at once, then revealed line by line
// with an animated clip-path while a caret rides the reveal edge on transforms. Resolves when done; a newer
// call on the same element cancels the older one. The caret is a .vm-caret in el's parent, styled by the page.
const typing = new WeakMap();
export function typeText(el, text, { cps = 160, onStart } = {}) {
  typing.get(el)?.();
  el.textContent = text;
  if (reducedMotion() || !text || !el.isConnected) {
    return el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 160 }).finished.catch(() => {});
  }
  const lines = lineBoxes(el);
  const host = el.parentElement;
  if (!lines.length || !host) return Promise.resolve();
  if (getComputedStyle(host).position === "static") host.style.position = "relative";
  const hb = host.getBoundingClientRect(), eb = el.getBoundingClientRect();
  const dx = eb.left - hb.left - host.clientLeft, dy = eb.top - hb.top - host.clientTop;
  const total = lines.reduce((sum, l) => sum + (l.right - l.left), 0) || 1;
  const offsets = [0];
  for (const l of lines) offsets.push(Math.min(1, offsets.at(-1) + (l.right - l.left) / total));
  const stair = (k) => {
    const pts = [[0, lines[0].top]];
    lines.forEach((l, j) => { const x = j < k ? l.right : l.left; pts.push([x, l.top], [x, l.bottom]); });
    pts.push([0, lines.at(-1).bottom]);
    return "polygon(" + pts.map(([x, y]) => x.toFixed(1) + "px " + y.toFixed(1) + "px").join(", ") + ")";
  };
  const clipFrames = lines.map((_, k) => ({ offset: offsets[k], clipPath: stair(k) }));
  clipFrames.push({ offset: 1, clipPath: stair(lines.length) });
  const caret = document.createElement("span");
  caret.className = "vm-caret";
  caret.setAttribute("aria-hidden", "true");
  host.appendChild(caret);
  const ch = caret.offsetHeight || 14;
  const at = (x, l) => "translate(" + (dx + x).toFixed(1) + "px, " + (dy + l.top + (l.bottom - l.top - ch) / 2).toFixed(1) + "px)";
  const caretFrames = lines.flatMap((l, k) => [{ offset: offsets[k], transform: at(l.left, l) }, { offset: offsets[k + 1], transform: at(l.right, l) }]);
  caretFrames[caretFrames.length - 1].offset = 1;
  const duration = (text.length / cps) * 1000;
  el.setAttribute("data-vm-typing", "");
  onStart?.();
  const reveal = el.animate(clipFrames, { duration, easing: "linear", fill: "backwards" });
  const ride = caret.animate(caretFrames, { duration, easing: "linear", fill: "both" });
  return new Promise((resolve) => {
    const finish = () => { caret.remove(); el.removeAttribute("data-vm-typing"); typing.delete(el); resolve(); };
    typing.set(el, () => { reveal.cancel(); ride.cancel(); finish(); });
    reveal.finished.then(finish, () => {});
  });
}

// Ends a typeText in progress on el at once, showing its whole text.
export function stopTyping(el) { typing.get(el)?.(); }

// The visible line boxes of el's text, relative to its border box, one per line.
function lineBoxes(el) {
  const range = document.createRange();
  range.selectNodeContents(el);
  const b = el.getBoundingClientRect();
  const maxRight = el.clientLeft + el.clientWidth, maxBottom = el.clientTop + el.clientHeight;
  const lines = [];
  for (const r of range.getClientRects()) {
    if (r.width < 0.5) continue;
    const top = r.top - b.top, bottom = r.bottom - b.top;
    if (top >= maxBottom - 1) continue;
    const left = Math.max(0, r.left - b.left), right = Math.min(maxRight, r.right - b.left);
    const same = lines.find((l) => Math.abs(l.top - top) < 2);
    if (same) { same.left = Math.min(same.left, left); same.right = Math.max(same.right, right); }
    else lines.push({ top, bottom: Math.min(bottom, maxBottom), left, right });
  }
  return lines.sort((x, y) => x.top - y.top);
}

/* ─────────────────────── Charts ─────────────────────── */

// Paths for share price against NAV over time, with the premium as the area between them.
export function premiumPaths(points, { width = 400, height = 120, pad = 4 } = {}) {
  const pts = (points ?? []).filter((p) => p.navPerShareUsd != null);
  if (pts.length < 2) return null;
  const t0 = Date.parse(pts[0].time), t1 = Date.parse(pts[pts.length - 1].time) || t0 + 1;
  const vals = pts.flatMap((p) => [Number(p.navPerShareUsd), p.sharePriceUsd == null ? null : Number(p.sharePriceUsd)]).filter((v) => v != null);
  let lo = Math.min(...vals), hi = Math.max(...vals);
  const span = hi - lo || Math.max(0.0005, hi * 0.002);
  lo -= span * 0.12; hi += span * 0.12;
  const x = (p) => pad + ((Date.parse(p.time) - t0) / (t1 - t0 || 1)) * (width - pad * 2);
  const y = (v) => pad + (1 - (v - lo) / (hi - lo)) * (height - pad * 2);
  const line = (key) => {
    const seg = pts.filter((p) => p[key] != null);
    return seg.length > 1 ? seg.map((p, i) => (i ? "L" : "M") + x(p).toFixed(1) + " " + y(Number(p[key])).toFixed(1)).join(" ") : null;
  };
  const both = pts.filter((p) => p.sharePriceUsd != null);
  const area = both.length > 1
    ? both.map((p, i) => (i ? "L" : "M") + x(p).toFixed(1) + " " + y(Number(p.sharePriceUsd)).toFixed(1)).join(" ") + " " +
      both.slice().reverse().map((p) => "L" + x(p).toFixed(1) + " " + y(Number(p.navPerShareUsd)).toFixed(1)).join(" ") + " Z"
    : null;
  return { price: line("sharePriceUsd"), nav: line("navPerShareUsd"), area, lo, hi, first: pts[0], last: pts[pts.length - 1] };
}

// What a history series really covers, for its label. The API's ranges reach back 1 hour, 1 day, 7 days or to
// listing, but its store begins at its last re-index (5 Dec 12:56:48Z), so a "1D" chart can hold minutes. The range
// keeps its own name ("1D") only when the first point is at least 5/6 of the range old (20 h of a day); "ALL" only
// when it starts at listing. Otherwise the label is the real start: "since 18:26 IST", or "since 4 DEC 18:26 IST"
// when that was another day.
const RANGE_MS = { "1h": 3600e3, "1d": 86400e3, "7d": 7 * 86400e3 };
export function historySpan(history, { listedAt = null, now = Date.now() } = {}) {
  const range = String(history?.range ?? "1d").toLowerCase();
  const pts = (history?.points ?? []).filter((p) => p.navPerShareUsd != null);
  if (!pts.length) return { range, full: false, first: null, last: null, label: null };
  const first = pts[0].time, last = pts[pts.length - 1].time;
  const t0 = Date.parse(first);
  let full;
  if (RANGE_MS[range]) full = now - t0 >= RANGE_MS[range] * (5 / 6);
  else if (range === "all" && listedAt) full = t0 - Date.parse(listedAt) <= Math.max(15 * 60e3, (now - Date.parse(listedAt)) / 50);
  else full = false;
  const sameDay = time.day(first) === time.day(new Date(now).toISOString());
  return { range, full, first, last, label: full ? range.toUpperCase() : "since " + (sameDay ? time.clock(first) + " IST" : time.short(first)) };
}

/* ─────────────────────── Agent drawer ─────────────────────── */

const canVT = () => hasDOM && typeof document.startViewTransition === "function" && !reducedMotion();
const vtParts = (root) => (root ? [...root.querySelectorAll('[data-vt="mark"], [data-vt="name"]')] : []);
const nameParts = (els, on) => els.forEach((e) => { e.style.viewTransitionName = on ? "vm-" + e.dataset.vt : ""; });

// Makes everything outside root inert (the siblings of root and of each of its ancestors) and returns the undo.
// Elements that were inert already are left as they were.
function inertOutside(root) {
  const made = [];
  for (let n = root; n?.parentElement && n !== document.body; n = n.parentElement) {
    for (const sib of n.parentElement.children) {
      if (sib === n || sib.inert || /^(SCRIPT|STYLE|LINK|TEMPLATE)$/.test(sib.tagName)) continue;
      sib.inert = true;
      made.push(sib);
    }
  }
  return () => made.splice(0).forEach((el) => { el.inert = false; });
}
const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

// The agent drawer, opened with a shared-element View Transition from the clicked row's mark and
// name ([data-vt="mark"], [data-vt="name"]) to the drawer's own; a plain fade without View
// Transitions or with reduced motion. render(name) fills the drawer synchronously.
// It is modal: while open, the page behind it is inert and Tab cycles inside the panel; Escape closes it and
// focus returns to the element that opened it. Every open starts at the drawer's header, so a drawer read
// to the bottom for one agent never opens mid-content for the next (and the morph always lands on the header).
export function createDrawer({ backdrop, panel, openClass = "open", closeButtons = [], render, afterOpen = () => {}, onClose = () => {} }) {
  let current = null, source = null, busy = Promise.resolve(), release = () => {};
  const isOpen = () => backdrop.classList.contains(openClass);
  const show = () => { backdrop.classList.add(openClass); release(); release = inertOutside(backdrop); };
  const hide = () => { backdrop.classList.remove(openClass); release(); release = () => {}; };
  const toTop = () => { for (const el of [backdrop, panel, ...panel.querySelectorAll("*")]) if (el.scrollTop) el.scrollTop = 0; };
  const run = (fn) => (busy = busy.then(fn, fn));
  function open(name, sourceEl) {
    return run(async () => {
      if (current === name && isOpen()) return;
      const was = current;
      current = name;
      source = sourceEl ?? null;
      if (was && isOpen()) { render(name); toTop(); afterOpen(name); return; }
      const from = vtParts(source);
      if (canVT() && from.length) {
        nameParts(from, true);
        panel.style.viewTransitionName = "vm-drawer";
        backdrop.style.viewTransitionName = "vm-backdrop";
        const vt = document.startViewTransition(() => {
          nameParts(from, false);
          show();
          render(name);
          toTop();
          nameParts(vtParts(panel), true);
        });
        vt.updateCallbackDone.then(() => afterOpen(name, vt), () => {});
        await vt.finished.catch(() => {});
        nameParts(vtParts(panel), false);
        panel.style.viewTransitionName = backdrop.style.viewTransitionName = "";
      } else {
        show();
        render(name);
        toTop();
        afterOpen(name, null);
        backdrop.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200, easing: "ease-out" });
        if (!reducedMotion()) panel.animate([{ transform: "translateX(24px)" }, { transform: "none" }], { duration: 260, easing: EASE_OUT });
      }
      toTop();
      panel.querySelector("[data-drawer-focus]")?.focus({ preventScroll: true });
    });
  }
  function close() {
    return run(async () => {
      if (!isOpen()) return;
      const to = vtParts(source).filter((e) => e.isConnected);
      const was = current;
      current = null;
      if (canVT() && to.length) {
        nameParts(vtParts(panel), true);
        panel.style.viewTransitionName = "vm-drawer";
        backdrop.style.viewTransitionName = "vm-backdrop";
        const vt = document.startViewTransition(() => {
          nameParts(vtParts(panel), false);
          hide();
          panel.style.viewTransitionName = backdrop.style.viewTransitionName = "";
          nameParts(to, true);
        });
        await vt.finished.catch(() => {});
        nameParts(to, false);
      } else {
        const fade = backdrop.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 150, easing: "ease-in", fill: "forwards" });
        await fade.finished.catch(() => {});
        hide();
        fade.cancel();
      }
      onClose(was);
      source?.focus?.({ preventScroll: true });
    });
  }
  // Tab and Shift+Tab wrap inside the panel; a page that already handled the key is left alone.
  function trap(e) {
    if (e.key !== "Tab" || e.defaultPrevented || !isOpen()) return;
    const f = [...panel.querySelectorAll(FOCUSABLE)].filter((x) => x.getClientRects().length && getComputedStyle(x).visibility !== "hidden");
    if (!f.length) { e.preventDefault(); return; }
    const first = f[0], last = f[f.length - 1], at = document.activeElement;
    if (e.shiftKey && (at === first || !panel.contains(at))) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && (at === last || !panel.contains(at))) { e.preventDefault(); first.focus(); }
  }
  closeButtons.forEach((b) => b?.addEventListener("click", () => close()));
  backdrop.addEventListener("click", (e) => { if (e.target === backdrop) close(); });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && isOpen()) close();
    else trap(e);
  });
  return { open, close, get current() { return current; } };
}

let drawerInstance = null;
export const registerDrawer = (d) => { drawerInstance = d; return d; };
// Opens the registered agent drawer for name, morphing from sourceEl's mark and name.
export const openAgent = (name, sourceEl) => drawerInstance?.open(name, sourceEl);
export const closeAgent = () => drawerInstance?.close();

/* ─────────────────────── Small DOM helpers ─────────────────────── */

export const $ = (sel, root = hasDOM ? document : null) => root.querySelector(sel);
export const $$ = (sel, root = hasDOM ? document : null) => [...root.querySelectorAll(sel)];
export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v == null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k === "style" && typeof v === "object") Object.assign(el.style, v);
    else if (k === "text") el.textContent = v;
    else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? "" : String(v));
  }
  for (const c of children.flat()) if (c != null && c !== false) el.append(c instanceof Node ? c : String(c));
  return el;
}
