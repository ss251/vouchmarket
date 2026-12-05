// VouchMarket · Circuit direction. Every motion on this page encodes a real event from the public API:
// a packet is a real trade (its size is its notional against the charter's automatic limit), a bounce
// is a real refusal with its revert, the delisting route is momentum's real liquidation and payout,
// and digit rolls and bar springs move between two real values.
import {
  API, SITE, get, connectStream, numberMorph, swapText, springScaleX, flip, PausableTimer, motionPref,
  EASE_OUT, EASE_IN_OUT, EASE_IN,
} from "/motion/circuit/live.js";
import { dedupeFills } from "/motion/lib/records.js";

const $ = (id) => document.getElementById(id);
const SVGNS = "http://www.w3.org/2000/svg";
const reduced = () => motionPref.reduced;
const COLOR = { lime: "#b7ff50", red: "#d77b7c", muted: "#857984", dim: "#493d48" };

// ── Formatting: decimal strings from the API, shown the way Juice's copy shows them ──
const num = (x) => (x === null || x === undefined || x === "" ? NaN : Number(x));
const fixed = (x, dp) => num(x).toFixed(dp);
const formats = {};
const money = (x, dp = 2) => {
  formats[dp] = formats[dp] || new Intl.NumberFormat("en-US", { minimumFractionDigits: dp, maximumFractionDigits: dp });
  return formats[dp].format(num(x));
};
const usdTrim = (x) => {
  const v = Math.round(num(x) * 100) / 100;
  return Number.isInteger(v) ? money(v, 0) : money(v, 2);
};
const signedPct = (p) => (p > 0 ? "+" : "") + Number(p).toFixed(2) + "%";
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const labelOf = (name) => String(name || "").replace(/\.vouchmarket\.eth$/i, "");
const plural = (n, one, many) => n + " " + (n === 1 ? one : many);
const ms = (iso) => Date.parse(iso);
const byTimeDesc = (a, b) => ms(b.time) - ms(a.time);
const byTimeAsc = (a, b) => ms(a.time) - ms(b.time);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

const MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
const istFormat = new Intl.DateTimeFormat("en-US", {
  timeZone: "Asia/Kolkata", year: "numeric", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});
function ist(iso) {
  const p = {};
  for (const part of istFormat.formatToParts(new Date(iso))) p[part.type] = part.value;
  return { day: String(Number(p.day)), mon: MONTHS[Number(p.month) - 1], year: p.year, hm: p.hour + ":" + p.minute };
}
const istDate = (iso) => { const t = ist(iso); return t.day + " " + t.mon + " " + t.year; };
const istTime = (iso) => ist(iso).hm + " IST";
const istBodyDate = (iso) => { const t = ist(iso); return t.day + " " + t.mon[0] + t.mon.slice(1).toLowerCase() + " " + t.year; };

// A revert, said so a reader can tell what was converted: the error name as the chain returned it, then its
// arguments in plain units after a "·" (OverTradeLimit(1500000000, 1000000000) reads
// "OverTradeLimit · 1,500 > 1,000 USDC"). Shapes this page doesn't know are shown verbatim.
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const shortAddr = (a) => a.slice(0, 6) + "…" + a.slice(-4);
const usdcUnits = (a) => {
  const s = a.padStart(7, "0");
  return { whole: s.slice(0, -6), frac: s.slice(-6) };
};
function usdcPair(a, b) {
  const shown = (x, dp) => {
    const { whole, frac } = usdcUnits(x);
    const f = frac.slice(0, dp).padEnd(dp, "0");
    return Number(whole).toLocaleString("en-US") + (dp && /[1-9]/.test(f) ? "." + f : "");
  };
  for (const dp of [0, 2, 6]) {
    const sa = shown(a, dp), sb = shown(b, dp);
    if (sa !== sb || dp === 6) return [sa, sb];
  }
}
function formatRevert(revert, code) {
  const raw = String(revert || "").trim();
  const m = /^([A-Za-z0-9_]+)\((.*)\)$/.exec(raw);
  if (!m) return raw;
  const args = m[2].trim() ? m[2].split(",").map((a) => a.trim()) : [];
  if (!args.length) return m[1];
  if (args.every((a) => ADDRESS.test(a))) return m[1] + " · " + args.map(shortAddr).join(", ");
  if (code === "over_limit" && args.length === 2 && args.every((a) => /^\d+$/.test(a)) && BigInt(args[0]) > BigInt(args[1])) {
    const [amount, limit] = usdcPair(args[0], args[1]);
    return m[1] + " · " + amount + " > " + limit + " USDC";
  }
  return raw;
}

const MARKS = {
  "ai-bull": ["ai-bull.jpg", "illustration: dark charcoal square with soft lime glow, fine concentric lime orbital rings, and a pale lime bull head silhouette at the centre"],
  "momentum-v2": ["momentum-v2.jpg", "illustration: dark square with soft lime glow, sweeping lime momentum curve rising to upper right with a small node dot, and fine concentric lime rings"],
  fedwatch: ["fedwatch.jpg", "illustration: dark square with soft lime glow, central pale lime dial ring with upward curved arrow, framed by fine concentric lime rings"],
  momentum: ["momentum.jpg", "momentum delisted mark"],
};
const markSrc = (a) => (MARKS[a.label] ? "/motion/circuit/img/" + MARKS[a.label][0] : API + "/agents/" + encodeURIComponent(a.name) + "/avatar.svg");
const markAlt = (a) => (MARKS[a.label] ? MARKS[a.label][1] : a.label + " agent mark");

// ── State: the API's objects, kept as the API sent them ──
const state = {
  agents: new Map(),
  closed: [],
  closedAsOf: null,
  trades: new Map(),
  charters: new Map(),
  ipos: [],
  seenTrades: new Map(),
  delistSeen: new Map(),
  delistEvents: new Map(),
};
const agentByLabel = (label) => [...state.agents.values()].find((a) => a.label === label);

function allTrades() {
  const out = [];
  for (const [name, list] of state.trades) for (const t of list) out.push(t.agent ? t : { ...t, agent: name });
  return out;
}

function upsertTrade(t) {
  const list = state.trades.get(t.agent) || [];
  const i = list.findIndex((x) => x.id === t.id && x.path === t.path);
  if (i >= 0) list[i] = t;
  else list.unshift(t);
  list.sort(byTimeDesc);
  state.trades.set(t.agent, dedupeFills(list));
}

const isFill = (t) => t.status === "filled" || t.status === "approved";
function liquidationTxs() {
  const set = new Set();
  for (const t of allTrades()) if (t.path === "liquidation" && t.tx) set.add(t.tx.hash);
  return set;
}
function settledFills() {
  const liq = liquidationTxs();
  const seen = new Set();
  return allTrades()
    .filter((t) => isFill(t) && t.path !== "liquidation" && !(t.tx && liq.has(t.tx.hash)))
    .filter((t) => (seen.has(t.id) ? false : (seen.add(t.id), true)))
    .sort(byTimeDesc);
}
function refusedTrades() {
  const seen = new Set();
  return allTrades()
    .filter((t) => t.status === "refused" && t.refusal)
    .filter((t) => (seen.has(t.id) ? false : (seen.add(t.id), true)))
    .sort(byTimeDesc);
}

const limitFor = (agent) => {
  const c = state.charters.get(agent);
  return c ? num(c.autoLimitUsd) : NaN;
};
// ════════════════════════════════════════════════════════════════════════════
// LIVING CIRCUIT
// ════════════════════════════════════════════════════════════════════════════
const C = {
  panel: $("circuitPanel"),
  svg: $("circuitSvg"),
  lit: $("circuitLit"),
  packets: $("circuitPackets"),
  wire: { poolGate: $("wirePoolToGate"), gateStocks: $("wireGateToStocks"), gateHolders: $("wireGateToHolders"), close: $("wireCloseCircuit") },
  node: { pool: $("nodePool"), gate: $("nodeGate"), stocks: $("nodeStocks"), holders: $("nodeHolders") },
  flash: { pool: $("poolFlash"), gate: $("gateFlash"), stocks: $("stocksFlash"), holders: $("holdersFlash") },
  sub: { pool: $("poolSub"), gate: $("gateSub"), stocks: $("stocksSub"), holders: $("holdersSub") },
  gateGroup: $("gateGroup"),
  scan: $("gateScan"),
  readout: $("circuitReadout"),
  tag: $("circuitTag"),
};
let circuitVisible = true;
const animateCircuit = () => !reduced() && circuitVisible && !document.hidden;

// Points on the wires (viewBox units). Packets travel under the nodes, so a box hides what is inside it.
const P = {
  poolIn: [104, 50], gateL: [201, 50], gateR: [299, 50], stocksIn: [396, 50],
  gateC: [250, 50], gateBottom: [250, 84], holdersIn: [250, 122], holdersL: [181, 144], busEnd: [106, 144], busStart: [390, 144],
};

// One screen pixel in viewBox units, so a packet keeps its size in pixels at every width.
let unit = 1;
function measureUnit() {
  const w = C.svg.getBoundingClientRect().width;
  if (w > 0) unit = 500 / w;
}

function wire(el, mode) {
  el.classList.remove("on", "rev", "red", "revert");
  if (!mode) return;
  el.classList.add("on");
  if (mode !== "fwd") el.classList.add(mode);
}
const wires = (spec) => { for (const k of Object.keys(C.wire)) wire(C.wire[k], spec[k] || null); };
function setNode(el, tone) {
  el.classList.toggle("active-lime", tone === "lime");
  el.classList.toggle("active-red", tone === "red");
}
const nodes = (spec) => { for (const k of Object.keys(C.node)) setNode(C.node[k], spec[k] || null); };
function sub(el, text, color) {
  if (text !== undefined && text !== null && el.textContent !== text) el.textContent = text;
  if (color) el.setAttribute("fill", color);
}
function tintSub(el, color, hold = 800) {
  el.setAttribute("fill", color);
  clearTimeout(el._tint);
  el._tint = setTimeout(() => el.setAttribute("fill", COLOR.muted), hold);
}
// A stock trade moves the treasury's USDC, never the share pool's, so the first node names whose treasury acted.
const nodeLabel = (s) => (s.length > 14 ? s.slice(0, 13) + "…" : s);
function resetSubs(halted, agent) {
  sub(C.sub.pool, halted ? "HALTED" : agent ? nodeLabel(agent) : "ONE PER AGENT", halted ? COLOR.red : COLOR.muted);
  sub(C.sub.gate, "ON-CHAIN", COLOR.lime);
  sub(C.sub.holders, "NAV FLOOR CIRCUIT", COLOR.muted);
}
// The gate names the error the chain reverted with, when it fits the box; the readout carries the rest.
const revertName = (revert) => {
  const m = /^([A-Za-z0-9_]+)/.exec(String(revert || "").trim());
  return m && m[1].length <= 17 ? m[1] : "REVERTED";
};

function flashNode(key, tone, { peak = 1, duration = 420 } = {}) {
  const el = C.flash[key];
  el.classList.toggle("red", tone === "red");
  el.animate([{ opacity: 0 }, { opacity: peak, offset: 0.25 }, { opacity: 0 }], {
    duration: reduced() ? Math.min(duration, 200) : duration,
    easing: "ease-out",
  });
}

// The charter check: a scan line sweeps the gate while a packet passes through it.
function scanGate(tone, dir, duration) {
  if (!animateCircuit()) return;
  C.scan.style.fill = tone === "red" ? COLOR.red : COLOR.lime;
  const [a, b] = dir > 0 ? [0, 108] : [108, 0];
  C.scan.animate([
    { transform: "translateX(" + a + "px)", opacity: 0 },
    { opacity: 0.9, offset: 0.15 },
    { opacity: 0.9, offset: 0.85 },
    { transform: "translateX(" + b + "px)", opacity: 0 },
  ], { duration, easing: "linear" });
}

// A refusal jolts the gate: a damped shake of about 3 units, under 400 ms.
function shakeGate() {
  if (!animateCircuit()) return;
  C.gateGroup.animate([
    { transform: "translateX(0)" }, { transform: "translateX(-3px)" }, { transform: "translateX(2.4px)" },
    { transform: "translateX(-1.5px)" }, { transform: "translateX(0.7px)" }, { transform: "translateX(0)" },
  ], { duration: 360, easing: "ease-out" });
}

// Arrival: the outline of the receiving node rings outward once.
function ripple(key, tone) {
  if (!animateCircuit()) return;
  const box = C.node[key];
  const r = document.createElementNS(SVGNS, "rect");
  r.setAttribute("class", "ripple");
  for (const a of ["x", "y", "width", "height"]) r.setAttribute(a, box.getAttribute(a));
  r.setAttribute("fill", "none");
  r.setAttribute("stroke", tone === "red" ? COLOR.red : COLOR.lime);
  r.setAttribute("stroke-width", "1.2");
  r.setAttribute("vector-effect", "non-scaling-stroke");
  r.style.transformBox = "fill-box";
  r.style.transformOrigin = "center";
  box.parentNode.insertBefore(r, box);
  const sx = 1 + 16 / Number(box.getAttribute("width"));
  const sy = 1 + 16 / Number(box.getAttribute("height"));
  r.animate([{ transform: "scale(1)", opacity: 0.85 }, { transform: "scale(" + sx + ", " + sy + ")", opacity: 0 }], { duration: 560, easing: EASE_OUT })
    .finished.then(() => r.remove(), () => r.remove());
}

// Impact: a ring opens where a refused packet meets the gate.
function impactRing(at, size) {
  if (!animateCircuit()) return;
  const c = document.createElementNS(SVGNS, "circle");
  c.setAttribute("class", "impact");
  c.setAttribute("cx", at[0]);
  c.setAttribute("cy", at[1]);
  c.setAttribute("r", (size * 0.75).toFixed(2));
  c.style.transformBox = "fill-box";
  c.style.transformOrigin = "center";
  C.packets.append(c);
  c.animate([{ transform: "scale(0.6)", opacity: 0.95 }, { transform: "scale(2.4)", opacity: 0 }], { duration: 640, easing: EASE_OUT })
    .finished.then(() => c.remove(), () => c.remove());
}

function abortError() {
  return new DOMException("Aborted", "AbortError");
}
function wait(t, signal) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) return reject(abortError());
    const id = setTimeout(resolve, t);
    if (signal) signal.addEventListener("abort", () => { clearTimeout(id); reject(abortError()); }, { once: true });
  });
}

// A packet is one real trade or payment. Its core is 12 px on screen, growing to 18 px as the amount
// reaches one and a half times the agent's automatic charter limit; its glow brightens the same way.
const weightFor = (amount, limit) => {
  const n = num(amount);
  if (!Number.isFinite(n) || !Number.isFinite(limit) || limit <= 0) return 0.6;
  return clamp(Math.sqrt(n / limit), 0, 1.5);
};
function packet(tone, weight) {
  measureUnit();
  const T = tone === "red" ? "Red" : "Lime";
  const core = (12 + 4 * weight) * unit;
  const half = core / 2;
  const tail = core * 1.9;
  const f = (v) => v.toFixed(2);
  const g = document.createElementNS(SVGNS, "g");
  g.setAttribute("class", "pk");
  g.innerHTML =
    '<g class="pk-rot">' +
    '<g class="pk-tail">' +
    '<rect x="' + f(-tail * 0.9) + '" y="' + f(-core * 0.55) + '" width="' + f(tail * 0.9) + '" height="' + f(core * 1.1) + '" fill="url(#pkTrail' + T + ')" opacity="0.28"/>' +
    '<path d="M' + f(-tail) + " 0 L0 " + f(-core * 0.3) + " L0 " + f(core * 0.3) + 'Z" fill="url(#pkTrail' + T + ')"/>' +
    "</g>" +
    '<circle class="pk-glow" r="' + f(core * (1 + 0.25 * weight)) + '" fill="url(#pkGlow' + T + ')" opacity="' + f(Math.min(1, 0.6 + 0.25 * weight)) + '"/>' +
    '<rect class="pk-core" x="' + f(-half) + '" y="' + f(-half) + '" width="' + f(core) + '" height="' + f(core) + '" rx="' + f(1.5 * unit) + '" fill="' + (tone === "red" ? COLOR.red : COLOR.lime) + '"/>' +
    "</g>";
  C.packets.append(g);
  const core_ = g.querySelector(".pk-core");
  core_.style.transformBox = "fill-box";
  core_.style.transformOrigin = "center";
  return {
    g,
    half,
    rot: g.firstChild,
    tail: g.querySelector(".pk-tail"),
    core: core_,
    retone(t) {
      const TT = t === "red" ? "Red" : "Lime";
      for (const el of g.querySelectorAll(".pk-tail > *")) el.setAttribute("fill", "url(#pkTrail" + TT + ")");
      g.querySelector(".pk-glow").setAttribute("fill", "url(#pkGlow" + TT + ")");
      core_.setAttribute("fill", t === "red" ? COLOR.red : COLOR.lime);
    },
  };
}

// The wire a packet travels lights along its length behind it. A lit span runs exactly from the
// packet's start to its end, so a scale from its start keeps the lit front under the packet.
function litWire(from, to, tone) {
  measureUnit();
  const key = from.join(",") + ">" + to.join(",");
  for (const old of C.lit.querySelectorAll('[data-span="' + key + '"]')) old.remove();
  const flat = from[1] === to[1];
  const len = flat ? Math.abs(to[0] - from[0]) : Math.abs(to[1] - from[1]);
  const x0 = Math.min(from[0], to[0]);
  const y0 = Math.min(from[1], to[1]);
  const f = (v) => v.toFixed(2);
  const bar = (thick, cls) => flat
    ? '<rect class="' + cls + '" x="' + f(x0) + '" y="' + f(from[1] - thick / 2) + '" width="' + f(len) + '" height="' + f(thick) + '"/>'
    : '<rect class="' + cls + '" x="' + f(from[0] - thick / 2) + '" y="' + f(y0) + '" width="' + f(thick) + '" height="' + f(len) + '"/>';
  const g = document.createElementNS(SVGNS, "g");
  g.setAttribute("class", "lit" + (tone === "red" ? " red" : ""));
  g.dataset.span = key;
  g.innerHTML = bar(8 * unit, "lit-glow") + bar(2 * unit, "lit-core");
  g.style.transformBox = "fill-box";
  g.style.transformOrigin = flat ? (to[0] >= from[0] ? "left center" : "right center") : (to[1] >= from[1] ? "center top" : "center bottom");
  C.lit.append(g);
  return { g, axis: flat ? "X" : "Y" };
}
const retoneLit = (lit, tone) => lit.g.classList.toggle("red", tone === "red");
// After the trip the lit route stays, dimmer, for as long as the beat holds.
function dimLit(...lits) {
  for (const l of lits) {
    l.g.animate([{ opacity: 1 }, { opacity: 0.45 }], { duration: 700, easing: "ease-out", fill: "forwards" });
  }
}
// Without movement (reduced motion, or the circuit out of view) the route shows lit at once.
function staticLit(segments) {
  for (const [from, to, tone] of segments) {
    const l = litWire(from, to, tone);
    l.g.style.opacity = "0.6";
    if (circuitVisible && !document.hidden) l.g.animate([{ opacity: 0 }, { opacity: 0.6 }], { duration: 160, easing: "ease-out" });
  }
}

// An interrupted scene stops where it is: its animations cancel and nothing after its awaits runs.
function settle(anims, signal) {
  if (signal) signal.addEventListener("abort", () => anims.forEach((a) => a.cancel()), { once: true });
  return Promise.all(anims.map((a) => a.finished)).then(() => {
    if (signal && signal.aborted) throw abortError();
  });
}

// One leg of a trip: the packet moves, the wire it travels lights behind it (or, for a revert, goes dark
// behind it as the packet returns), and that wire's flow dashes march only while the packet moves.
async function leg(p, from, to, { duration, easing, rotate, wire: key, lit, retract = false, signal }) {
  if (signal && signal.aborted) throw abortError();
  const anims = [];
  if (p) {
    if (rotate !== undefined) p.rot.setAttribute("transform", "rotate(" + rotate + ")");
    p.g.style.transform = "translate(" + to[0] + "px, " + to[1] + "px)";
    anims.push(p.g.animate(
      [{ transform: "translate(" + from[0] + "px, " + from[1] + "px)" }, { transform: "translate(" + to[0] + "px, " + to[1] + "px)" }],
      { duration, easing },
    ));
  }
  if (lit) {
    const s = (v) => "scale" + lit.axis + "(" + v + ")";
    if (retract) lit.g.style.transform = s(0);
    anims.push(lit.g.animate(retract ? [{ transform: s(1) }, { transform: s(0) }] : [{ transform: s(0) }, { transform: s(1) }], { duration, easing }));
  }
  const el = key ? C.wire[key] : null;
  if (el) el.classList.add("flowing");
  try {
    await settle(anims, signal);
  } finally {
    if (el) el.classList.remove("flowing");
  }
}
const fadeOut = (p, duration) => p.g.animate([{ opacity: 1 }, { opacity: 1, offset: 0.6 }, { opacity: 0 }], { duration, fill: "forwards" }).finished;
const showTail = (p, on) => p.tail.animate([{ opacity: on ? 0 : 1 }, { opacity: on ? 1 : 0 }], { duration: 180, easing: "ease-out", fill: "forwards" });

function clearPackets() {
  for (const el of [...C.packets.children]) el.remove();
  C.lit.replaceChildren();
  for (const el of Object.values(C.wire)) el.classList.remove("flowing");
}

// ── Choreography per real event kind: each trip takes two to three seconds ──
async function fxFill(b, signal) {
  const buy = b.side !== "sell";
  wires(buy ? { poolGate: "fwd", gateStocks: "fwd" } : { poolGate: "rev", gateStocks: "rev" });
  nodes({ pool: "lime", gate: "lime", stocks: "lime" });
  resetSubs(false, b.agent);
  sub(C.sub.stocks, b.symbol, COLOR.muted);
  const [start, gIn, gOut, end] = buy ? [P.poolIn, P.gateL, P.gateR, P.stocksIn] : [P.stocksIn, P.gateR, P.gateL, P.poolIn];
  const [w1, w2] = buy ? ["poolGate", "gateStocks"] : ["gateStocks", "poolGate"];
  const arrive = buy ? "stocks" : "pool";
  if (!animateCircuit()) {
    staticLit([[start, gIn, "lime"], [gOut, end, "lime"]]);
    flashNode(arrive, "lime", { duration: 200 });
    return;
  }
  const rot = buy ? 0 : 180;
  const p = packet("lime", weightFor(b.notional, b.limit));
  const l1 = litWire(start, gIn, "lime");
  let l2 = null;
  try {
    await leg(p, start, gIn, { duration: 640, easing: EASE_IN_OUT, rotate: rot, wire: w1, lit: l1, signal });
    scanGate("lime", buy ? 1 : -1, 420);
    flashNode("gate", "lime", { peak: 0.8, duration: 420 });
    await leg(p, gIn, gOut, { duration: 420, easing: "linear", signal });
    l2 = litWire(gOut, end, "lime");
    await leg(p, gOut, end, { duration: 600, easing: EASE_OUT, wire: w2, lit: l2, signal });
    ripple(arrive, "lime");
    flashNode(arrive, "lime", { peak: 0.7, duration: 480 });
    if (buy) tintSub(C.sub.stocks, COLOR.lime, 1400);
    dimLit(l1, l2);
  } finally {
    p.g.remove();
  }
}

// A refused trade stops dead at the gate. The gate names the revert, the packet holds there, then goes
// back where it came from while its wire goes dark behind it: the chain undid the call.
async function fxRefuse(b, signal) {
  const buy = b.side !== "sell";
  const key = buy ? "poolGate" : "gateStocks";
  wires(buy ? { poolGate: "fwd" } : { gateStocks: "rev" });
  // A halted treasury's gate is already shut when the trade reaches it.
  const gate = b.halted ? "red" : "lime";
  nodes(buy ? { pool: b.halted ? "red" : "lime", gate } : { stocks: "lime", gate, pool: b.halted ? "red" : null });
  resetSubs(b.halted, b.agent);
  if (b.halted) sub(C.sub.gate, "HALTED", COLOR.red);
  sub(C.sub.stocks, b.symbol || "", buy ? COLOR.dim : COLOR.muted);
  const impact = () => {
    setNode(C.node.gate, "red");
    sub(C.sub.gate, b.gateText || revertName(b.revert), COLOR.red);
    flashNode("gate", "red", { peak: 1, duration: 520 });
    shakeGate();
    wire(C.wire[key], buy ? "revert" : "red");
  };
  const start = buy ? P.poolIn : P.stocksIn;
  if (!animateCircuit()) {
    impact();
    staticLit([[start, buy ? [195, 50] : [305, 50], "red"]]);
    return;
  }
  const weight = weightFor(b.notional, b.limit);
  const p = packet("lime", weight);
  // The impact squash never takes the core under 12 px across.
  const sx = Math.min(1, 12.4 / (12 + 4 * weight));
  const hold = Math.max(sx, 0.9);
  const hit = buy ? [195 - p.half - 0.6, 50] : [305 + p.half + 0.6, 50];
  const lit = litWire(start, hit, "lime");
  try {
    await leg(p, start, hit, { duration: 700, easing: EASE_IN, rotate: buy ? 0 : 180, wire: key, lit, signal });
    impact();
    p.retone("red");
    retoneLit(lit, "red");
    showTail(p, false);
    impactRing(buy ? [195, 50] : [305, 50], p.half * 2);
    p.core.animate([{ transform: "scale(1, 1)" }, { transform: "scale(" + sx.toFixed(3) + ", 1.3)", offset: 0.3 }, { transform: "scale(" + hold.toFixed(3) + ", 1.1)" }], { duration: 280, easing: "ease-out", fill: "forwards" });
    await wait(900, signal);
    p.core.animate([{ transform: "scale(" + hold.toFixed(3) + ", 1.1)" }, { transform: "scale(1, 1)" }], { duration: 200, easing: "ease-out", fill: "forwards" });
    p.rot.setAttribute("transform", "rotate(" + (buy ? 180 : 0) + ")");
    showTail(p, true);
    await leg(p, hit, start, { duration: 600, easing: EASE_IN_OUT, wire: key, lit, retract: true, signal });
    await fadeOut(p, 260);
  } finally {
    p.g.remove();
    lit.g.remove();
  }
}

async function fxHeld(b, signal) {
  const buy = b.side !== "sell";
  const key = buy ? "poolGate" : "gateStocks";
  wires(buy ? { poolGate: "fwd" } : { gateStocks: "rev" });
  nodes(buy ? { pool: "lime", gate: "lime" } : { stocks: "lime", gate: "lime" });
  resetSubs(false, b.agent);
  sub(C.sub.gate, "HELD", COLOR.muted);
  sub(C.sub.stocks, b.symbol || "", COLOR.muted);
  const start = buy ? P.poolIn : P.stocksIn;
  if (!animateCircuit()) {
    staticLit([[start, buy ? [195, 50] : [305, 50], "lime"]]);
    return;
  }
  const p = packet("lime", weightFor(b.notional, b.limit));
  const stop = buy ? [195 - p.half - 1.5, 50] : [305 + p.half + 1.5, 50];
  const lit = litWire(start, stop, "lime");
  try {
    await leg(p, start, stop, { duration: 700, easing: EASE_OUT, rotate: buy ? 0 : 180, wire: key, lit, signal });
    showTail(p, false);
    flashNode("gate", "lime", { peak: 0.6, duration: 600 });
    await wait(1100, signal);
    dimLit(lit);
    await fadeOut(p, 420);
  } finally {
    p.g.remove();
  }
}

// The halt: the floor breach trips the treasury, the charter's delisting rule sweeps the gate, and the gate shuts.
async function fxHalt(b, signal) {
  wires({});
  nodes({ pool: "red" });
  sub(C.sub.gate, "ON-CHAIN", COLOR.lime);
  sub(C.sub.pool, "HALTED", COLOR.red);
  sub(C.sub.holders, "NAV FLOOR CIRCUIT", COLOR.muted);
  if (b.symbol) sub(C.sub.stocks, b.symbol, COLOR.muted);
  const shut = () => {
    setNode(C.node.gate, "red");
    sub(C.sub.gate, "DELISTED", COLOR.red);
  };
  flashNode("pool", "red", { duration: 640 });
  if (!animateCircuit()) {
    shut();
    flashNode("gate", "red", { duration: 200 });
    return;
  }
  await wait(320, signal);
  scanGate("red", 1, 760);
  await wait(700, signal);
  shut();
  flashNode("gate", "red", { duration: 600 });
  shakeGate();
}

// The guardian's sale: the stocks' USDC goes back through the gate and down into the holders' contract.
async function fxLiquidate(b, signal) {
  nodes({ pool: "red", gate: "red", stocks: "red" });
  sub(C.sub.pool, "HALTED", COLOR.red);
  sub(C.sub.gate, "DELISTED", COLOR.red);
  if (b.symbol) sub(C.sub.stocks, b.symbol, COLOR.muted);
  wires({ gateStocks: "revert" });
  const arrive = () => {
    wires({ gateStocks: "revert", gateHolders: "red" });
    setNode(C.node.holders, "red");
  };
  if (!animateCircuit()) {
    arrive();
    staticLit([[P.stocksIn, P.gateR, "red"], [P.gateBottom, P.holdersIn, "red"]]);
    flashNode("holders", "red", { duration: 200 });
    return;
  }
  const p = packet("red", weightFor(b.notional, b.limit));
  const l1 = litWire(P.stocksIn, P.gateR, "red");
  let l2 = null;
  try {
    await leg(p, P.stocksIn, P.gateR, { duration: 680, easing: EASE_IN_OUT, rotate: 180, wire: "gateStocks", lit: l1, signal });
    scanGate("red", -1, 440);
    flashNode("gate", "red", { peak: 0.8, duration: 440 });
    await leg(p, P.gateR, P.gateC, { duration: 260, easing: "linear", rotate: 180, signal });
    wire(C.wire.gateHolders, "red");
    await leg(p, P.gateC, P.gateBottom, { duration: 180, easing: "linear", rotate: 90, signal });
    l2 = litWire(P.gateBottom, P.holdersIn, "red");
    await leg(p, P.gateBottom, P.holdersIn, { duration: 600, easing: EASE_OUT, wire: "gateHolders", lit: l2, signal });
    arrive();
    ripple("holders", "red");
    flashNode("holders", "red", { peak: 0.8 });
    dimLit(l1, l2);
  } finally {
    p.g.remove();
  }
}

// Holders paid: one packet leaves the holders' contract along the redemption bus per holder newly paid,
// and the node shows the running total the API reported at that payment.
async function fxRedeem(b, signal) {
  nodes({ pool: b.ensRemoved ? null : "red", gate: "red", holders: "red" });
  sub(C.sub.pool, b.ensRemoved ? "ENS REMOVED" : "HALTED", COLOR.red);
  sub(C.sub.gate, "DELISTED", COLOR.red);
  sub(C.sub.holders, b.holdersText, COLOR.red);
  wires({ gateHolders: "red", close: b.ensRemoved ? "red" : null });
  if (!animateCircuit()) {
    staticLit([[P.holdersL, P.busEnd, "red"]]);
    flashNode("holders", "red", { duration: 200 });
    return;
  }
  flashNode("holders", "red", { peak: 0.8, duration: 560 });
  const n = Math.min(b.count, 12);
  const runs = [];
  for (let i = 0; i < n; i++) {
    runs.push((async () => {
      await wait(120 + i * Math.min(260, 700 / Math.max(1, n - 1)), signal);
      const p = packet("red", b.weight);
      const lit = litWire(P.holdersL, P.busEnd, "red");
      try {
        await leg(p, P.holdersL, P.busEnd, { duration: 1100, easing: EASE_IN_OUT, rotate: 180, wire: "close", lit, signal });
        dimLit(lit);
        await fadeOut(p, 260);
      } finally {
        p.g.remove();
      }
    })());
  }
  await Promise.all(runs);
}

// The ENS name's removal: the agent's identity goes dark and the redemption bus lights end to end.
async function fxEns(b, signal) {
  nodes({ pool: "red", gate: "red", holders: "red" });
  sub(C.sub.pool, "ENS REMOVED", COLOR.red);
  sub(C.sub.gate, "DELISTED", COLOR.red);
  if (b.holdersText) sub(C.sub.holders, b.holdersText, COLOR.red);
  wires({ gateHolders: "red" });
  const closed = () => {
    wires({ gateHolders: "red", close: "red" });
    setNode(C.node.pool, null);
  };
  if (!animateCircuit()) {
    closed();
    staticLit([[P.busStart, P.busEnd, "red"]]);
    flashNode("pool", "red", { duration: 200 });
    return;
  }
  flashNode("pool", "red", { peak: 0.9, duration: 640 });
  const lit = litWire(P.busStart, P.busEnd, "red");
  C.wire.close.classList.add("on", "red");
  await leg(null, P.busStart, P.busEnd, { duration: 1200, easing: EASE_IN_OUT, wire: "close", lit, signal });
  closed();
  dimLit(lit);
}

async function fxNote() {}

const FX = { fill: fxFill, refuse: fxRefuse, treasury: fxRefuse, held: fxHeld, denied: fxRefuse, halt: fxHalt, liquidate: fxLiquidate, redeem: fxRedeem, ens: fxEns, note: fxNote };
// How long each beat holds: its trip, then time to read the readout before the next one.
const SLOT = { fill: 2800, refuse: 3000, treasury: 3000, held: 2800, denied: 3000, halt: 2800, liquidate: 2800, redeem: 2600, ens: 2600, note: 2400 };

// ── Beats: one real event each, with the readout copy Juice wrote, filled from the API ──
const LIMIT_CODES = new Set(["over_limit", "daily_limit", "weight_cap"]);
const ASSET_CODES = new Set(["asset_not_allowed", "not_allowed_target"]);
const stepFor = (code) => (LIMIT_CODES.has(code) ? "limit" : ASSET_CODES.has(code) ? "asset" : code === "agent_halted" ? "delist" : null);

function fillBeat(t) {
  const label = labelOf(t.agent);
  return {
    kind: "fill", key: "settled", time: t.time, agent: label, side: t.side, symbol: t.symbol, notional: t.notionalUsd, limit: limitFor(t.agent),
    tag: "SETTLED", tone: "lime",
    html: "<strong>" + esc(label) + "</strong> " + (t.side === "sell" ? "sold" : "bought") + " " + fixed(t.quantity, 4) + " " + esc(t.symbol) +
      " for " + usdTrim(t.notionalUsd) + " USDC at " + money(t.fillPriceUsd, 2) + ".",
  };
}

function refuseBeat(t) {
  const label = labelOf(t.agent);
  const r = t.refusal || {};
  return {
    kind: "refuse", key: stepFor(r.code), time: t.time, agent: label, side: t.side, symbol: t.symbol, notional: t.notionalUsd, limit: limitFor(t.agent),
    tag: "REVERTED", tone: "red", halted: r.code === "agent_halted", revert: r.revert,
    html: "<strong>" + esc(label) + "</strong> tried to " + esc(t.side) + " " + money(t.notionalUsd, 2) + " USDC of " + esc(t.symbol) +
      ". <strong>revert " + esc(formatRevert(r.revert, r.code)) + "</strong>",
  };
}

function heldBeat(t) {
  const label = labelOf(t.agent);
  return {
    kind: "held", key: null, time: t.time, agent: label, side: t.side, symbol: t.symbol, notional: t.notionalUsd, limit: limitFor(t.agent),
    tag: "HELD", tone: "",
    html: "<strong>" + esc(label) + "</strong> asked to " + esc(t.side) + " " + money(t.notionalUsd, 2) + " USDC of " + esc(t.symbol) +
      ", above its automatic limit. It waits for approval.",
  };
}

function deniedBeat(t) {
  const label = labelOf(t.agent);
  return {
    kind: "denied", key: null, time: t.time, agent: label, side: t.side, symbol: t.symbol, notional: t.notionalUsd, limit: limitFor(t.agent),
    tag: t.status === "expired" ? "EXPIRED" : "DENIED", tone: "red", gateText: t.status === "expired" ? "EXPIRED" : "DENIED",
    html: "<strong>" + esc(label) + "</strong>'s held trade to " + esc(t.side) + " " + money(t.notionalUsd, 2) + " USDC of " + esc(t.symbol) +
      " was " + (t.status === "expired" ? "not approved in time" : "denied") + ".",
  };
}

function treasuryBeat(r) {
  const label = labelOf(r.agent);
  const who = r.signerRole && r.signerRole !== "other" ? "its " + r.signerRole + "'s" : "a";
  return {
    kind: "treasury", key: null, time: r.time, agent: label, side: "buy", symbol: r.symbol || "", notional: null, limit: NaN,
    tag: "REVERTED", tone: "red", revert: r.refusal && r.refusal.revert,
    html: "<strong>" + esc(label) + "</strong>'s treasury refused " + who + " " + esc(r.call) + " call. <strong>revert " +
      esc(formatRevert(r.refusal && r.refusal.revert, r.refusal && r.refusal.code)) + "</strong>",
  };
}

function liquidateBeat(t, agentName) {
  const name = agentName || t.agent;
  return {
    kind: "liquidate", key: "delist", time: t.time, symbol: t.symbol, notional: t.notionalUsd, limit: limitFor(name),
    tag: "LIQUIDATED", tone: "red",
    html: "<strong>" + esc(labelOf(name)) + "</strong>'s guardian sold " + fixed(t.quantity, 4) + " " + esc(t.symbol) + " for " +
      usdTrim(t.notionalUsd) + " USDC at " + money(t.fillPriceUsd, 2) + ".",
  };
}

function haltBeat(a, d) {
  return {
    kind: "halt", key: "delist", time: d.triggeredAt, tag: "HALTED", tone: "red", symbol: null,
    html: "<strong>" + esc(a.label) + "</strong>: " + esc(d.message || "its charter's delisting rule fired."),
  };
}

// Holders paid: one beat per payment the API's delisting events recorded, at that event's time, with the
// running total it reported then. The total only ever steps between those real values.
function redeemBeat(a, d, count, time, paidBefore, ensRemoved) {
  const r = d.redemption;
  const holders = plural(r.holdersPaid, "holder", "holders");
  return {
    kind: "redeem", key: "delist", time, count, tag: "HOLDERS PAID", tone: "red", ensRemoved,
    weight: weightFor((num(r.paidUsd) - num(paidBefore)) / Math.max(1, count), limitFor(a.name)),
    holdersText: holders.toUpperCase() + " · " + money(r.paidUsd),
    html: "<strong>" + esc(a.label) + "</strong>: " + holders + " paid so far, <strong>" + money(r.paidUsd) + " USDC</strong> at " +
      fixed(r.payoutPerShareUsd, 4) + " a share.",
  };
}

function ensBeat(a, d) {
  const r = d.redemption;
  return {
    kind: "ens", key: "delist", time: d.nameRemovedAt, tag: "ENS REMOVED", tone: "red",
    holdersText: r && r.holdersPaid > 0 ? plural(r.holdersPaid, "holder", "holders").toUpperCase() + " · " + money(r.paidUsd) : "",
    html: "<strong>" + esc(a.label) + "</strong>'s ENS name was removed" + (d.replacement ? "; " + esc(labelOf(d.replacement)) + " replaced it." : "."),
  };
}

// What changed between two snapshots of a delisting, as beats: a payment (holdersPaid grew) and the
// name's removal. Used for the replay, folded over the API's delisting events, and for live events.
function payoutBeats(a, prev, d, time) {
  const beats = [];
  const before = prev && prev.redemption ? prev.redemption : null;
  const paidBefore = before ? before.holdersPaid : 0;
  const removed = Boolean(prev && prev.nameRemovedAt);
  if (d.redemption && d.redemption.holdersPaid > paidBefore) {
    beats.push(redeemBeat(a, d, d.redemption.holdersPaid - paidBefore, time, before ? before.paidUsd : 0, removed));
  }
  if (d.nameRemovedAt && !removed) beats.push(ensBeat(a, d));
  return beats;
}

function sceneOf(beats, key) {
  return { key, tone: beats.some((b) => b.tone === "red") ? "red" : "lime", beats };
}

// The delisting, as it happened: the floor breach halts the pool, the halt refuses the agent's next
// trade, the guardian liquidates into the holders' contract, and then, each at the time the API's
// delisting events recorded it, every payment to holders and the removal of the ENS name.
function delistScene(a) {
  const d = a.delisting;
  if (!d) return null;
  const trades = state.trades.get(a.name) || [];
  const beats = [haltBeat(a, d)];
  const settledAt = d.liquidation && d.liquidation.settledAt ? ms(d.liquidation.settledAt) : Infinity;
  const haltRefusal = trades
    .filter((t) => t.status === "refused" && t.refusal && t.refusal.code === "agent_halted" && ms(t.time) >= ms(d.triggeredAt) && ms(t.time) <= settledAt)
    .sort(byTimeAsc)[0];
  if (haltRefusal) beats.push(refuseBeat({ ...haltRefusal, agent: a.name }));
  const liq = trades.filter((t) => t.path === "liquidation" && isFill(t)).sort(byTimeAsc);
  liq.forEach((t) => beats.push(liquidateBeat(t, a.name)));
  const events = state.delistEvents.get(a.name) || [];
  let prev = null;
  for (const ev of events) {
    beats.push(...payoutBeats(a, prev, ev.data, ev.time));
    prev = ev.data;
  }
  // Without the events there is no time for any single payment, so only the name's removal is told.
  if (!events.length && d.nameRemovedAt) beats.push(ensBeat(a, d));
  beats.sort(byTimeAsc);
  return { key: "delist", tone: "red", beats };
}

// ── Readout, label and step buttons ──
let readoutFloor = null;

function reserveReadout(beats, { grow } = {}) {
  const box = C.readout;
  if (readoutFloor === null || !grow) {
    box.style.removeProperty("--readout-min");
    readoutFloor = parseFloat(getComputedStyle(box).minHeight) || 0;
  }
  const probe = box.cloneNode(true);
  probe.removeAttribute("id");
  probe.setAttribute("aria-hidden", "true");
  probe.querySelectorAll("[id]").forEach((el) => el.removeAttribute("id"));
  probe.querySelectorAll(".readout-ghost").forEach((el) => el.remove());
  probe.style.cssText = "position:absolute;visibility:hidden;pointer-events:none;left:0;top:0;min-height:0;width:" + box.getBoundingClientRect().width + "px";
  document.body.append(probe);
  const text = probe.querySelector(".readout-text");
  const tag = probe.querySelector(".circuit-tag");
  let max = grow ? parseFloat(box.style.getPropertyValue("--readout-min")) || readoutFloor : readoutFloor;
  for (const b of beats) {
    text.innerHTML = b.html;
    tag.textContent = b.tag;
    tag.className = "circuit-tag " + (b.tone || "");
    max = Math.max(max, Math.ceil(probe.getBoundingClientRect().height));
  }
  probe.remove();
  if (max > readoutFloor) box.style.setProperty("--readout-min", max + "px");
}

function setReadout(b, mode) {
  const box = C.readout;
  const cur = box.querySelector(".readout-text:not(.readout-ghost)");
  const animate = !document.hidden && circuitVisible;
  if (animate && cur.textContent) {
    const ghost = cur.cloneNode(true);
    ghost.classList.add("readout-ghost");
    ghost.setAttribute("aria-hidden", "true");
    ghost.style.left = cur.offsetLeft + "px";
    ghost.style.top = cur.offsetTop + "px";
    ghost.style.width = cur.offsetWidth + "px";
    box.append(ghost);
    ghost.animate(
      reduced() ? [{ opacity: 1 }, { opacity: 0 }] : [{ opacity: 1, transform: "translateY(0)" }, { opacity: 0, transform: "translateY(-6px)" }],
      { duration: 120, easing: "ease-in", fill: "forwards" },
    ).finished.then(() => ghost.remove(), () => ghost.remove());
  }
  cur.innerHTML = b.html;
  // The old sentence is gone (120 ms) before the new one fades in, so two never overlap.
  if (animate) {
    cur.animate(
      reduced() ? [{ opacity: 0 }, { opacity: 1 }] : [{ opacity: 0, transform: "translateY(6px)" }, { opacity: 1, transform: "none" }],
      { duration: reduced() ? 150 : 220, delay: 120, easing: EASE_OUT, fill: "backwards" },
    );
  }
  const tagClass = "circuit-tag " + (b.tone || "");
  if (C.tag.textContent !== b.tag || C.tag.className !== tagClass) {
    C.tag.textContent = b.tag;
    C.tag.className = tagClass;
    if (animate) {
      C.tag.animate(
        reduced() ? [{ opacity: 0 }, { opacity: 1 }] : [{ opacity: 0, transform: "scale(0.9)" }, { opacity: 1, transform: "none" }],
        { duration: reduced() ? 150 : 220, easing: EASE_OUT },
      );
    }
  }
  box.setAttribute("aria-live", mode === "live" ? "polite" : "off");
}

function setWhen(iso) {
  const host = $("circuitWhen");
  if (!iso) return;
  let d = host.querySelector('[data-f="d"]');
  let t = host.querySelector('[data-f="t"]');
  const nd = istDate(iso);
  const nt = istTime(iso);
  const prev = Number(host.dataset.ms || 0);
  host.dataset.ms = String(ms(iso));
  if (!d || !t) {
    host.innerHTML = '<span data-f="d" class="nowrap">' + nd + '</span> <span data-f="t" class="nowrap">' + nt + "</span>";
    if (circuitVisible && !document.hidden) host.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 180, easing: "ease-out" });
    return;
  }
  const dir = Math.sign(ms(iso) - prev);
  numberMorph(d, nd, { dir, tint: false });
  numberMorph(t, nt, { dir, tint: false });
}

let stampMode = "replay";
function setMode(mode) {
  stampMode = mode;
  showStamp();
  $("circuitDot").classList.toggle("is-live", mode === "live");
}
// A replay held by the pointer or keyboard focus says so in its stamp, so a still circuit never reads as stuck.
const held = () => player.pauses.has("hover") || player.pauses.has("focus");
function showStamp() {
  const word = held() ? "PAUSED" : stampMode === "live" ? "LIVE" : "REPLAY";
  const el = $("circuitMode");
  if (el.textContent !== word) swapText(el, word);
  $("circuitLabel").classList.toggle("is-held", held());
}

// A real live event rings the label's dot once.
function ping() {
  const dot = $("circuitDot");
  if (reduced()) {
    dot.animate([{ opacity: 0.35 }, { opacity: 1 }], { duration: 200, easing: "ease-out" });
    return;
  }
  const ring = document.createElement("span");
  ring.className = "dot-ring";
  dot.append(ring);
  ring.animate([{ transform: "scale(1)", opacity: 0.9 }, { transform: "scale(3.2)", opacity: 0 }], { duration: 700, easing: EASE_OUT })
    .finished.then(() => ring.remove(), () => ring.remove());
}

const STEPS = ["settled", "limit", "asset", "delist"];
const buttons = new Map([...document.querySelectorAll(".circuit-btn")].map((b) => [b.dataset.event, b]));
const player = {
  lists: { settled: [], limit: [], asset: [], delist: [] },
  cursor: { settled: 0, limit: 0, asset: 0, delist: 0 },
  stepIdx: -1,
  mode: "idle",
  scene: null,
  ctl: null,
  timer: new PausableTimer(),
  progress: null,
  pauses: new Set(),
  queue: [],
};

function setActiveStep(key, tone) {
  for (const [k, btn] of buttons) {
    const on = k === key;
    btn.classList.toggle("active", on);
    btn.classList.toggle("is-revert", on && tone === "red");
    btn.setAttribute("aria-pressed", String(on));
  }
}

// Time to the next replay step, drawn under the active step. It pauses whenever the replay does.
function startProgress(key, total) {
  stopProgress();
  const btn = buttons.get(key);
  if (!btn || reduced()) return;
  const bar = btn.querySelector(".circuit-btn-progress");
  player.progress = bar.animate([{ transform: "scaleX(0)" }, { transform: "scaleX(1)" }], { duration: total, easing: "linear", fill: "forwards" });
  if (player.pauses.size) player.progress.pause();
}
function stopProgress() {
  const p = player.progress;
  player.progress = null;
  if (p) p.cancel();
}

// A new scene starts clean: no glow, scan, shake or ripple of the one it replaced carries over.
function quiet() {
  for (const el of [...Object.values(C.flash), C.scan, C.gateGroup]) el.getAnimations().forEach((a) => a.cancel());
  C.panel.querySelectorAll(".ripple").forEach((r) => r.remove());
  for (const el of Object.values(C.sub)) clearTimeout(el._tint);
}

function play(scene, mode) {
  if (player.ctl) player.ctl.abort();
  clearPackets();
  quiet();
  const ctl = new AbortController();
  player.ctl = ctl;
  player.scene = scene;
  player.mode = mode;
  setMode(mode);
  if (mode === "live") ping();
  setActiveStep(scene.key, scene.tone);
  startProgress(scene.key, scene.beats.reduce((s, b) => s + SLOT[b.kind], 0));
  let i = 0;
  const run = () => {
    if (ctl.signal.aborted) return;
    const b = scene.beats[i];
    setWhen(b.time);
    setReadout(b, mode);
    (FX[b.kind] || fxNote)(b, ctl.signal).catch(() => {});
    player.timer.start(SLOT[b.kind], () => {
      i += 1;
      if (i < scene.beats.length) run();
      else sceneEnded();
    });
  };
  run();
}

function sceneEnded() {
  if (player.queue.length) play(player.queue.shift(), "live");
  else advance();
}

function nextOf(key) {
  const list = player.lists[key];
  const scene = list[player.cursor[key] % list.length];
  player.cursor[key] += 1;
  return scene;
}

function advance() {
  for (let n = 1; n <= STEPS.length; n++) {
    const idx = (player.stepIdx + n + STEPS.length) % STEPS.length;
    const key = STEPS[idx];
    if (player.lists[key].length) {
      player.stepIdx = idx;
      play(nextOf(key), "replay");
      return;
    }
  }
}

function jump(key) {
  const idx = STEPS.indexOf(key);
  if (idx < 0 || !player.lists[key].length) return;
  player.queue.length = 0;
  player.stepIdx = idx;
  play(nextOf(key), "replay");
}

// A live event interrupts the replay at once; live events that arrive together play in order.
function pushLive(scene) {
  reserveReadout(scene.beats, { grow: true });
  if (player.mode === "live" && player.scene) {
    if (player.queue.length < 6) player.queue.push(scene);
  } else {
    play(scene, "live");
  }
}

function pause(reason) {
  const was = player.pauses.size;
  player.pauses.add(reason);
  if (!was) {
    player.timer.pause();
    if (player.progress) player.progress.pause();
  }
  if (player.mode !== "idle") showStamp();
}
function resume(reason) {
  if (!player.pauses.delete(reason)) return;
  if (!player.pauses.size) {
    player.timer.resume();
    if (player.progress) player.progress.play();
  }
  if (player.mode !== "idle") showStamp();
}

// The replay's four steps, rebuilt from the API's records whenever they change. The readout keeps
// room for the longest of them; after the first build it only ever grows, so nothing below it moves.
function buildReplay({ grow = false } = {}) {
  player.lists.settled = settledFills().slice(0, 12).map((t) => sceneOf([fillBeat(t)], "settled"));
  const refused = refusedTrades();
  player.lists.limit = refused.filter((t) => LIMIT_CODES.has(t.refusal.code)).slice(0, 8).map((t) => sceneOf([refuseBeat(t)], "limit"));
  player.lists.asset = refused.filter((t) => ASSET_CODES.has(t.refusal.code)).slice(0, 8).map((t) => sceneOf([refuseBeat(t)], "asset"));
  player.lists.delist = state.closed.filter((a) => a.delisting).slice(0, 3).map(delistScene).filter(Boolean);
  for (const [k, btn] of buttons) btn.disabled = player.lists[k].length === 0;
  reserveReadout(STEPS.flatMap((k) => player.lists[k].flatMap((s) => s.beats)), { grow });
}

function startReplay() {
  if (player.mode !== "idle") return;
  advance();
}

for (const [key, btn] of buttons) btn.addEventListener("click", () => jump(key));

C.panel.addEventListener("pointerenter", (e) => { if (e.pointerType === "mouse") pause("hover"); });
C.panel.addEventListener("pointerleave", (e) => { if (e.pointerType === "mouse") resume("hover"); });
C.panel.addEventListener("focusin", (e) => { if (e.target.matches(":focus-visible")) pause("focus"); });
C.panel.addEventListener("focusout", (e) => { if (!C.panel.contains(e.relatedTarget)) resume("focus"); });
document.addEventListener("visibilitychange", () => (document.hidden ? pause("hidden") : resume("hidden")));
if ("IntersectionObserver" in window) {
  new IntersectionObserver((entries) => {
    for (const e of entries) {
      circuitVisible = e.isIntersecting;
      C.panel.classList.toggle("is-offscreen", !circuitVisible);
      if (circuitVisible) resume("offscreen");
      else pause("offscreen");
    }
  }, { threshold: 0.15 }).observe(C.panel);
}
let resizeTimer = 0;
window.addEventListener("resize", () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    if (player.mode !== "idle") reserveReadout(STEPS.flatMap((k) => player.lists[k].flatMap((s) => s.beats)));
  }, 150);
});

// ════════════════════════════════════════════════════════════════════════════
// LISTED AGENTS
// ════════════════════════════════════════════════════════════════════════════
const board = { body: $("boardBody"), rows: new Map() };

function sortedNames() {
  const score = (a) => (Number.isFinite(num(a.returnPct)) ? num(a.returnPct) : -Infinity);
  return [...state.agents.values()].sort((a, b) => score(b) - score(a)).map((a) => a.name);
}

function rowTexts(a, i) {
  return {
    price: a.sharePriceUsd == null ? "—" : fixed(a.sharePriceUsd, 4) + (i === 0 ? " USDC" : ""),
    nav: a.navPerShareUsd == null ? "—" : fixed(a.navPerShareUsd, 4),
    prem: a.premiumPct == null ? "—" : signedPct(a.premiumPct),
    ret: a.returnPct == null ? "—" : signedPct(a.returnPct),
    spy: a.spyReturnPct == null ? "—" : signedPct(a.spyReturnPct),
    tre: a.navUsd == null ? "—" : money(a.navUsd, 2) + " USDC",
  };
}
const rowNums = (a) => ({
  price: num(a.sharePriceUsd), nav: num(a.navPerShareUsd), prem: num(a.premiumPct),
  ret: num(a.returnPct), spy: num(a.spyReturnPct), tre: num(a.navUsd),
});

function buildRow(a) {
  const tr = document.createElement("tr");
  tr.dataset.agent = a.label;
  tr.dataset.name = a.name;
  tr.tabIndex = 0;
  tr.innerHTML =
    '<td data-label="AGENT"><div class="agent-cell">' +
    '<img class="avatar" src="' + esc(markSrc(a)) + '" alt="' + esc(markAlt(a)) + '" width="38" height="38" decoding="async">' +
    '<div><div class="agent-name"><span class="agent-ens">' + esc(a.name) + "</span></div>" +
    '<div class="agent-desc">' + esc((a.strategy && a.strategy.summary) || "") + "</div></div></div></td>" +
    '<td class="mono" data-label="SHARE PRICE"><span data-f="price"></span></td>' +
    '<td class="mono" data-label="NAV / SHARE"><span data-f="nav"></span></td>' +
    '<td class="mono" data-label="PREMIUM"><div class="prem-gap-wrap"><span data-f="prem"></span>' +
    '<div class="prem-bar-track"><div class="prem-bar-fill"></div></div></div></td>' +
    '<td class="mono" data-label="RETURN VS S&amp;P 500"><div class="ret-stack"><span data-f="ret"></span>' +
    '<span class="ret-bench">S&amp;P 500 <span data-f="spy"></span></span></div></td>' +
    '<td class="mono" data-label="TREASURY"><span data-f="tre"></span></td>';
  const q = (f) => tr.querySelector('[data-f="' + f + '"]');
  return {
    tr,
    f: { price: q("price"), nav: q("nav"), prem: q("prem"), ret: q("ret"), spy: q("spy"), tre: q("tre") },
    bar: tr.querySelector(".prem-bar-fill"),
    premTd: tr.children[3],
    nameHost: tr.querySelector(".agent-name"),
    vals: null,
  };
}

function fillRow(row, a, i, animate) {
  const texts = rowTexts(a, i);
  const vals = rowNums(a);
  const prev = row.vals;
  for (const k of Object.keys(texts)) {
    const el = row.f[k];
    const cur = el.dataset.value !== undefined ? el.dataset.value : el.textContent;
    if (cur === texts[k]) continue;
    const suffixOnly = k === "price" && cur.replace(" USDC", "") === texts[k].replace(" USDC", "");
    if (animate && prev && !suffixOnly) {
      const dir = Number.isFinite(prev[k]) && Number.isFinite(vals[k]) ? Math.sign(vals[k] - prev[k]) : 0;
      numberMorph(el, texts[k], { dir });
    } else {
      el.dataset.value = texts[k];
      if (!el._morph) el.textContent = texts[k];
    }
  }
  row.premTd.classList.toggle("val-lime", !(vals.prem < 0));
  row.premTd.classList.toggle("val-red", vals.prem < 0);
  row.f.ret.classList.toggle("val-lime", vals.ret > 0);
  row.f.ret.classList.toggle("val-red", vals.ret < 0);
  row.bar.classList.toggle("neg", vals.prem < 0);
  row.vals = vals;
}

function placeLeaderChip(names) {
  for (const [name, row] of board.rows) {
    const chip = row.nameHost.querySelector(".leader-chip");
    if (name === names[0] && !chip) row.nameHost.insertAdjacentHTML("beforeend", '<span class="leader-chip" title="Top performer"></span>');
    if (name !== names[0] && chip) chip.remove();
  }
}

// Premium bars: each fill is its premium against the largest premium on the board; on a NAV event
// the fill springs to the new premium.
function updateBars(animate) {
  const rows = [...board.rows.values()];
  const max = Math.max(0.0001, ...rows.map((r) => Math.abs((r.vals && r.vals.prem) || 0)));
  for (const row of rows) {
    const target = Math.abs((row.vals && row.vals.prem) || 0) / max;
    if (animate) springScaleX(row.bar, target, { visualDuration: 0.5, bounce: 0.15 });
    else row.bar.style.transform = "scaleX(" + target + ")";
  }
}

function renderBoard(animate) {
  const names = sortedNames();
  if (!board.rows.size) {
    const frag = document.createDocumentFragment();
    names.forEach((name, i) => {
      const row = buildRow(state.agents.get(name));
      board.rows.set(name, row);
      fillRow(row, state.agents.get(name), i, false);
      frag.append(row.tr);
    });
    board.body.replaceChildren(frag);
    placeLeaderChip(names);
    updateBars(false);
    if (!document.hidden) {
      [...board.rows.values()].forEach((row, i) =>
        row.tr.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200, delay: i * 40, easing: "ease-out", fill: "backwards" }));
    }
    return;
  }
  for (const [name, row] of board.rows) {
    if (!state.agents.has(name)) {
      row.tr.remove();
      board.rows.delete(name);
    }
  }
  const added = [];
  for (const name of names) {
    if (board.rows.has(name)) continue;
    const row = buildRow(state.agents.get(name));
    board.rows.set(name, row);
    added.push(row);
  }
  const order = [...board.body.querySelectorAll("tr[data-name]")].map((tr) => tr.dataset.name).join("|");
  if (added.length || order !== names.join("|")) {
    flip(() => [...board.body.querySelectorAll("tr[data-name]")], () => {
      names.forEach((name) => board.body.append(board.rows.get(name).tr));
    });
  }
  names.forEach((name, i) => fillRow(board.rows.get(name), state.agents.get(name), i, animate));
  added.forEach((row) => row.tr.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 220, easing: "ease-out" }));
  placeLeaderChip(names);
  updateBars(animate);
}

function renderBoardMeta(iso, stale) {
  const el = $("boardMeta");
  if (!iso) return;
  const prices = [...new Set([...state.agents.values()].map((a) => (a.ipoPriceUsd == null ? "" : fixed(a.ipoPriceUsd, 3))))];
  const ipo = prices.length === 1 && prices[0] ? " · LISTING NAV " + prices[0] + " USDC" : "";
  const time = el.querySelector('[data-f="time"]');
  if (!time) {
    el.innerHTML = '<span data-f="time">' + ist(iso).hm + '</span> IST · <span data-f="date">' + istDate(iso) + "</span>" +
      '<span data-f="ipo">' + ipo + '</span><span data-f="stale">' + (stale ? " · DELAYED" : "") + "</span>";
    return;
  }
  numberMorph(time, ist(iso).hm, { dir: 1, tint: false });
  numberMorph(el.querySelector('[data-f="date"]'), istDate(iso), { dir: 1, tint: false });
  el.querySelector('[data-f="ipo"]').textContent = ipo;
  el.querySelector('[data-f="stale"]').textContent = stale ? " · DELAYED" : "";
}

function applyListed(res) {
  const next = new Map();
  for (const a of res.data || []) next.set(a.name, a);
  state.agents = next;
  state.asOf = res.asOf;
}

// ════════════════════════════════════════════════════════════════════════════
// RECENT ACTIVITY
// ════════════════════════════════════════════════════════════════════════════
// The trade's own reason, unless it only restates the fill; then what the charter did with it.
const RESTATES_FILL = /^(bought|sold) [\d.,]+ \S+ for [\d.,]+ usdc at [\d.,]+\.?$/i;
function tradeNote(t) {
  const reason = String(t.reason || "").trim();
  if (reason && !RESTATES_FILL.test(reason)) return reason;
  const label = labelOf(t.agent);
  const limit = limitFor(t.agent);
  const cap = Number.isFinite(limit) ? usdTrim(limit) + " USDC " : "";
  if (t.status === "approved" || t.path === "held") return "Above " + label + "'s " + cap + "automatic limit; its sponsor approved it.";
  if (t.path === "auto") return "Settled at once within " + label + "'s " + cap + "automatic charter limit.";
  return reason;
}

function activityCard(t) {
  const a = state.agents.get(t.agent);
  const sell = t.side === "sell";
  const el = document.createElement("article");
  el.className = "activity-card";
  el.dataset.trade = t.id;
  if (a) {
    el.dataset.agent = a.label;
    el.tabIndex = 0;
  } else {
    el.style.cursor = "default";
  }
  el.innerHTML =
    '<div><div class="activity-card-top"><span class="trade-tag' + (sell ? " sell" : "") + '">' + (sell ? "SELL" : "BUY") + " · SETTLED</span>" +
    '<span class="trade-agent">' + esc(t.agent) + "</span></div>" +
    '<div class="trade-action">' + (sell ? "Sold " : "Bought ") + fixed(t.quantity, 4) + " " + esc(t.symbol) + " for " +
    usdTrim(t.notionalUsd) + " USDC at " + money(t.fillPriceUsd, 2) + "</div>" +
    '<p class="trade-reason">' + esc(tradeNote(t)) + "</p></div>";
  return el;
}

function renderActivity() {
  const grid = $("activityGrid");
  const cards = settledFills().slice(0, 3).map(activityCard);
  grid.replaceChildren(...cards);
  if (!document.hidden) cards.forEach((c, i) => c.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200, delay: i * 40, easing: "ease-out", fill: "backwards" }));
}

// The card a new trade pushes out fades where it stood while the others slide over its place.
function fadeAway(el) {
  if (reduced() || document.hidden) return;
  const r = el.getBoundingClientRect();
  if (!r.width || r.bottom < 0 || r.top > innerHeight) return;
  const ghost = el.cloneNode(true);
  ghost.removeAttribute("id");
  ghost.removeAttribute("tabindex");
  ghost.removeAttribute("data-agent");
  ghost.removeAttribute("data-trade");
  ghost.setAttribute("aria-hidden", "true");
  ghost.style.cssText = "position:absolute;margin:0;pointer-events:none;box-sizing:border-box;z-index:0;left:" + (r.left + scrollX) + "px;top:" + (r.top + scrollY) +
    "px;width:" + r.width + "px;height:" + r.height + "px";
  document.body.append(ghost);
  ghost.animate([{ opacity: 1, transform: "none" }, { opacity: 0, transform: "scale(0.97)" }], { duration: 180, easing: EASE_IN, fill: "forwards" })
    .finished.then(() => ghost.remove(), () => ghost.remove());
}

function pushActivity(t) {
  const grid = $("activityGrid");
  if (grid.querySelector('[data-trade="' + CSS.escape(t.id) + '"]')) return;
  const card = activityCard(t);
  const out = [...grid.children].slice(2);
  out.forEach(fadeAway);
  flip(() => [...grid.children], () => {
    grid.prepend(card);
    while (grid.children.length > 3) grid.lastElementChild.remove();
  });
  card.animate(
    reduced() ? [{ opacity: 0 }, { opacity: 1 }] : [{ opacity: 0, transform: "translateY(8px) scale(0.98)" }, { opacity: 1, transform: "none" }],
    { duration: reduced() ? 150 : 280, easing: EASE_OUT },
  );
}

// ════════════════════════════════════════════════════════════════════════════
// REFUSED TRADES
// ════════════════════════════════════════════════════════════════════════════
const strikeObserver = "IntersectionObserver" in window
  ? new IntersectionObserver((entries, obs) => {
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      e.target.classList.remove("js-pending");
      obs.unobserve(e.target);
    }
  }, { threshold: 0.35 })
  : null;

function pickRefusals() {
  const byAgent = new Map();
  for (const t of refusedTrades()) {
    if (!byAgent.has(t.agent)) byAgent.set(t.agent, []);
    byAgent.get(t.agent).push(t);
  }
  let best = null;
  for (const [agent, list] of byAgent) {
    const codes = new Map();
    for (const t of list) if (!codes.has(t.refusal.code)) codes.set(t.refusal.code, t);
    const score = [codes.size, ms(list[0].time)];
    if (!best || score[0] > best.score[0] || (score[0] === best.score[0] && score[1] > best.score[1])) {
      best = { agent, picks: [...codes.values()].slice(0, 2).sort(byTimeAsc), score };
    }
  }
  return best;
}

function renderRefusals() {
  const best = pickRefusals();
  const grid = $("refusalsGrid");
  const key = best ? best.picks.map((t) => t.id).join("|") : "";
  if (grid.dataset.key === key) return;
  grid.dataset.key = key;
  if (!best) {
    $("refusalsAgent").parentElement.textContent = "Every trade an agent proposes is checked against its charter before it reaches the market.";
    grid.replaceChildren();
    return;
  }
  $("refusalsAgent").textContent = labelOf(best.agent);
  const pending = !reduced() && strikeObserver;
  const cards = best.picks.map((t) => {
    const card = document.createElement("div");
    card.className = "refusal-card" + (pending ? " js-pending" : "");
    const r = t.refusal;
    const chip = t.tx && t.tx.url
      ? '<a class="refusal-revert" href="' + esc(t.tx.url) + '" target="_blank" rel="noopener" title="' + esc(r.revert) + '">'
      : '<span class="refusal-revert" title="' + esc(r.revert) + '">';
    card.innerHTML =
      '<div class="refusal-struck">Tried to ' + esc(t.side) + " " + money(t.notionalUsd, 2) + " USDC of " + esc(t.symbol) + ".</div>" +
      '<div class="refusal-reason">' + esc(r.message) + "</div>" +
      chip + "revert " + esc(formatRevert(r.revert, r.code)) + (t.tx && t.tx.url ? "</a>" : "</span>");
    return card;
  });
  grid.replaceChildren(...cards);
  if (pending) cards.forEach((c) => strikeObserver.observe(c));
}

// ════════════════════════════════════════════════════════════════════════════
// DELISTED, PAID OUT
// ════════════════════════════════════════════════════════════════════════════
let delistModel = null;
let delistDrawn = false;

function renderDelisting() {
  const section = $("delisted");
  const a = state.closed.find((x) => x.delisting);
  if (!a) {
    section.hidden = true;
    return;
  }
  section.hidden = false;
  const d = a.delisting;
  const trades = state.trades.get(a.name) || [];
  const liq = trades.filter((t) => t.path === "liquidation" && isFill(t));
  const symbols = [...new Set(liq.map((t) => t.symbol))];
  const r = d.redemption;
  const closed = a.status === "closed";

  $("delistMeta").textContent = istDate(d.triggeredAt) + " · " + (closed ? "CIRCUIT CLOSED" : "POOL HALTED");
  const pill = d.nameRemovedAt
    ? "ENS REMOVED" + (d.replacement ? " · REPLACED BY " + labelOf(d.replacement).toUpperCase() : "")
    : String(a.status || "").toUpperCase();
  $("delistPill").textContent = pill;
  $("delistName").textContent = a.name;

  const navAt = d.reason === "nav_floor" ? /(\d+\.\d+)\s*USDC/.exec(d.message || "") : null;
  const parts = [];
  parts.push(navAt
    ? "Fell to a NAV per share of <strong>" + esc(navAt[1]) + " USDC</strong>, below its charter's floor, on <strong>" + istBodyDate(d.triggeredAt) + "</strong>."
    : esc(d.message || "Delisted") + " (" + istBodyDate(d.triggeredAt) + ").");
  const clauses = ["Its pool halted"];
  if (d.liquidation && d.liquidation.status === "settled") {
    clauses.push("the guardian sold <strong>" + money(d.liquidation.proceedsUsd) + " USDC</strong>" + (symbols.length ? " of " + esc(symbols.join(" and ")) : ""));
  }
  if (r && r.holdersPaid > 0) {
    clauses.push("its <strong>" + plural(r.holdersPaid, "holder", "holders") + "</strong> " + (closed ? (r.holdersPaid === 1 ? "was" : "were") + " paid" : "redeemed") +
      " <strong>" + money(r.paidUsd) + " USDC</strong> at <strong>" + fixed(r.payoutPerShareUsd, 4) + "</strong> a share");
  }
  const last = clauses.pop();
  parts.push((clauses.length ? clauses.join(", ") + ", and " + last : last) + ".");
  if (d.nameRemovedAt) parts.push("Its ENS name was removed" + (d.replacement ? " and " + esc(labelOf(d.replacement)) + " replaced it" : "") + ".");
  $("delistBody").innerHTML = parts.join(" ");

  $("delistSold").textContent = d.liquidation && d.liquidation.status === "settled"
    ? money(d.liquidation.proceedsUsd) + " USDC" + (symbols.length ? " " + symbols.join(" · ") : "")
    : "PENDING APPROVAL";
  $("delistPaidLabel").textContent = r ? "PAID TO " + plural(r.holdersPaid, "HOLDER", "HOLDERS") : "PAID TO HOLDERS";
  $("delistPaid").textContent = r ? money(r.paidUsd) + " USDC (" + fixed(r.payoutPerShareUsd, 4) + "/sh)" : "NOT YET OPEN";

  delistModel = delistChartModel(a);
  if (delistDrawn || reduced() || !("IntersectionObserver" in window)) drawDelistChart(false);
}

// Only real points: the IPO price at listing (the NAV per share at listing), the NAV the delisting
// message reports at the trigger, and the payout per share once liquidation settled. No curve between.
function delistChartModel(a) {
  const d = a.delisting;
  const charter = state.charters.get(a.name);
  const pts = [];
  if (a.listedAt && a.ipoPriceUsd != null) pts.push({ t: ms(a.listedAt), v: num(a.ipoPriceUsd), kind: "ipo" });
  const trig = d.reason === "nav_floor" ? /(\d+\.\d+)\s*USDC/.exec(d.message || "") : null;
  if (trig) pts.push({ t: ms(d.triggeredAt), v: num(trig[1]), kind: "trigger", text: trig[1] });
  if (d.redemption && d.liquidation && d.liquidation.settledAt) pts.push({ t: ms(d.liquidation.settledAt), v: num(d.redemption.payoutPerShareUsd), kind: "payout" });
  return { floor: charter ? num(charter.navFloorPerShareUsd) : NaN, pts };
}

function drawDelistChart(animate) {
  const model = delistModel;
  if (!model || model.pts.length < 2) return;
  delistDrawn = true;
  const { floor, pts } = model;
  const FLOOR_Y = 65;
  const TOP = 28;
  const BOTTOM = 104;
  const vals = pts.map((p) => p.v);
  let Y;
  if (Number.isFinite(floor)) {
    const above = Math.max(...vals, floor) - floor;
    const below = floor - Math.min(...vals, floor);
    const k = Math.min(above > 0 ? (FLOOR_Y - TOP) / above : Infinity, below > 0 ? (BOTTOM - FLOOR_Y) / below : Infinity);
    Y = (v) => FLOOR_Y - (v - floor) * (Number.isFinite(k) ? k : 0);
  } else {
    const lo = Math.min(...vals);
    const hi = Math.max(...vals);
    Y = (v) => BOTTOM - ((v - lo) / (hi - lo || 1)) * (BOTTOM - TOP);
  }
  const t0 = pts[0].t;
  const t1 = pts[pts.length - 1].t;
  const X = (t) => 16 + ((t - t0) / (t1 - t0 || 1)) * (280 - 16);
  const xy = pts.map((p) => [X(p.t), Y(p.v)]);
  const line = $("dcLine");
  line.setAttribute("points", xy.map(([x, y]) => x.toFixed(1) + "," + y.toFixed(1)).join(" "));

  const mark = (p, [x, y]) => {
    if (p.kind === "ipo") {
      return '<g class="dc-mark"><circle cx="' + x.toFixed(1) + '" cy="' + y.toFixed(1) + '" r="2.5" fill="#857984"/>' +
        '<text x="' + (x + 6).toFixed(1) + '" y="' + (y - 7).toFixed(1) + '" fill="#857984" font-size="9" font-family="JetBrains Mono, monospace">LISTING NAV ' + fixed(p.v, 4) + "</text></g>";
    }
    if (p.kind === "trigger") {
      return '<g class="dc-mark"><circle cx="' + x.toFixed(1) + '" cy="' + y.toFixed(1) + '" r="3" fill="#d77b7c"/>' +
        '<text x="284" y="86" fill="#d77b7c" font-size="10" font-family="JetBrains Mono, monospace" text-anchor="end">' + esc(p.text) + " USDC · HALTED</text></g>";
    }
    return '<g class="dc-mark"><circle cx="' + x.toFixed(1) + '" cy="' + y.toFixed(1) + '" r="4" fill="#d77b7c"/>' +
      '<text x="284" y="101" fill="#857984" font-size="9" font-family="JetBrains Mono, monospace" text-anchor="end">PAID ' + fixed(p.v, 4) + "/SH</text></g>";
  };
  const marks = $("dcMarks");
  marks.innerHTML = pts.map((p, i) => mark(p, xy[i])).join("");
  if (!animate) return;

  const segs = xy.slice(1).map((pt, i) => Math.hypot(pt[0] - xy[i][0], pt[1] - xy[i][1]));
  const total = segs.reduce((s, v) => s + v, 0) || 1;
  const DRAW = 1100;
  line.animate([{ strokeDashoffset: 1 }, { strokeDashoffset: 0 }], { duration: DRAW, easing: EASE_IN_OUT, fill: "backwards" });
  let run = 0;
  [...marks.children].forEach((g, i) => {
    if (i > 0) run += segs[i - 1];
    const at = (run / total) * DRAW;
    const dot = g.querySelector("circle");
    const text = g.querySelector("text");
    dot.style.transformBox = "fill-box";
    dot.style.transformOrigin = "center";
    dot.animate([{ transform: "scale(0.4)", opacity: 0 }, { transform: "scale(1)", opacity: 1 }], { duration: 260, delay: at, easing: EASE_OUT, fill: "backwards" });
    text.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 220, delay: at + 120, easing: "ease-out", fill: "backwards" });
  });
}

if ("IntersectionObserver" in window) {
  new IntersectionObserver((entries, obs) => {
    for (const e of entries) {
      if (!e.isIntersecting || !delistModel) continue;
      obs.unobserve(e.target);
      drawDelistChart(!reduced());
    }
  }, { threshold: 0.45 }).observe($("delistChart"));
}

// ════════════════════════════════════════════════════════════════════════════
// IPOs
// ════════════════════════════════════════════════════════════════════════════
function timeLeft(iso) {
  const m = Math.max(0, Math.round((ms(iso) - Date.now()) / 60000));
  return m >= 120 ? Math.round(m / 60) + " h" : m + " min";
}

function renderIpos() {
  const list = state.ipos || [];
  const running = list.filter((i) => i.status === "auction");
  $("iposCount").textContent = running.length ? running.length + " RUNNING" : "NONE RUNNING";
  const host = $("iposList");
  if (!list.length) {
    host.innerHTML =
      '<div class="ipos-empty"><div><div class="ipos-empty-title">No IPOs running right now.</div>' +
      '<div class="ipos-empty-desc">A running auction shows its clearing price, USDC raised, bidders and time left.</div></div>' +
      '<span class="status-pill">IDLE</span></div>';
    return;
  }
  host.innerHTML = list.map((i) => {
    let desc;
    if (i.status === "auction") {
      desc = "Clearing at " + fixed(i.clearingPriceUsd, 4) + " USDC · " + money(i.raisedUsd) + " USDC raised · " + plural(i.bidders, "bidder", "bidders") + " · " + timeLeft(i.endsAt) + " left";
    } else if (i.status === "scheduled") {
      desc = "Starts " + istDate(i.startsAt) + " " + istTime(i.startsAt) + " · floor " + fixed(i.floorPriceUsd, 4) + " USDC";
    } else {
      desc = "Ended " + istDate(i.endsAt) + " " + istTime(i.endsAt) + " · " + money(i.raisedUsd) + " USDC raised · " + plural(i.bidders, "bidder", "bidders");
    }
    return '<div class="ipos-empty"><div><div class="ipos-empty-title">' + esc(i.agent) + '</div><div class="ipos-empty-desc">' + esc(desc) +
      '</div></div><span class="status-pill">' + esc(String(i.status).toUpperCase()) + "</span></div>";
  }).join("");
}
setInterval(() => { if (state.ipos.some((i) => i.status === "auction")) renderIpos(); }, 30000);

// ════════════════════════════════════════════════════════════════════════════
// AGENT DRAWER: shared-element View Transition from the row's mark and name
// ════════════════════════════════════════════════════════════════════════════
const D = {
  backdrop: $("drawerBackdrop"), panel: $("drawer"), mark: $("drawerMark"), title: $("drawerTitle"), desc: $("drawerDesc"), close: $("drawerClose"),
  open: null, source: null, busy: false,
};
const cache = { charter: new Map(), holdings: new Map(), history: new Map() };
// A read older than its kind's age is fetched again, so a drawer opened long after a hover never shows old numbers.
const MAX_AGE = { charter: 300000, holdings: 15000, history: 60000 };

function cached(kind, label, path) {
  const map = cache[kind];
  const hit = map.get(label);
  if (hit && Date.now() - hit.at <= MAX_AGE[kind]) return hit.p;
  const entry = { at: Date.now(), p: get(path).then((r) => r.data) };
  entry.p.catch(() => { if (map.get(label) === entry) map.delete(label); });
  map.set(label, entry);
  return entry.p;
}
const loadCharter = (label) => cached("charter", label, "/agents/" + encodeURIComponent(label) + "/charter");
const loadHoldings = (label) => cached("holdings", label, "/agents/" + encodeURIComponent(label) + "/holdings");
const loadHistory = (label) => cached("history", label, "/agents/" + encodeURIComponent(label) + "/history?range=1d");
function prefetch(label) {
  loadCharter(label).catch(() => {});
  loadHoldings(label).catch(() => {});
  loadHistory(label).catch(() => {});
}

function setText(el, text) {
  el.dataset.value = text;
  el.textContent = text;
}
function drawerMetrics(a, animate) {
  const vals = {
    dPrice: [fixed(a.sharePriceUsd, 4) + " USDC", num(a.sharePriceUsd)],
    dNav: [fixed(a.navPerShareUsd, 4), num(a.navPerShareUsd)],
    dPrem: [signedPct(a.premiumPct), num(a.premiumPct)],
    dRet: [signedPct(a.returnPct) + " vs " + signedPct(a.spyReturnPct), num(a.returnPct)],
  };
  for (const [id, [text, v]] of Object.entries(vals)) {
    const el = $(id);
    const prev = num(el.dataset.num);
    if (animate && el.dataset.value && el.dataset.value !== text) numberMorph(el, text, { dir: Number.isFinite(prev) ? Math.sign(v - prev) : 0 });
    else setText(el, text);
    el.dataset.num = String(v);
  }
  $("dPrem").classList.toggle("val-lime", !(num(a.premiumPct) < 0));
  $("dPrem").classList.toggle("val-red", num(a.premiumPct) < 0);
  $("dRet").classList.toggle("val-lime", num(a.returnPct) > 0);
  $("dRet").classList.toggle("val-red", num(a.returnPct) < 0);
  const quote = $("dQuotePrice");
  const q = fixed(a.sharePriceUsd, 4) + " USDC";
  if (animate && quote.dataset.value && quote.dataset.value !== q) numberMorph(quote, q, { dir: Math.sign(num(a.sharePriceUsd) - num(quote.dataset.num)) });
  else setText(quote, q);
  quote.dataset.num = String(num(a.sharePriceUsd));
  setText($("dIpoPrice"), fixed(a.ipoPriceUsd, 3) + " USDC");
}

const skeletonList = (n) => Array.from({ length: n }, (_, i) => '<li><span class="sk" style="--w: ' + [88, 72, 80, 64, 90, 70, 84][i % 7] + '%;"></span></li>').join("");

function fillDrawer(a) {
  D.mark.src = markSrc(a);
  D.mark.alt = markAlt(a);
  D.title.textContent = a.name;
  D.desc.textContent = (a.strategy && a.strategy.summary) || "";
  drawerMetrics(a, false);
  $("dTrade").href = SITE + "/agents/" + encodeURIComponent(a.label);
  $("dCharter").innerHTML = skeletonList(7);
  $("dHoldings").innerHTML = skeletonList(2);
  $("dChartTitle").textContent = "Share price vs NAV";
  $("dcPriceLine").setAttribute("points", "");
  $("dcNavLine").setAttribute("points", "");
  $("dcPremArea").setAttribute("d", "");
  $("dcGap").innerHTML = "";
}

function enterList(ul) {
  if (reduced()) {
    ul.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 150, easing: "ease-out" });
    return;
  }
  [...ul.children].forEach((li, i) =>
    li.animate([{ opacity: 0, transform: "translateY(4px)" }, { opacity: 1, transform: "none" }], { duration: 220, delay: i * 30, easing: EASE_OUT, fill: "backwards" }));
}

function renderCharter(c) {
  const ul = $("dCharter");
  ul.innerHTML = c && c.plain && c.plain.length ? c.plain.map((l) => "<li>" + esc(l) + "</li>").join("") : "<li>The charter could not be read.</li>";
  enterList(ul);
}

function holdingRow(x) {
  const w = clamp(num(x.weightPct) / 100, 0, 1);
  const cap = clamp(num(x.maxWeightPct), 0, 100);
  return '<li data-sym="' + esc(x.symbol) + '"><div class="holding-top"><span class="holding-sym">' + esc(x.symbol) + "</span>" +
    '<span class="mono">' + money(x.valueUsd) + " USDC · " + num(x.weightPct).toFixed(2) + "% of " + num(x.maxWeightPct) + "% cap</span></div>" +
    '<div class="weight-track"><div class="weight-fill" style="transform: scaleX(' + w + ')"></div>' +
    '<span class="weight-cap" style="left: ' + cap + '%;" title="Charter cap ' + cap + '%"></span></div></li>';
}

function renderHoldings(h, { live } = {}) {
  const ul = $("dHoldings");
  if (!h) {
    ul.innerHTML = "<li>Holdings could not be read.</li>";
    return;
  }
  const list = h.holdings || [];
  if (live && ul.querySelector("[data-sym]")) {
    const syms = [...ul.querySelectorAll("[data-sym]")].map((li) => li.dataset.sym).join("|");
    if (syms === list.map((x) => x.symbol).join("|")) {
      for (const x of list) {
        const li = ul.querySelector('[data-sym="' + CSS.escape(x.symbol) + '"]');
        const text = money(x.valueUsd) + " USDC · " + num(x.weightPct).toFixed(2) + "% of " + num(x.maxWeightPct) + "% cap";
        const span = li.querySelector(".holding-top .mono");
        if ((span.dataset.value || span.textContent) !== text) numberMorph(span, text, { tint: false });
        springScaleX(li.querySelector(".weight-fill"), clamp(num(x.weightPct) / 100, 0, 1), { visualDuration: 0.5, bounce: 0.1 });
      }
      const cash = ul.querySelector("[data-cash] .mono");
      const cashText = money(h.cashUsd) + " USDC";
      if (cash && (cash.dataset.value || cash.textContent) !== cashText) numberMorph(cash, cashText, { tint: false });
      return;
    }
  }
  const rows = list.map(holdingRow);
  if (!list.length) rows.push("<li>No stock held.</li>");
  rows.push('<li data-cash><div class="holding-top"><span class="holding-sym">USDC cash</span><span class="mono">' + money(h.cashUsd) + " USDC</span></div></li>");
  ul.innerHTML = rows.join("");
  enterList(ul);
}

// 1d share price against NAV per share; the premium is the filled gap between the two lines.
// The API's 1d history can hold less than a day (it restarted at 12:56:48Z on 5 Dec), so the title names
// the span the chart really plots whenever its first point is under 20 hours old.
function chartSpan(pts) {
  const first = pts.length > 1 ? pts[0].time : null;
  if (!first) return { title: "no history yet", aria: "(the API returned no history)" };
  if (Date.now() - ms(first) >= 20 * 3600e3) return { title: "1D", aria: "over the last day" };
  const t = ist(first);
  const sameDay = istDate(first) === istDate(new Date().toISOString());
  const since = "since " + (sameDay ? "" : t.day + " " + t.mon[0] + t.mon.slice(1).toLowerCase() + " ") + t.hm + " IST";
  return { title: since, aria: since };
}
function renderChart(history, a) {
  const pts = ((history && history.points) || []).filter((p) => p.navPerShareUsd != null);
  const span = chartSpan(pts);
  $("dChartTitle").textContent = "Share price vs NAV · " + span.title;
  $("dChart").setAttribute("aria-label", "Share price against NAV per share " + span.aria);
  if (pts.length < 2) return;
  const W = 400;
  const H = 150;
  const L = 2;
  const R = 62;
  const T = 10;
  const B = 22;
  const xs = pts.map((p) => ms(p.time));
  const x0 = xs[0];
  const x1 = xs[xs.length - 1];
  const values = [];
  for (const p of pts) {
    values.push(num(p.navPerShareUsd));
    if (p.sharePriceUsd != null) values.push(num(p.sharePriceUsd));
  }
  let lo = Math.min(...values);
  let hi = Math.max(...values);
  const pad = (hi - lo) * 0.12 || hi * 0.002;
  lo -= pad;
  hi += pad;
  const X = (t) => L + ((t - x0) / (x1 - x0 || 1)) * (W - L - R);
  const Y = (v) => T + ((hi - v) / (hi - lo)) * (H - T - B);
  const navXY = pts.map((p) => [X(ms(p.time)), Y(num(p.navPerShareUsd))]);
  const both = pts.filter((p) => p.sharePriceUsd != null);
  const priceXY = both.map((p) => [X(ms(p.time)), Y(num(p.sharePriceUsd))]);
  const str = (arr) => arr.map(([x, y]) => x.toFixed(1) + "," + y.toFixed(1)).join(" ");
  $("dcNavLine").setAttribute("points", str(navXY));
  $("dcPriceLine").setAttribute("points", str(priceXY));
  const area = $("dcPremArea");
  if (both.length > 1) {
    const top = both.map((p) => [X(ms(p.time)), Y(num(p.sharePriceUsd))]);
    const bottom = both.map((p) => [X(ms(p.time)), Y(num(p.navPerShareUsd))]).reverse();
    area.setAttribute("d", "M" + top.concat(bottom).map(([x, y]) => x.toFixed(1) + " " + y.toFixed(1)).join(" L") + " Z");
  } else {
    area.setAttribute("d", "");
  }
  const neg = num(a.premiumPct) < 0;
  area.classList.toggle("neg", neg);
  const gap = $("dcGap");
  gap.classList.toggle("neg", neg);
  const lastNav = navXY[navXY.length - 1];
  const lastPrice = priceXY.length ? priceXY[priceXY.length - 1] : null;
  const gx = W - R + 8;
  const mono = 'font-family="JetBrains Mono, monospace"';
  let g = "";
  if (lastPrice) {
    const yTop = Math.min(lastPrice[1], lastNav[1]);
    const yBot = Math.max(lastPrice[1], lastNav[1]);
    g += '<line x1="' + gx + '" y1="' + yTop.toFixed(1) + '" x2="' + gx + '" y2="' + yBot.toFixed(1) + '"/>' +
      '<line x1="' + (gx - 3) + '" y1="' + yTop.toFixed(1) + '" x2="' + (gx + 3) + '" y2="' + yTop.toFixed(1) + '"/>' +
      '<line x1="' + (gx - 3) + '" y1="' + yBot.toFixed(1) + '" x2="' + (gx + 3) + '" y2="' + yBot.toFixed(1) + '"/>';
    g += '<text x="' + (gx + 7) + '" y="' + (lastPrice[1] + 3).toFixed(1) + '" fill="#b7ff50" font-size="10" ' + mono + ">" + fixed(pts[pts.length - 1].sharePriceUsd, 4) + "</text>";
    if (yBot - yTop > 30) {
      g += '<text x="' + (gx + 7) + '" y="' + ((yTop + yBot) / 2 + 3).toFixed(1) + '" fill="' + (neg ? "#d77b7c" : "#b7ff50") + '" font-size="10" ' + mono + ">" + signedPct(a.premiumPct) + "</text>";
    }
  }
  g += '<text x="' + (gx + 7) + '" y="' + (lastNav[1] + (lastPrice && lastPrice[1] > lastNav[1] ? -6 : 11)).toFixed(1) + '" fill="#857984" font-size="10" ' + mono + ">" + fixed(pts[pts.length - 1].navPerShareUsd, 4) + "</text>";
  g += '<text x="' + L + '" y="' + (H - 4) + '" fill="#493d48" font-size="9" ' + mono + ">" + istTime(pts[0].time) + "</text>";
  g += '<text x="' + (W - R) + '" y="' + (H - 4) + '" fill="#493d48" font-size="9" ' + mono + ' text-anchor="end">' + istTime(pts[pts.length - 1].time) + "</text>";
  gap.innerHTML = g;

  if (reduced()) {
    $("dChart").animate([{ opacity: 0 }, { opacity: 1 }], { duration: 150, easing: "ease-out" });
    return;
  }
  $("dcNavLine").animate([{ strokeDashoffset: 1 }, { strokeDashoffset: 0 }], { duration: 760, easing: EASE_IN_OUT, fill: "backwards" });
  $("dcPriceLine").animate([{ strokeDashoffset: 1 }, { strokeDashoffset: 0 }], { duration: 760, delay: 90, easing: EASE_IN_OUT, fill: "backwards" });
  area.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 320, delay: 620, easing: "ease-out", fill: "backwards" });
  gap.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 220, delay: 800, easing: "ease-out", fill: "backwards" });
}

async function loadDrawerExtras(a, after) {
  const label = a.label;
  const [charter, holdings, history] = await Promise.allSettled([loadCharter(label), loadHoldings(label), loadHistory(label)]);
  await after;
  if (D.open !== a.name) return;
  renderChart(history.status === "fulfilled" ? history.value : null, state.agents.get(a.name) || a);
  renderCharter(charter.status === "fulfilled" ? charter.value : null);
  renderHoldings(holdings.status === "fulfilled" ? holdings.value : null);
}

const canTransition = () => typeof document.startViewTransition === "function" && !reduced();
const sourceParts = (src) => ({
  mark: src ? src.querySelector(".avatar") : null,
  name: src ? src.querySelector(".agent-ens, .trade-agent") : null,
});

function openAgent(label, source, { instant = false } = {}) {
  const a = agentByLabel(label);
  if (!a || D.busy) return;
  if (D.open) closeAgent({ instant: true });
  fillDrawer(a);
  // A different agent's drawer opens at its header, not where the last one was left scrolled.
  const fresh = D.last !== a.name;
  D.last = a.name;
  // Focus moves in once the dialog is displayed: inside a view transition that is only in its update callback.
  const show = () => {
    D.backdrop.classList.add("open");
    if (fresh) D.panel.scrollTop = 0;
    D.close.focus({ preventScroll: true });
  };
  D.open = a.name;
  D.source = source;
  const { mark, name } = sourceParts(source);
  let settled = Promise.resolve();
  if (!instant && canTransition()) {
    D.busy = true;
    if (mark) mark.style.viewTransitionName = "agent-mark";
    if (name) name.style.viewTransitionName = "agent-name";
    const vt = document.startViewTransition(() => {
      if (mark) { mark.style.viewTransitionName = ""; mark.classList.add("vt-away"); }
      if (name) { name.style.viewTransitionName = ""; name.classList.add("vt-away"); }
      D.mark.style.viewTransitionName = mark ? "agent-mark" : "";
      D.title.style.viewTransitionName = name ? "agent-name" : "";
      show();
    });
    settled = vt.finished.catch(() => {}).then(() => {
      D.mark.style.viewTransitionName = "";
      D.title.style.viewTransitionName = "";
      D.busy = false;
    });
  } else {
    if (mark) mark.classList.add("vt-away");
    if (name) name.classList.add("vt-away");
    show();
    if (!instant) {
      D.backdrop.animate([{ opacity: 0 }, { opacity: 1 }], { duration: reduced() ? 150 : 220, easing: "ease-out" });
      if (!reduced()) D.panel.animate([{ transform: "translateX(24px)" }, { transform: "none" }], { duration: 260, easing: EASE_OUT });
    }
  }
  loadDrawerExtras(a, settled);
}

function closeAgent({ instant = false } = {}) {
  if (!D.open || D.busy) return;
  const src = D.source;
  const { mark, name } = sourceParts(src);
  const finish = () => {
    D.backdrop.classList.remove("open");
    if (mark) mark.classList.remove("vt-away");
    if (name) name.classList.remove("vt-away");
    D.open = null;
    D.source = null;
  };
  if (!instant && canTransition() && src && document.contains(src)) {
    D.busy = true;
    document.documentElement.classList.add("vt-closing");
    D.mark.style.viewTransitionName = mark ? "agent-mark" : "";
    D.title.style.viewTransitionName = name ? "agent-name" : "";
    const vt = document.startViewTransition(() => {
      D.mark.style.viewTransitionName = "";
      D.title.style.viewTransitionName = "";
      if (mark) mark.style.viewTransitionName = "agent-mark";
      if (name) name.style.viewTransitionName = "agent-name";
      finish();
    });
    vt.finished.catch(() => {}).then(() => {
      if (mark) mark.style.viewTransitionName = "";
      if (name) name.style.viewTransitionName = "";
      document.documentElement.classList.remove("vt-closing");
      D.busy = false;
    });
  } else if (!instant) {
    D.busy = true;
    const out = D.backdrop.animate([{ opacity: 1 }, { opacity: 0 }], { duration: reduced() ? 120 : 170, easing: "ease-in", fill: "forwards" });
    if (!reduced()) D.panel.animate([{ transform: "none" }, { transform: "translateX(16px)" }], { duration: 170, easing: "ease-in", fill: "forwards" });
    out.finished.catch(() => {}).then(() => {
      finish();
      D.backdrop.getAnimations().forEach((x) => x.cancel());
      D.panel.getAnimations().forEach((x) => x.cancel());
      D.busy = false;
    });
  } else {
    finish();
  }
  if (src && document.contains(src)) src.focus({ preventScroll: true });
}

D.close.addEventListener("click", () => closeAgent());
D.backdrop.addEventListener("click", (e) => { if (e.target === D.backdrop) closeAgent(); });
D.panel.addEventListener("keydown", (e) => {
  if (e.key !== "Tab") return;
  const f = [...D.panel.querySelectorAll('a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])')].filter((el) => el.offsetParent !== null);
  if (!f.length) return;
  const first = f[0];
  const last = f[f.length - 1];
  if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
});

document.addEventListener("click", (e) => {
  if (e.target.closest("a, button")) return;
  const el = e.target.closest("[data-agent]");
  if (!el || el.closest(".drawer-backdrop")) return;
  openAgent(el.dataset.agent, el);
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && D.open) {
    closeAgent({ instant: true });
    return;
  }
  const el = e.target.closest && e.target.closest("[data-agent]");
  if (el && e.target === el && (e.key === "Enter" || e.key === " ")) {
    e.preventDefault();
    openAgent(el.dataset.agent, el, { instant: true });
  }
});
const warm = (e) => {
  const el = e.target.closest && e.target.closest("[data-agent]");
  if (el) prefetch(el.dataset.agent);
};
document.addEventListener("pointerover", warm, { passive: true });
document.addEventListener("pointerdown", warm, { passive: true });
document.addEventListener("focusin", warm);

// ════════════════════════════════════════════════════════════════════════════
// WALLET: a real EIP-1193 connection, or the app's portfolio page where the connection lives
// ════════════════════════════════════════════════════════════════════════════
$("walletBtn").addEventListener("click", async () => {
  const eth = window.ethereum;
  if (!eth || typeof eth.request !== "function") {
    window.location.href = SITE + "/portfolio";
    return;
  }
  try {
    const accounts = await eth.request({ method: "eth_requestAccounts" });
    const account = accounts && accounts[0];
    if (!account) return;
    const chain = await eth.request({ method: "eth_chainId" }).catch(() => null);
    const label = $("walletLabel");
    label.innerHTML = (chain === "0xaa36a7" ? "Sepolia · " : "") + '<span class="mono">' + esc(account.slice(0, 6) + "…" + account.slice(-4)) + "</span>";
    $("walletBtn").classList.add("connected");
  } catch {
    /* the person declined in their wallet */
  }
});

// ════════════════════════════════════════════════════════════════════════════
// LIVE: the stream drives the circuit, the board and the drawer
// ════════════════════════════════════════════════════════════════════════════
let listedRefresh = 0;
let listedRefreshAt = 0;
function refreshListedSoon() {
  if (listedRefresh) return;
  const wait = Math.max(0, 15000 - (Date.now() - listedRefreshAt));
  listedRefresh = setTimeout(async () => {
    listedRefresh = 0;
    listedRefreshAt = Date.now();
    try {
      const res = await get("/agents?status=listed");
      applyListed(res);
      renderBoard(true);
      if (res.asOf) renderBoardMeta(res.asOf.time, res.asOf.stale);
      const open = D.open && state.agents.get(D.open);
      if (open) drawerMetrics(open, true);
    } catch { /* the next event retries */ }
  }, wait);
}

function onNav(ev) {
  const a = state.agents.get(ev.agent);
  if (!a) return;
  const d = ev.data || {};
  const nav = d.nav || {};
  const next = {
    ...a,
    sharePriceUsd: d.sharePriceUsd !== undefined ? d.sharePriceUsd : a.sharePriceUsd,
    navPerShareUsd: nav.navPerShareUsd !== undefined ? nav.navPerShareUsd : a.navPerShareUsd,
    navUsd: nav.navUsd !== undefined ? nav.navUsd : a.navUsd,
    premiumPct: d.premiumPct !== undefined ? d.premiumPct : a.premiumPct,
    returnPct: d.returnPct !== undefined ? d.returnPct : a.returnPct,
    alphaPct: d.alphaPct !== undefined ? d.alphaPct : a.alphaPct,
  };
  state.agents.set(ev.agent, next);
  renderBoard(true);
  renderBoardMeta(ev.time, false);
  if (D.open === ev.agent) {
    drawerMetrics(next, true);
    const label = next.label;
    const held = cache.holdings.get(label);
    if (!held || Date.now() - held.at > MAX_AGE.holdings) {
      loadHoldings(label).then((h) => { if (D.open === ev.agent) renderHoldings(h, { live: true }); }, () => {});
    }
  }
  if (next.returnPct !== a.returnPct) refreshListedSoon();
}

function onTrade(t) {
  if (!t || !t.id) return;
  const key = t.id + ":" + (t.path || "");
  if (state.seenTrades.get(key) === t.status) return;
  state.seenTrades.set(key, t.status);
  upsertTrade(t);
  if (isFill(t)) {
    if (t.path === "liquidation") pushLive(sceneOf([liquidateBeat(t)], "delist"));
    else {
      pushLive(sceneOf([fillBeat(t)], "settled"));
      pushActivity(t);
    }
  } else if (t.status === "refused" && t.refusal) {
    const b = refuseBeat(t);
    pushLive(sceneOf([b], b.key));
    renderRefusals();
  } else if (t.status === "held") {
    pushLive(sceneOf([heldBeat(t)], null));
  } else if (t.status === "denied" || t.status === "expired") {
    pushLive(sceneOf([deniedBeat(t)], null));
  }
  buildReplay({ grow: true });
}

function onTreasuryRefused(r) {
  if (!r || r.call === "trade") return;
  if (state.seenTrades.has("tr:" + r.id)) return;
  state.seenTrades.set("tr:" + r.id, "refused");
  pushLive(sceneOf([treasuryBeat(r)], null));
}

async function onDelisting(agent, d, time) {
  const prev = state.delistSeen.get(agent);
  state.delistSeen.set(agent, d);
  const a = state.agents.get(agent) || state.closed.find((x) => x.name === agent) || { name: agent, label: labelOf(agent) };
  const beats = [];
  if (!prev) beats.push({ ...haltBeat(a, d), time: d.triggeredAt || time });
  if (d.liquidation && d.liquidation.status === "settled" && !(prev && prev.liquidation && prev.liquidation.status === "settled")) {
    const liq = (state.trades.get(agent) || []).filter((t) => t.path === "liquidation" && isFill(t)).sort(byTimeAsc);
    if (liq.length) liq.forEach((t) => beats.push(liquidateBeat(t, agent)));
    else beats.push({ kind: "liquidate", key: "delist", time: d.liquidation.settledAt || time, symbol: null, notional: d.liquidation.proceedsUsd, limit: limitFor(agent), tag: "LIQUIDATED", tone: "red", html: "<strong>" + esc(a.label) + "</strong>'s guardian sold its stocks for " + usdTrim(d.liquidation.proceedsUsd) + " USDC." });
  }
  beats.push(...payoutBeats(a, prev, d, time));
  // The replay's history grows with each live event, when it has a history to continue from.
  const history = state.delistEvents.get(agent);
  if (history && history.length) history.push({ time, data: d });
  else if (!prev) state.delistEvents.set(agent, [{ time, data: d }]);
  beats.sort(byTimeAsc);
  if (beats.length) pushLive({ key: "delist", tone: "red", beats });
  try {
    const [listed, closed] = await Promise.all([get("/agents?status=listed"), get("/delistings")]);
    applyListed(listed);
    state.closed = closed.data || [];
    state.closedAsOf = closed.asOf && closed.asOf.time;
    renderBoard(true);
    renderDelisting();
    buildReplay({ grow: true });
  } catch { /* the stream's next event retries */ }
}

async function refreshAll() {
  try {
    const [listed, closed, ipos] = await Promise.all([get("/agents?status=listed"), get("/delistings"), get("/ipos").catch(() => null)]);
    applyListed(listed);
    state.closed = closed.data || [];
    state.closedAsOf = closed.asOf && closed.asOf.time;
    if (ipos) state.ipos = ipos.data || [];
    renderBoard(true);
    if (listed.asOf) renderBoardMeta(listed.asOf.time, listed.asOf.stale);
    renderDelisting();
    renderIpos();
  } catch { /* keep what is shown */ }
}

function onEvent(ev) {
  switch (ev.type) {
    case "nav": onNav(ev); break;
    case "trade": onTrade({ ...ev.data, agent: (ev.data && ev.data.agent) || ev.agent }); break;
    case "treasury_refused": onTreasuryRefused({ ...ev.data, agent: (ev.data && ev.data.agent) || ev.agent }); break;
    case "delisting": onDelisting(ev.agent, ev.data || {}, ev.time); break;
    case "agent": refreshAll(); break;
    case "ipo": {
      const i = ev.data;
      if (!i) break;
      const list = state.ipos.filter((x) => x.agent !== i.agent);
      if (["scheduled", "auction", "ended"].includes(i.status)) list.push(i);
      state.ipos = list;
      renderIpos();
      break;
    }
    case "reset": refreshAll(); break;
    default: break;
  }
}

// ════════════════════════════════════════════════════════════════════════════
// START
// ════════════════════════════════════════════════════════════════════════════
function showOffline() {
  setReadout({ html: "The market API did not answer. Retrying…", tag: "OFFLINE", tone: "red" }, "replay");
}

async function boot() {
  const headP = get("/events?limit=1").catch(() => null);
  const listedP = get("/agents?status=listed");
  const closedP = get("/delistings").catch(() => ({ data: [], asOf: null }));
  const iposP = get("/ipos").catch(() => null);

  listedP.then((res) => {
    applyListed(res);
    renderBoard(false);
    if (res.asOf) renderBoardMeta(res.asOf.time, res.asOf.stale);
  }, () => {});
  iposP.then((res) => {
    if (!res) return;
    state.ipos = res.data || [];
    renderIpos();
  });
  // The hero names the test stocks; the API's list is the authority, so a changed set rewrites it.
  // The paragraph stays one text node, so the web font's arrival reflows it without a shift.
  get("/prices").then((res) => {
    const syms = (res.data || []).map((p) => p.symbol).filter(Boolean);
    const lede = document.querySelector(".hero-lede");
    const m = lede && /\(([^)]*)\)/.exec(lede.textContent);
    if (!syms.length || !m) return;
    const shown = m[1].split(",").map((s) => s.trim());
    if (!(shown.length === syms.length && shown.every((s) => syms.includes(s)))) lede.textContent = lede.textContent.replace(m[0], "(" + syms.join(", ") + ")");
  }, () => {});

  const [listed, closed] = await Promise.all([listedP, closedP]);
  state.closed = closed.data || [];
  state.closedAsOf = closed.asOf && closed.asOf.time;
  for (const a of state.closed) if (a.delisting) state.delistSeen.set(a.name, a.delisting);

  const agents = [...(listed.data || []), ...state.closed];
  // Each delisting's own events, oldest first: they carry the time of every payment to holders.
  const historyP = Promise.all(state.closed.filter((a) => a.delisting).map(async (a) => {
    const res = await get("/events?after=0&types=delisting&agent=" + encodeURIComponent(a.name) + "&limit=200").catch(() => null);
    if (!res || !res.data) return;
    const events = (res.data.events || []).filter((e) => e.type === "delisting" && e.agent === a.name && e.data);
    state.delistEvents.set(a.name, events.sort((x, y) => x.seq - y.seq).map((e) => ({ time: e.time, data: e.data })));
  }));
  await Promise.all([historyP, ...agents.map(async (a) => {
    const [trades, charter] = await Promise.all([
      get("/agents/" + encodeURIComponent(a.label) + "/trades?limit=50").catch(() => null),
      get("/agents/" + encodeURIComponent(a.label) + "/charter").catch(() => null),
    ]);
    state.trades.set(a.name, dedupeFills(((trades && trades.data) || []).map((t) => (t.agent ? t : { ...t, agent: a.name }))));
    if (charter) {
      state.charters.set(a.name, charter.data);
      cache.charter.set(a.label, { at: Date.now(), p: Promise.resolve(charter.data) });
    }
  })]);
  for (const t of allTrades()) state.seenTrades.set(t.id + ":" + (t.path || ""), t.status);

  renderActivity();
  renderRefusals();
  renderDelisting();
  buildReplay();
  startReplay();

  const head = await headP;
  connectStream({
    types: ["nav", "trade", "treasury_refused", "delisting", "agent", "ipo"],
    after: head && head.data ? head.data.last : 0,
    onEvent,
  });
}

(async function start(attempt = 0) {
  try {
    await boot();
  } catch {
    showOffline();
    setTimeout(() => start(attempt + 1), Math.min(30000, 5000 * (attempt + 1)));
  }
})();
