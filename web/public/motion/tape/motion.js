// Tape: the reactive agent field, the guardian rail and the live tape, driven by real events.
import * as L from "../lib/live.js";

const { $, h, fmt, time } = L;
const STEP_MS = 2400;
// How long each kind of beat stays on show: a settled trade reads in 2.4 s; a refusal's trade, reason and revert
// need about twice that; a delisting step carries the most words.
const DWELL = { fill: STEP_MS, refusal: 4800, treasury: 4800, delist: 6000 };
const dwellFor = (e) => DWELL[e?.kind] ?? STEP_MS;
const TAPE_SEED = 6;
const TAPE_MAX = 9;
const SVG = "http://www.w3.org/2000/svg";
// Which charter line a refusal code (or a settled trade, or a delisting) touches.
const RULE_FOR = {
  over_limit: /settle at once/i,
  daily_limit: /trades a day/i,
  asset_not_allowed: /may hold only/i,
  weight_cap: /of the portfolio/i,
  price_out_of_band: /reporter's price/i,
  price_stale: /reporter's price/i,
  agent_halted: /delisted if/i,
};

const ui = {
  livePill: $("#livePill"), liveState: $("#liveState"), asOf: $("#asOfStamp"), ipoPrice: $("#ipoPrice"),
  badge: $("#replayBadge"), badgeText: $("#replayBadgeText"), playPause: $("#playPauseBtn"), next: $("#nextEventBtn"),
  grid: $("#floorGrid"), rail: $("#guardianRail"), railLabel: $("#railLabel"), railWhen: $("#railWhen"),
  railText: $("#railText"), railSub: $("#railSub"), railLive: $("#railLive"), railCode: $("#railCode"),
  tableStamp: $("#tableStamp"), tableIpo: $("#tableIpo"), beatLine: $("#beatLine"), rows: $("#marketRows"),
  tapeMeta: $("#tapeMeta"), spine: $("#tapeSpine"),
  charterPanel: $("#charterPanel"), charterAgent: $("#charterAgent"), charterRules: $("#charterRules"),
  refusalGrid: $("#refusalGrid"),
  ipoCopy: $("#ipoCopy"), ipoClearing: $("#ipoClearing"), ipoRaised: $("#ipoRaised"), ipoBidders: $("#ipoBidders"), ipoLeft: $("#ipoLeft"),
  delistBox: $("#delistBox"), delistMark: $("#delistMark"), delistName: $("#delistName"), delistSub: $("#delistSub"),
  delistTag: $("#delistTag"), delistCopy: $("#delistCopy"),
  dlTrigger: $("#dlTrigger"), dlSold: $("#dlSold"), dlPaid: $("#dlPaid"), dlPaidLabel: $("#dlPaidLabel"), dlRate: $("#dlRate"),
  backdrop: $("#drawerBackdrop"), panel: $("#drawerPanel"), dClose: $("#drawerClose"), dMark: $("#drawerMark"),
  dTitle: $("#drawerTitle"), dDesc: $("#drawerDesc"), dPrice: $("#dPrice"), dNav: $("#dNav"), dPrem: $("#dPrem"),
  dRet: $("#dRet"), dSpy: $("#dSpy"), dTreasury: $("#dTreasury"), dIpo: $("#dIpo"), dChart: $("#dChart"),
  dHoldings: $("#dHoldings"), dCharter: $("#dCharterList"), dEns: $("#dEns"), dCta: $("#drawerTradeBtn"), dChartLabel: $("#dChartLabel"),
};

const S = {
  data: null, shelfCharters: {}, timeline: [], replay: null, stack: null, live: null,
  axis: null, latest: null, charterAgent: null, drawerAgent: null, seen: new Set(),
  railToken: 0, railHolds: [], refreshTimer: 0, ipoTimer: 0, started: false,
};

/* ─────────── helpers ─────────── */

const lcFirst = (s) => (s ? s[0].toLowerCase() + s.slice(1) : s);
const ucFirst = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);
const shortHash = (x) => (x ? x.slice(0, 6) + "…" + x.slice(-4) : "");
const quote = (s) => "\u201c" + s + "\u201d";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const idle = (fn) => ("requestIdleCallback" in window ? requestIdleCallback(fn, { timeout: 2500 }) : setTimeout(fn, 600));
const cards = () => [...ui.grid.querySelectorAll(".agent-node")];
const rows = () => [...ui.rows.querySelectorAll("tr")];
const cardFor = (name) => cards().find((c) => c.dataset.agent === name) ?? null;
const agentByName = (name) => S.data?.listed.find((a) => a.name === name) ?? S.data?.shelf.find((a) => a.name === name) ?? null;
const charterOf = (name) => S.data?.charters[name] ?? S.shelfCharters[name] ?? null;
const num = (root, key, text) => L.setNumber(root.querySelector('[data-k="' + key + '"]'), text);
const put = (el, text) => { if (!el) return; L.numberMorph(el, text, text); el.dataset.vmValue = text; };
const svg = (tag, attrs = {}) => { const el = document.createElementNS(SVG, tag); for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v); return el; };
const holdAnim = (el) => el.animate([{ opacity: 0 }, { opacity: 0 }], { duration: 60000, fill: "forwards" });
const triggerNav = (d) => /([0-9]+\.[0-9]+)\s*USDC/.exec(d?.message ?? "")?.[1] ?? null;
// The chain's revert for a chip, said plainly where its arguments are base units or addresses (see L.revertLabel).
const revertOf = (refusal, t) => L.revertLabel(refusal, { token: t?.token ?? null, symbol: t?.symbol ?? null });
const holders = (n) => n + (Number(n) === 1 ? " holder" : " holders");
const replacementListed = (d) => { const r = d?.replacement && agentByName(d.replacement); return r?.listedAt ? ", listing at " + time.clock(r.listedAt) + " IST" : ""; };
const liquidationSymbol = (agent) => {
  const t = agent?.lastTrade, d = agent?.delisting;
  return t && d?.liquidation?.proceedsUsd && Number(t.notionalUsd) === Number(d.liquidation.proceedsUsd) ? t.symbol : null;
};

/* ─────────── boot ─────────── */

boot();

async function boot() {
  wireControls();
  if ("IntersectionObserver" in window) new IntersectionObserver(([en]) => ui.livePill.classList.toggle("is-offscreen", !en.isIntersecting)).observe(ui.livePill);
  S.stack = L.createStack(ui.spine, { gap: 14, max: TAPE_MAX });
  document.fonts?.ready.then(fixBadgeWidth);
  const snap = L.snapshot.read("tape");
  if (snap?.data?.listed) { adopt(snap.data, snap.shelfCharters ?? {}); renderPage(); reveal(); }
  const data = await loadWithRetry();
  const shelfCharters = await loadShelfCharters(data.shelf);
  L.snapshot.write("tape", { data, shelfCharters });
  adopt(data, shelfCharters);
  renderPage();
  reveal();
  // Reduced motion keeps the story: the replay still steps, each beat a short opacity change instead of movement.
  S.replay = L.createReplay({ events: S.timeline, interval: dwellFor, onPlay: (e, info) => play(e, info), onMode: setMode, onHold: syncPlayButton, autoplay: true });
  syncPlayButton();
  S.live = L.connect({ after: data.last, onEvent: onStreamEvent, onStatus: setLiveStatus });
  setTimeout(() => { if (S.replay.playing && !S.started && S.replay.mode === "replay") { S.started = true; S.replay.start(0); } }, dwellFor(S.timeline.at(-1)));
  idle(() => L.prefetchDetails(data.listed.map((a) => a.name)));
  window.__tape = { state: S, L, play };
}

function adopt(data, shelfCharters) {
  S.data = data;
  S.latest = data.asOf?.time ?? null;
  S.shelfCharters = shelfCharters;
}

function renderPage() {
  renderMarket();
  renderRefusals();
  renderIpos();
  renderDelisted();
  sizeCharterPanel();
  S.timeline = L.buildTimeline(S.data, { redemptions: true });
  seedTape();
}

// The first render's values appear in the space the page kept for them, with a short fade.
function reveal() {
  const root = document.documentElement;
  if (!root.classList.contains("vm-pending")) return;
  const hidden = [...document.querySelectorAll("body *")].filter((el) => getComputedStyle(el).visibility === "hidden" && !el.closest(".drawer-backdrop") && el.parentElement && getComputedStyle(el.parentElement).visibility !== "hidden");
  root.classList.remove("vm-pending");
  for (const el of hidden) if (getComputedStyle(el).visibility !== "hidden") el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200, easing: "ease-out" });
}

async function loadWithRetry() {
  for (let attempt = 0; ; attempt++) {
    try { return await L.load(); } catch (err) {
      console.warn("[tape] load failed, retrying", err);
      setLiveStatus("offline");
      reveal();
      await sleep(Math.min(30000, 3000 * 2 ** attempt));
    }
  }
}

async function loadShelfCharters(shelf) {
  const out = {};
  await Promise.all((shelf ?? []).filter((a) => a.delisting).map(async (a) => {
    try { out[a.name] = (await L.get("/agents/" + a.name + "/charter")).data; } catch { /* the panel keeps its last charter */ }
  }));
  return out;
}

function fixBadgeWidth() {
  const b = ui.badge;
  const prev = ui.badgeText.textContent;
  ui.badgeText.textContent = "EVENT REPLAY";
  b.style.minWidth = "";
  b.style.minWidth = Math.ceil(b.getBoundingClientRect().width) + "px";
  ui.badgeText.textContent = prev;
}

/* ─────────── controls ─────────── */

function wireControls() {
  ui.playPause.addEventListener("click", () => {
    if (!S.replay) return;
    if (S.replay.playing) S.replay.pause();
    else { S.started = true; S.replay.resume(); }
    syncPlayButton();
  });
  ui.next.addEventListener("click", () => { if (!S.replay) return; S.started = true; S.replay.next(); });
  // The beat on show holds while a mouse rests on the rail or focus is in it, and says so; it resumes from what was left.
  ui.rail.addEventListener("pointerenter", (ev) => { if (ev.pointerType === "mouse") S.replay?.hold("hover", true); });
  ui.rail.addEventListener("pointerleave", () => S.replay?.hold("hover", false));
  ui.rail.addEventListener("focusin", (ev) => { if (ev.target.matches?.(":focus-visible")) S.replay?.hold("focus", true); });
  ui.rail.addEventListener("focusout", (ev) => { if (!ui.rail.contains(ev.relatedTarget)) S.replay?.hold("focus", false); });
  ui.spine.addEventListener("focusin", (ev) => { if (ev.target.matches?.(":focus-visible")) S.replay?.hold("tape", true); });
  ui.spine.addEventListener("focusout", (ev) => { if (!ui.spine.contains(ev.relatedTarget)) S.replay?.hold("tape", false); });
  const openFrom = (el) => { if (el?.dataset.agent) L.openAgent(el.dataset.agent, el); };
  for (const [root, sel] of [[ui.grid, ".agent-node"], [ui.rows, "tr"]]) {
    root.addEventListener("click", (ev) => openFrom(ev.target.closest(sel)));
    root.addEventListener("keydown", (ev) => {
      if (ev.key !== "Enter" && ev.key !== " ") return;
      const el = ev.target.closest(sel);
      if (el && el === ev.target) { ev.preventDefault(); openFrom(el); }
    });
    root.addEventListener("pointerover", (ev) => { const el = ev.target.closest(sel); if (el?.dataset.agent) L.loadDetail(el.dataset.agent); });
  }
  const pick = (item) => {
    if (!item?._event || !S.replay) return;
    S.started = true;
    play(item._event, { mode: "replay", fromTape: item });
    const i = S.timeline.findIndex((e) => e.id === item._event.id);
    S.replay.seek(i);
  };
  ui.spine.addEventListener("click", (ev) => pick(ev.target.closest(".tape-item")));
  ui.spine.addEventListener("keydown", (ev) => {
    if (ev.key !== "Enter" && ev.key !== " ") return;
    const item = ev.target.closest(".tape-item");
    if (item && item === ev.target) { ev.preventDefault(); pick(item); }
  });
  L.registerDrawer(L.createDrawer({
    backdrop: ui.backdrop, panel: ui.panel, openClass: "open", closeButtons: [ui.dClose],
    render: (name) => { S.replay?.hold("drawer", true); renderDrawer(name); }, afterOpen: (name) => drawDrawer(name),
    onClose: () => { S.drawerAgent = null; S.replay?.hold("drawer", false); },
  }));
}

function syncPlayButton() {
  const playing = S.replay?.playing, live = S.replay?.mode === "live", held = playing && !live && S.replay?.held;
  ui.playPause.textContent = playing ? "Pause replay" : "Resume replay";
  ui.badge.classList.toggle("is-paused", (!playing || held) && !live);
  ui.badgeText.textContent = live ? "LIVE EVENT" : held ? "REPLAY HELD" : "EVENT REPLAY";
  ui.rail.classList.toggle("is-held", Boolean(held));
  setTapeMeta();
}

function setMode() {
  ui.badge.classList.toggle("is-live", S.replay?.mode === "live");
  syncPlayButton();
}

function setTapeMeta() {
  const mode = S.replay?.mode;
  ui.tapeMeta.textContent = mode === "live" ? "LIVE · NEW ON-CHAIN EVENT" : S.replay && !S.replay.playing ? "REPLAY PAUSED · PAST ON-CHAIN EVENTS" : S.replay?.held ? "REPLAY HELD · PAST ON-CHAIN EVENTS" : "REPLAY OF RECENT ON-CHAIN EVENTS";
}

function setLiveStatus(s) {
  const words = { live: "LIVE REFRESH", connecting: "CONNECTING", reconnecting: "RECONNECTING", polling: "POLLING 5 S", offline: "OFFLINE" };
  ui.liveState.textContent = words[s] ?? s.toUpperCase();
  ui.livePill.classList.toggle("is-degraded", s !== "live");
}

function bumpStamp(t) {
  if (!t || (S.latest && Date.parse(t) <= Date.parse(S.latest))) return;
  S.latest = t;
  ui.asOf.textContent = ui.tableStamp.textContent = time.stamp(t);
}

/* ─────────── market numbers ─────────── */

// Keeps every agent on the card (or row) it already has, so a new order from the API or a refresh never rolls one
// agent's numbers into another's. New agents take a free element or a fresh copy; one blank stays when none is listed.
function place(root, sel, agents) {
  const els = [...root.querySelectorAll(sel)];
  const names = new Set(agents.map((a) => a.name));
  const kept = new Map();
  for (const el of els) if (names.has(el.dataset.agent) && !kept.has(el.dataset.agent)) kept.set(el.dataset.agent, el);
  const taken = new Set(kept.values());
  const free = els.filter((el) => !taken.has(el));
  const out = agents.map((a) => {
    const have = kept.get(a.name);
    if (have) return have;
    const el = free.shift() ?? root.appendChild(els[0].cloneNode(true));
    blank(el);
    return el;
  });
  if (!out.length && free.length) blank(free.shift());
  for (const el of free) el.remove();
  return out;
}

function blank(el) {
  el.removeAttribute("data-agent");
  el.classList.remove("state-trade", "state-revert", "state-delist");
  el.style.removeProperty("--nav");
  el.style.removeProperty("--gap");
  el.querySelector('[data-k="status"]')?.removeAttribute("data-event");
  el.querySelectorAll("[data-vm-value]").forEach((x) => { x.removeAttribute("data-vm-value"); x.textContent = "—"; });
}

function computeAxis() {
  const agents = S.data.listed;
  const floors = agents.map((a) => Number(S.data.charters[a.name]?.navFloorPerShareUsd)).filter(Number.isFinite);
  const tops = agents.flatMap((a) => [Number(a.sharePriceUsd), Number(a.navPerShareUsd)]).filter(Number.isFinite);
  if (!tops.length) return null;
  const lo = floors.length ? Math.min(...floors) : Math.min(...tops) * 0.85;
  const top = Math.max(...tops);
  if (!S.axis || top > S.axis.hi || lo !== S.axis.lo) S.axis = { lo, hi: lo + (top - lo) * 1.08 };
  return S.axis;
}

function setBar(card, a) {
  const ax = S.axis;
  if (!ax) return;
  const f = (v) => Math.min(1, Math.max(0, (Number(v) - ax.lo) / (ax.hi - ax.lo)));
  const nav = f(a.navPerShareUsd), price = a.sharePriceUsd == null ? nav : f(a.sharePriceUsd);
  const discount = price < nav;
  const first = !card.style.getPropertyValue("--nav");
  if (first) card.classList.add("vm-no-anim");
  card.style.setProperty("--nav", (discount ? price : nav).toFixed(4));
  card.style.setProperty("--gap", Math.abs(price - nav).toFixed(4));
  card.querySelector(".spread-premium").classList.toggle("is-discount", discount);
  const track = card.querySelector(".spread-track");
  track.title = "From the charter's delisting floor (" + fmt.price(ax.lo) + " USDC): grey reaches NAV per share, " + (discount ? "red is the discount to it" : "lime is the share price's premium above it") + ".";
  if (first) requestAnimationFrame(() => requestAnimationFrame(() => card.classList.remove("vm-no-anim")));
}

function fillCard(card, a) {
  card.dataset.agent = a.name;
  card.dataset.node = a.label;
  const img = card.querySelector(".node-avatar");
  const src = L.markSrc(a);
  if (img.getAttribute("src") !== src) img.src = src;
  img.alt = a.label + " agent mark";
  const nm = card.querySelector(".node-name");
  if (nm.dataset.name !== a.name) {
    nm.dataset.name = a.name;
    nm.title = a.name;
    nm.replaceChildren(h("span", { class: "nn-full", text: a.name }), h("span", { class: "nn-short", text: a.label }));
  }
  if (!card.querySelector(".node-event").dataset.event) restEvent(card, a, false);
  card.querySelector('[data-k="assets"]').textContent = (S.data.charters[a.name]?.assets ?? []).map((x) => x.symbol).join(" · ") || "—";
  if (!card.querySelector('[data-k="status"]').dataset.event) setStatus(card, "ACTIVE", null, false);
  num(card, "price", fmt.price(a.sharePriceUsd));
  num(card, "nav", fmt.price(a.navPerShareUsd));
  num(card, "prem", fmt.pct(a.premiumPct));
  card.querySelector('[data-k="prem"]').classList.toggle("is-discount", Number(a.premiumPct) < 0);
  num(card, "treasury", fmt.usd(a.navUsd));
  num(card, "ret", fmt.pct(a.returnPct));
  num(card, "spy", fmt.pct(a.spyReturnPct));
  card.querySelector(".beat-tag").classList.toggle("is-behind", Number(a.alphaPct) < 0);
  setBar(card, a);
}

function fillRow(row, a) {
  row.dataset.agent = a.name;
  row.dataset.openAgent = a.label;
  const img = row.querySelector(".tbl-avatar");
  const src = L.markSrc(a);
  if (img.getAttribute("src") !== src) img.src = src;
  img.alt = a.label;
  row.querySelector('[data-vt="name"]').textContent = a.name;
  row.querySelector(".agent-dot").style.background = L.dotColor(a);
  row.querySelector('[data-k="desc"]').textContent = a.strategy?.summary ?? "";
  num(row, "price", fmt.price(a.sharePriceUsd));
  num(row, "nav", fmt.price(a.navPerShareUsd));
  num(row, "prem", fmt.pct(a.premiumPct));
  row.querySelector('[data-k="prem"]').closest("td").classList.toggle("vm-neg", Number(a.premiumPct) < 0);
  num(row, "ret", fmt.pct(a.returnPct));
  row.querySelector('[data-k="ret"]').classList.toggle("vm-neg", Number(a.returnPct) < 0);
  num(row, "spy", fmt.pct(a.spyReturnPct));
  num(row, "treasury", fmt.usd(a.navUsd));
}

function renderMarket() {
  const agents = S.data.listed;
  const cardEls = place(ui.grid, ".agent-node", agents), rowEls = place(ui.rows, "tr", agents);
  computeAxis();
  agents.forEach((a, i) => { fillCard(cardEls[i], a); fillRow(rowEls[i], a); });
  if (S.latest) ui.asOf.textContent = ui.tableStamp.textContent = time.stamp(S.latest);
  const ipos = [...new Set(agents.map((a) => fmt.price(a.ipoPriceUsd, 3)))];
  const ipoText = ipos.length === 1 ? ipos[0] : ipos.length ? ipos.sort()[0] + "–" + ipos.sort().at(-1) : "—";
  ui.ipoPrice.textContent = ui.tableIpo.textContent = ipoText;
  const n = agents.filter((a) => Number(a.alphaPct) > 0).length, N = agents.length;
  ui.beatLine.textContent =
    N === 0 ? "No agents are listed right now." :
    n === N ? (N === 1 ? "The listed agent beats the S&P 500 since listing." : "All " + fmt.count(N) + " agents beat the S&P 500 since listing.") :
    n === 0 ? "No listed agent has beaten the S&P 500 since listing." :
    ucFirst(fmt.count(n)) + " of " + fmt.count(N) + " agents beat the S&P 500 since listing.";
  if (S.drawerAgent) updateDrawerNumbers(agentByName(S.drawerAgent));
}

function updateAgent(a) {
  if (!a) return;
  const prevHi = S.axis?.hi;
  computeAxis();
  if (S.axis?.hi !== prevHi) S.data.listed.forEach((x) => { const c = cardFor(x.name); if (c) setBar(c, x); });
  const card = cardFor(a.name), row = rows().find((r) => r.dataset.agent === a.name);
  if (card) fillCard(card, a);
  if (row) fillRow(row, a);
  if (S.drawerAgent === a.name) updateDrawerNumbers(a);
}

/* ─────────── replay: the field, the rail, the charter, the tape ─────────── */

function play(e, { mode = "replay", fromTape = null, seed = false } = {}) {
  const animate = !seed && !L.reducedMotion();
  fieldState(e, animate);
  renderRail(e, { animate, live: mode === "live", seed });
  followCharter(e, animate && !seed);
  markDelisting(e);
  if (fromTape) { activate(fromTape); return; }
  const item = tapeItem(e, { live: mode === "live" });
  S.stack.insert(item, { animate });
  activate(item);
  if (animate && item._strikeEl) {
    L.strikeThrough(item._strikeEl, { delay: 300, duration: 260 });
    L.popIn(item._codeEl, { delay: 580 });
  }
}

// A status change swaps in a new pill rather than retyping the old one: the pill hugs its word as in Juice, and a fresh node never counts as a layout shift.
function setStatus(card, text, eventId, animate) {
  const old = card.querySelector('[data-k="status"]');
  if (old.textContent === text && (old.dataset.event ?? null) === (eventId ?? null)) return;
  const pill = old.cloneNode(false);
  pill.textContent = text;
  if (eventId) pill.dataset.event = eventId; else delete pill.dataset.event;
  old.replaceWith(pill);
  if (animate) pill.animate([{ opacity: 0, transform: "scale(0.94)" }, { opacity: 1, transform: "none" }], { duration: 180, easing: L.EASE_OUT });
}

function fieldState(e, animate) {
  let card = null, cls = "", status = "";
  if (e.kind === "fill") { card = cardFor(e.agent); cls = "state-trade"; status = e.trade.side + " " + e.trade.symbol; }
  else if (e.kind === "refusal" || e.kind === "treasury") { card = cardFor(e.agent); cls = "state-revert"; status = "REVERTED"; }
  else if (e.kind === "delist" && e.step === "removed") { card = cardFor(e.delisting?.replacement); cls = "state-delist"; status = "REPLACEMENT"; }
  for (const c of cards()) {
    c.classList.remove("state-trade", "state-revert", "state-delist");
    if (c !== card) {
      c.classList.remove("is-acting");
      setStatus(c, "ACTIVE", null, animate);
      if (c.querySelector(".node-event").dataset.event !== "rest") restEvent(c, agentByName(c.dataset.agent), animate);
    }
  }
  if (!card) return;
  void card.offsetWidth;
  card.classList.add(cls, "is-acting");
  setStatus(card, status, e.id, animate);
  cardBeat(card, e, animate);
  if (!animate) return;
  if (cls === "state-trade") L.ringOut(card, { color: "var(--lime)" });
  if (cls === "state-revert") L.shake(card);
}

// The acting card is the stage: the event types into it. A fill shows its amount and fill price; a refusal types
// the attempted trade, strikes it, then draws the charter line it broke across the card.
function cardCopy(e) {
  const t = e.trade;
  if (e.kind === "fill") {
    return { tone: "ok", act: t.side.toUpperCase() + " " + fmt.amount(t.notionalUsd) + " USDC OF " + t.symbol + " @ " + fmt.usd(t.fillPriceUsd, 2), note: fmt.qty(t.quantity) + " " + t.symbol + " · SETTLED " + time.short(e.time) };
  }
  if (e.kind === "refusal") {
    const re = RULE_FOR[t.refusal?.code];
    const rule = re && (charterOf(e.agent)?.plain ?? []).find((line) => re.test(line));
    return { tone: "revert", act: t.side.toUpperCase() + " " + fmt.amount(t.notionalUsd) + " USDC OF " + t.symbol, note: rule ? "Breaks: " + rule : t.refusal?.message ?? "" };
  }
  if (e.kind === "treasury") {
    const r = e.refusal;
    return { tone: "revert", act: (r.call + " call by its " + r.signerRole).toUpperCase(), note: r.refusal?.message ?? "" };
  }
  const r = agentByName(e.delisting?.replacement);
  return { tone: "delist", act: "REPLACES " + e.label.toUpperCase(), note: e.label + "'s ENS name removed " + time.short(e.time) + (r?.listedAt ? "; listed " + time.short(r.listedAt) : "") };
}

function restCopy(a) {
  const t = a?.lastTrade;
  if (t) return { act: "LAST FILL · " + t.side.toUpperCase() + " " + fmt.amount(t.notionalUsd) + " USDC OF " + t.symbol, note: time.short(t.time) };
  return { act: "NO FILLED TRADE YET", note: a?.listedAt ? "LISTED " + time.short(a.listedAt) : "" };
}

function eventParts(card) {
  const box = card.querySelector(".node-event"), act = box.querySelector(".ne-act"), note = box.querySelector(".ne-note");
  L.stopTyping(act);
  for (const el of [act, note]) el.getAnimations().forEach((x) => x.cancel());
  act.querySelector(":scope > .vm-strike")?.remove();
  act.classList.remove("vm-struck");
  return { box, act, note };
}

// A card no beat is on shows its agent's last fill (AgentSummary.lastTrade), crossfaded back within 200 ms.
function restEvent(card, a, animate) {
  if (!card || !a) return;
  const { box, act, note } = eventParts(card);
  const c = restCopy(a);
  box.dataset.event = "rest";
  box.classList.remove("is-revert", "is-delist", "is-ok");
  act.textContent = c.act;
  note.textContent = c.note;
  act.title = note.title = "";
  if (animate) box.animate([{ opacity: 0.2 }, { opacity: 1 }], { duration: 180, easing: "ease-out" });
}

async function cardBeat(card, e, animate) {
  const { box, act, note } = eventParts(card);
  const c = cardCopy(e);
  box.dataset.event = e.id ?? "beat";
  box.classList.toggle("is-ok", c.tone === "ok");
  box.classList.toggle("is-revert", c.tone === "revert");
  box.classList.toggle("is-delist", c.tone === "delist");
  note.textContent = c.note;
  act.title = c.act;
  note.title = c.note;
  if (!animate) {
    act.textContent = c.act;
    if (c.tone === "revert") L.strikeThrough(act, { animate: false });
    if (!L.reducedMotion()) return;
    box.animate([{ opacity: 0.25 }, { opacity: 1 }], { duration: 180, easing: "ease-out" });
    return;
  }
  const token = (card._beat = (card._beat ?? 0) + 1);
  const typeMs = (c.act.length / 170) * 1000;
  if (c.tone !== "revert") note.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200, delay: typeMs, easing: "ease-out", fill: "backwards" });
  else note.animate([{ clipPath: "inset(0 100% 0 0)" }, { clipPath: "inset(0 100% 0 0)" }], { duration: 60000, fill: "forwards" });
  await L.typeText(act, c.act, { cps: 170 });
  if (token !== card._beat || c.tone !== "revert") return;
  await L.strikeThrough(act, { duration: 260 })?.finished.catch(() => {});
  if (token !== card._beat) return;
  note.getAnimations().forEach((x) => x.cancel());
  note.animate([{ clipPath: "inset(0 100% 0 0)" }, { clipPath: "inset(0 0 0 0)" }], { duration: 420, easing: L.EASE_IN_OUT });
}

function railCopy(e) {
  const t = e.trade;
  if (e.kind === "fill") {
    return {
      tone: "ok", label: "CHARTER SETTLED", main: e.label + " " + lcFirst(L.tradeAction(t)) + ".",
      sub: L.hasRationale(t) ? quote(t.reason.trim()) : L.tradeWhy(t, { charter: charterOf(e.agent) }),
      code: "SETTLED · TX " + shortHash(t.tx?.hash), href: t.tx?.url, title: t.tx?.hash,
    };
  }
  if (e.kind === "refusal") {
    const rv = revertOf(t.refusal, t);
    return {
      tone: "revert", label: "TREASURY REFUSED", main: e.label + " " + lcFirst(L.tradeAction(t)),
      sub: quote(t.refusal?.message ?? ""), code: rv.text, plain: !rv.verbatim, href: t.tx?.url, title: rv.raw,
    };
  }
  if (e.kind === "treasury") {
    const r = e.refusal, rv = revertOf(r.refusal, r);
    return {
      tone: "revert", label: "TREASURY REFUSED", main: e.label + "'s treasury refused a " + r.call + " call from its " + r.signerRole + ".",
      sub: quote(r.refusal?.message ?? ""), code: rv.text, plain: !rv.verbatim, href: r.tx?.url, title: rv.raw,
    };
  }
  const d = e.delisting, a = agentByName(e.agent), sym = liquidationSymbol(a);
  const payout = fmt.price(d.redemption?.payoutPerShareUsd);
  if (e.step === "triggered") {
    return { tone: "delist", label: "DELISTING TRIGGERED", main: e.agent + ": " + d.message, sub: "The pool halted. Triggered on-chain in block " + (d.trigger?.block ?? "—") + ".", code: "POOL HALTED", href: d.trigger?.url, title: d.trigger?.hash };
  }
  if (e.step === "settled") {
    return { tone: "delist", label: "LIQUIDATION SETTLED", main: "The guardian sold " + fmt.amount(d.liquidation?.proceedsUsd) + " USDC" + (sym ? " of " + sym : "") + " for " + e.label + ".", sub: "Holders redeem at " + payout + " USDC a share.", code: "GUARDIAN SOLD", href: null, title: null };
  }
  if (e.step === "redeemed") {
    const r = d.redemption;
    return { tone: "delist", label: "HOLDERS PAID", main: "A holder redeemed " + e.label + " shares at " + payout + " USDC each.", sub: "Running total: " + holders(r.holdersPaid) + " paid " + fmt.amount(r.paidUsd) + " USDC.", code: "REDEEMED AT NAV", href: null, title: null };
  }
  if (e.step === "removed") {
    return { tone: "delist", label: "ENS NAME REMOVED", main: e.agent + "'s ENS name was removed.", sub: "The registry gave up the name" + (d.replacement ? "; " + L.labelOf(d.replacement) + " replaced it" + replacementListed(d) : "") + ".", code: "ENS REMOVED", href: null, title: null };
  }
  return { tone: "delist", label: "DELISTING UPDATED", main: e.agent + ": " + (d.message ?? ""), sub: "", code: "POOL HALTED", href: null, title: null };
}

async function renderRail(e, { animate, live, seed = false }) {
  const c = railCopy(e);
  const token = ++S.railToken;
  S.railHolds.forEach((a) => a.cancel());
  S.railHolds = [];
  ui.railSub.getAnimations().forEach((a) => a.cancel());
  ui.rail.classList.toggle("is-revert", c.tone === "revert");
  ui.rail.classList.toggle("is-delist", c.tone === "delist");
  ui.railLabel.textContent = c.label;
  ui.railWhen.textContent = time.short(e.time);
  const chip = ui.railCode.cloneNode(false);
  chip.classList.toggle("mono", !c.plain);
  chip.textContent = c.code;
  if (c.href) chip.href = c.href; else chip.removeAttribute("href");
  if (c.title) chip.title = c.title; else chip.removeAttribute("title");
  ui.railCode.replaceWith(chip);
  ui.railCode = chip;
  ui.railSub.textContent = c.sub;
  ui.railText.title = c.main;
  ui.railSub.title = c.sub;
  ui.railLive.setAttribute("aria-live", live ? "polite" : "off");
  ui.railLive.textContent = c.label + ". " + c.main + " " + c.sub + " " + c.code;
  if (!animate) {
    L.stopTyping(ui.railText);
    ui.railText.textContent = c.main;
    if (c.tone === "revert") L.strikeThrough(ui.railText, { animate: false });
    if (seed || !L.reducedMotion()) return;
    for (const el of [ui.railText, ui.railSub, ui.railCode]) el.animate([{ opacity: 0.25 }, { opacity: 1 }], { duration: 180, easing: "ease-out" });
    return;
  }
  const typeMs = (c.main.length / 170) * 1000;
  ui.railSub.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200, delay: typeMs, easing: "ease-out", fill: "backwards" });
  if (c.tone === "revert") S.railHolds.push(holdAnim(ui.railCode));
  else ui.railCode.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200, delay: typeMs, easing: "ease-out", fill: "backwards" });
  await L.typeText(ui.railText, c.main, { cps: 170 });
  if (token !== S.railToken || c.tone !== "revert") return;
  const strike = L.strikeThrough(ui.railText, { duration: 260 });
  await strike?.finished.catch(() => {});
  if (token !== S.railToken) return;
  S.railHolds.forEach((a) => a.cancel());
  S.railHolds = [];
  L.popIn(ui.railCode, { duration: 220 });
}

function swapCharter(name, charter, animate) {
  S.charterAgent = name;
  const fill = () => {
    ui.charterAgent.textContent = name;
    ui.charterPanel.setAttribute("aria-label", name + " on-chain charter");
    ui.charterRules.replaceChildren(...(charter?.plain ?? []).map((line) => h("li", { text: line })));
  };
  if (!animate && !L.reducedMotion()) return fill();
  const body = [ui.charterRules, ui.charterAgent];
  const out = body.map((el) => el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 90, easing: "ease-in", fill: "forwards" }));
  out[0].finished.then(() => {
    fill();
    out.forEach((a) => a.cancel());
    body.forEach((el) => el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 140, easing: "ease-out" }));
  }, () => {});
}

function followCharter(e, animate) {
  const charter = charterOf(e.agent);
  if (!charter) return;
  if (S.charterAgent !== e.agent) swapCharter(e.agent, charter, animate);
  let re = null, cls = "";
  if (e.kind === "refusal") { re = RULE_FOR[e.trade.refusal?.code] ?? null; cls = "is-hit"; }
  else if (e.kind === "fill" && e.trade.path === "auto") { re = /settle at once/i; cls = "is-ok"; }
  else if (e.kind === "delist" && e.step === "triggered" && e.delisting?.reason === "nav_floor") { re = /delisted if/i; cls = "is-hit"; }
  const apply = () => {
    for (const li of ui.charterRules.children) li.classList.remove("is-hit", "is-ok");
    const li = re && [...ui.charterRules.children].find((x) => re.test(x.textContent));
    if (li) li.classList.add(cls);
  };
  if (S.charterAgent === e.agent && ui.charterRules.getAnimations().length) setTimeout(apply, 100);
  else apply();
}

function markDelisting(e) {
  for (const cell of ui.delistBox.querySelectorAll(".dl-stat")) cell.classList.toggle("is-hit", e.kind === "delist" && cell.dataset.step === e.step);
}

function tapeCopy(e) {
  const t = e.trade;
  if (e.kind === "fill") {
    return { tone: "ok", tag: "TRADE · SETTLED", who: e.agent, meta: fmt.amount(t.notionalUsd) + " USDC · " + time.short(e.time), action: L.tradeAction(t), reason: L.hasRationale(t) ? quote(t.reason.trim()) : L.tradeWhy(t, { charter: charterOf(e.agent) }) };
  }
  if (e.kind === "refusal") {
    const rv = revertOf(t.refusal, t);
    return { tone: "revert", tag: "REFUSED · REVERTED", who: e.agent, meta: "ON-CHAIN REVERT · " + time.short(e.time), action: L.tradeAction(t), reason: "Reason: " + quote(t.refusal?.message ?? ""), code: rv.text, codePlain: !rv.verbatim, codeTitle: rv.raw };
  }
  if (e.kind === "treasury") {
    const r = e.refusal, rv = revertOf(r.refusal, r);
    return { tone: "revert", tag: "REFUSED · REVERTED", who: e.agent, meta: "ON-CHAIN REVERT · " + time.short(e.time), action: "The treasury refused a " + r.call + " call from its " + r.signerRole + ".", reason: "Reason: " + quote(r.refusal?.message ?? ""), code: rv.text, codePlain: !rv.verbatim, codeTitle: rv.raw };
  }
  const d = e.delisting, a = agentByName(e.agent), sym = liquidationSymbol(a);
  const payout = fmt.price(d.redemption?.payoutPerShareUsd);
  const base = { tone: "delist", who: e.agent, meta: time.short(e.time) };
  if (e.step === "triggered") return { ...base, tag: "DELISTING · POOL HALTED", action: d.message, reason: "The pool halted. Triggered on-chain in block " + (d.trigger?.block ?? "—") + "." };
  if (e.step === "settled") return { ...base, tag: "LIQUIDATION · SETTLED", action: "The guardian sold " + fmt.amount(d.liquidation?.proceedsUsd) + " USDC" + (sym ? " of " + sym : "") + ".", reason: "Holders redeem at " + payout + " USDC a share." };
  // Each redemption is its own row at its own time, with the running total the API stated after it.
  if (e.step === "redeemed") {
    const r = d.redemption;
    return { ...base, tag: "REDEMPTION · HOLDERS PAID", action: holders(r.holdersPaid) + " paid · " + fmt.amount(r.paidUsd) + " USDC in total", reason: "A holder redeemed at " + payout + " USDC a share." };
  }
  if (e.step === "removed") {
    return { ...base, tag: "DELISTED · ENS REMOVED", action: "ENS removed · " + time.clock(e.time) + " IST", reason: "The registry gave up " + e.agent + (d.replacement ? "; " + L.labelOf(d.replacement) + " replaced it" + replacementListed(d) : "") + "." };
  }
  return { ...base, tag: "DELISTING · UPDATED", action: d.message ?? "", reason: "" };
}

function tapeItem(e, { live = false } = {}) {
  const c = tapeCopy(e);
  const toneCls = c.tone === "revert" ? " revert" : c.tone === "delist" ? " delist" : "";
  const item = h("article", { class: "tape-item" + (c.tone === "revert" ? " is-revert" : c.tone === "delist" ? " is-delist" : ""), tabindex: "0", "data-id": e.id },
    h("div", { class: "tape-top" },
      h("div", { class: "tape-badges" },
        live ? h("span", { class: "ev-tag live mono", text: "LIVE" }) : null,
        h("span", { class: "ev-tag mono" + toneCls, text: c.tag }),
        h("span", { class: "tape-agent", text: c.who })),
      c.tone === "revert"
        ? h("span", { class: "mono", style: "font-size:12px;color:var(--red);", text: c.meta })
        : h("span", { class: "mono val-muted", style: "font-size:12px;", text: c.meta })),
    h("div", { class: "tape-action", text: c.action }),
    h("p", { class: "tape-reason", text: c.reason }),
    c.code ? h("div", { class: "tape-code" + (c.codePlain ? "" : " mono"), title: c.codeTitle ?? null, text: c.code }) : null);
  item._event = e;
  if (c.tone === "revert") {
    item._strikeEl = item.querySelector(".tape-action");
    item._codeEl = item.querySelector(".tape-code");
    L.strikeThrough(item._strikeEl, { animate: false });
  }
  return item;
}

function activate(item) {
  for (const it of S.stack.items()) it.classList.toggle("is-active", it === item);
}

function seedTape() {
  const recent = S.timeline.slice(-TAPE_SEED).reverse();
  const items = recent.map((e) => tapeItem(e));
  S.stack.set(items);
  if (!recent.length) return;
  activate(items[0]);
  play(recent[0], { mode: "replay", fromTape: items[0], seed: true });
}

/* ─────────── refusals, IPOs, the delisting ─────────── */

function renderRefusals() {
  const listedAt = (t) => Date.parse(agentByName(t.agent)?.listedAt ?? "") || 0;
  const all = Object.values(S.data.trades).flat().filter((t) => t.status === "refused" && t.refusal && Date.parse(t.time) >= listedAt(t)).sort((a, b) => Date.parse(b.time) - Date.parse(a.time));
  const picked = [], codes = new Set();
  for (const t of all) {
    if (codes.has(t.refusal.code)) continue;
    codes.add(t.refusal.code);
    picked.push(t);
    if (picked.length === 2) break;
  }
  const key = picked.map((t) => t.id ?? t.tx?.hash ?? t.time).join();
  if (key === S.refusalKey) return;
  S.refusalKey = key;
  const cardsEls = picked.map((t) => {
    const struck = h("div", { class: "refusal-struck", text: t.reason || L.tradeAction(t) });
    const rv = revertOf(t.refusal, t);
    const revert = h("a", { class: "refusal-revert" + (rv.verbatim ? " mono" : ""), href: t.tx?.url ?? null, target: "_blank", rel: "noopener", title: rv.raw, text: rv.text });
    const card = h("div", { class: "refusal-card" },
      h("div", { class: "refusal-inner" }, struck, h("div", { class: "refusal-reason", text: "Refused by " + L.labelOf(t.agent) + "'s treasury: " + quote(t.refusal.message) })),
      revert);
    L.strikeThrough(struck, { animate: false });
    return { card, struck, revert };
  });
  ui.refusalGrid.replaceChildren(...cardsEls.map((x) => x.card));
  if (L.reducedMotion() || !("IntersectionObserver" in window)) return;
  const vh = window.innerHeight;
  const io = new IntersectionObserver((entries) => {
    for (const en of entries) {
      if (!en.isIntersecting) continue;
      io.unobserve(en.target);
      const x = cardsEls.find((c) => c.card === en.target);
      const overlay = x.struck.querySelector(".vm-strike");
      overlay.style.clipPath = "";
      overlay.animate([{ clipPath: "inset(0 100% 0 0)" }, { clipPath: "inset(0 0 0 0)" }], { duration: 300, delay: 120, easing: L.EASE_IN_OUT, fill: "backwards" });
      x.revert.style.opacity = "";
      L.popIn(x.revert, { delay: 440 });
    }
  }, { threshold: 0.55 });
  for (const x of cardsEls) {
    if (x.card.getBoundingClientRect().top < vh) continue;
    x.struck.querySelector(".vm-strike").style.clipPath = "inset(0 100% 0 0)";
    x.revert.style.opacity = "0";
    io.observe(x.card);
  }
}

function renderIpos() {
  clearInterval(S.ipoTimer);
  const running = (S.data.ipos ?? []).find((i) => i.status === "auction");
  if (!running) {
    ui.ipoCopy.textContent = (S.data.ipos ? "None running right now. " : "") + "A running continuous clearing auction shows its clearing price, USDC raised, bidders and time left.";
    for (const el of [ui.ipoClearing, ui.ipoRaised, ui.ipoBidders, ui.ipoLeft]) el.textContent = "—";
    return;
  }
  ui.ipoCopy.textContent = L.labelOf(running.agent) + " is in its continuous clearing auction now.";
  ui.ipoClearing.textContent = fmt.price(running.clearingPriceUsd) + " USDC";
  ui.ipoRaised.textContent = fmt.usd(running.raisedUsd) + " USDC";
  ui.ipoBidders.textContent = String(running.bidders ?? "—");
  const tick = () => {
    const ms = Date.parse(running.endsAt) - Date.now();
    if (!(ms > 0)) { ui.ipoLeft.textContent = "Ended"; clearInterval(S.ipoTimer); return; }
    const s = Math.floor(ms / 1000);
    ui.ipoLeft.textContent = Math.floor(s / 3600) + "h " + String(Math.floor((s % 3600) / 60)).padStart(2, "0") + "m " + String(s % 60).padStart(2, "0") + "s";
  };
  tick();
  S.ipoTimer = setInterval(tick, 1000);
}

function renderDelisted() {
  const a = (S.data.shelf ?? []).filter((x) => x.delisting).sort((x, y) => Date.parse(y.delisting.triggeredAt) - Date.parse(x.delisting.triggeredAt))[0];
  if (!a) { ui.delistBox.hidden = true; return; }
  ui.delistBox.hidden = false;
  const key = a.status + JSON.stringify(a.delisting);
  if (key === S.delistKey) return;
  S.delistKey = key;
  const d = a.delisting, r = d.redemption, sym = liquidationSymbol(a), nav = triggerNav(d);
  ui.delistMark.src = L.markSrc(a);
  ui.delistMark.alt = a.label + " delisted mark";
  ui.delistName.textContent = a.name;
  const day = time.day(d.triggeredAt);
  ui.delistSub.textContent = a.status === "closed" ? "DELISTED " + day + " · PAID OUT" : a.status === "redeemable" ? "DELISTED " + day + " · REDEEMING" : "DELISTING · POOL HALTED · " + day;
  const s = (t) => h("strong", { text: t });
  const parts = [s(a.name), " fell to a NAV per share of ", s((nav ?? "—") + " USDC"), ", below its charter's floor, on " + time.prose(d.triggeredAt) + ". Its pool halted"];
  if (d.liquidation?.proceedsUsd) parts.push(", the guardian sold ", s(fmt.amount(d.liquidation.proceedsUsd) + " USDC"), sym ? " of " + sym : "");
  if (r?.holdersPaid) parts.push(", and its ", s(r.holdersPaid + " holders"), " were paid ", s(fmt.amount(r.paidUsd) + " USDC"), " at ", s(fmt.price(r.payoutPerShareUsd)), " a share");
  parts.push(".");
  if (d.nameRemovedAt) parts.push(" Its ENS name was removed" + (d.replacement ? " and " : "."), d.replacement ? s(L.labelOf(d.replacement)) : "", d.replacement ? " replaced it." : "");
  ui.delistCopy.replaceChildren(...parts.filter((x) => x !== ""));
  ui.dlTrigger.textContent = nav ? nav + " USDC" : "—";
  ui.dlSold.textContent = d.liquidation?.proceedsUsd ? fmt.amount(d.liquidation.proceedsUsd) + " USDC" + (sym ? " " + sym : "") : "—";
  ui.dlPaidLabel.textContent = r?.holdersPaid ? "Paid to " + r.holdersPaid + " Holders" : "Paid to Holders";
  ui.dlPaid.textContent = r?.paidUsd ? fmt.amount(r.paidUsd) + " USDC" : "—";
  ui.dlRate.textContent = r?.payoutPerShareUsd ? fmt.price(r.payoutPerShareUsd) + " / share" : "—";
}

function sizeCharterPanel() {
  const names = [...S.data.listed.map((a) => a.name), ...Object.keys(S.shelfCharters)];
  const measure = () => {
    ui.charterPanel.style.minHeight = "";
    let max = 0;
    const keep = S.charterAgent;
    for (const n of names) {
      const c = charterOf(n);
      if (!c) continue;
      ui.charterAgent.textContent = n;
      ui.charterRules.replaceChildren(...c.plain.map((line) => h("li", { text: line })));
      max = Math.max(max, ui.charterPanel.offsetHeight);
    }
    // Beside the spine the row keeps the spine's height, so a shorter charter moves nothing; stacked, the panel keeps the tallest charter's height.
    const stacked = ui.charterPanel.offsetTop >= ui.spine.offsetTop + ui.spine.offsetHeight - 1;
    ui.charterPanel.style.minHeight = stacked || max > ui.spine.offsetHeight ? max + "px" : "";
    if (keep) { S.charterAgent = null; swapCharter(keep, charterOf(keep), false); }
  };
  S.measureCharter = measure;
  measure();
  if (S.charterObserver) return;
  let w = ui.charterPanel.clientWidth;
  S.charterObserver = new ResizeObserver(() => { if (ui.charterPanel.clientWidth !== w) { w = ui.charterPanel.clientWidth; S.measureCharter(); } });
  S.charterObserver.observe(ui.charterPanel);
}

/* ─────────── live events ─────────── */

function onStreamEvent(ev) {
  const e = L.normalize(ev, S.data);
  if (!e) return;
  S.lastEventAt = Date.now();
  bumpStamp(ev.time);
  switch (e.kind) {
    case "nav": {
      updateAgent(L.applyNav(S.data, e));
      scheduleRefresh();
      return;
    }
    case "fill":
    case "refusal": {
      L.applyTrade(S.data, e);
      const key = e.id + ":" + e.trade.status;
      if (S.seen.has(key)) return;
      S.seen.add(key);
      S.timeline.push(e);
      S.replay.setEvents(S.timeline);
      S.started = true;
      S.replay.live(e);
      if (e.kind === "refusal") renderRefusals();
      scheduleRefresh();
      return;
    }
    case "held": case "denied": case "expired":
      L.applyTrade(S.data, e);
      return;
    case "treasury":
      if (S.seen.has(e.id)) return;
      S.seen.add(e.id);
      S.started = true;
      S.replay.live(e);
      return;
    case "delist":
      afterEvents(() => reload().then(() => { S.started = true; S.replay.live(e); }));
      return;
    case "agent":
    case "reset":
      afterEvents(reload);
      return;
    default:
  }
}

// A re-read replaces what the page shows, so it waits until EVENT_REFRESH_MS has passed since the last live event:
// an earlier copy could predate that event and roll it back.
function afterEvents(fn) {
  const wait = (S.lastEventAt ?? 0) + L.EVENT_REFRESH_MS - Date.now();
  if (wait > 0) setTimeout(() => afterEvents(fn), wait);
  else fn();
}

function scheduleRefresh() {
  clearTimeout(S.refreshTimer);
  S.refreshTimer = setTimeout(() => afterEvents(async () => {
    try {
      await L.refreshListed(S.data);
      bumpStamp(S.data.asOf?.time);
      if (S.data.listed.length !== cards().length) return reload();
      S.data.listed.forEach(updateAgent);
      renderMarket();
    } catch (err) { console.warn("[tape] refresh failed", err); }
  }), L.EVENT_REFRESH_MS);
}

async function reload() {
  try {
    const data = await L.load();
    S.data = data;
    S.shelfCharters = await loadShelfCharters(data.shelf);
    bumpStamp(data.asOf?.time);
    renderMarket();
    renderRefusals();
    renderIpos();
    renderDelisted();
    S.timeline = L.buildTimeline(data, { redemptions: true });
    S.replay.setEvents(S.timeline);
  } catch (err) { console.warn("[tape] reload failed", err); }
}

/* ─────────── agent drawer ─────────── */

function updateDrawerNumbers(a) {
  if (!a) return;
  L.setNumber(ui.dPrice, fmt.price(a.sharePriceUsd));
  L.setNumber(ui.dNav, fmt.price(a.navPerShareUsd));
  L.setNumber(ui.dPrem, fmt.pct(a.premiumPct));
  L.setNumber(ui.dRet, fmt.pct(a.returnPct));
  L.setNumber(ui.dSpy, fmt.pct(a.spyReturnPct));
  L.setNumber(ui.dTreasury, fmt.usd(a.navUsd));
}

function renderDrawer(name) {
  const a = agentByName(name);
  if (!a) return;
  S.drawerAgent = name;
  const src = L.markSrc(a);
  if (ui.dMark.getAttribute("src") !== src) ui.dMark.src = src;
  ui.dMark.alt = a.label + " agent mark";
  ui.dTitle.textContent = a.name;
  ui.dDesc.textContent = a.strategy?.summary ?? "";
  put(ui.dPrice, fmt.price(a.sharePriceUsd));
  put(ui.dNav, fmt.price(a.navPerShareUsd));
  put(ui.dPrem, fmt.pct(a.premiumPct));
  put(ui.dRet, fmt.pct(a.returnPct));
  put(ui.dSpy, fmt.pct(a.spyReturnPct));
  put(ui.dTreasury, fmt.usd(a.navUsd));
  put(ui.dIpo, fmt.price(a.ipoPriceUsd, 3));
  ui.dPrem.classList.toggle("vm-neg", Number(a.premiumPct) < 0);
  ui.dCta.href = L.agentUrl(a);
  const d = L.cachedDetail(a.name);
  renderCharterList(d?.charter ?? charterOf(a.name));
  renderHoldings(d?.holdings ?? null, d ? "none" : "loading");
  renderEns(d?.ens ?? null, d ? "none" : "loading");
  renderChart(a, d?.history ?? null, d ? "none" : "loading");
  if (!d) {
    L.loadDetail(a.name).then((x) => {
      if (S.drawerAgent !== a.name) return;
      renderCharterList(x.charter ?? charterOf(a.name));
      renderHoldings(x.holdings, "fade");
      renderEns(x.ens, "fade");
      renderChart(a, x.history ?? null, "draw");
    });
  }
}

function drawDrawer(name) {
  const a = agentByName(name);
  if (a && L.cachedDetail(a.name)) renderChart(a, L.cachedDetail(a.name).history ?? null, "draw");
}

function renderCharterList(charter) {
  ui.dCharter.replaceChildren(...(charter?.plain ?? []).map((line) => h("li", { text: line })));
}

function renderHoldings(holdings, mode) {
  if (mode === "loading") { ui.dHoldings.replaceChildren(h("li", { class: "vm-hold" }, h("div", { class: "vm-hold-top" }, h("span", { text: "Reading holdings…" })))); return; }
  if (!holdings) { ui.dHoldings.replaceChildren(h("li", { class: "vm-hold" }, h("div", { class: "vm-hold-top" }, h("span", { text: "Holdings could not be read." })))); return; }
  const items = holdings.holdings.map((x) => {
    const pnl = Number(x.pnlUsd);
    return h("li", { class: "vm-hold" },
      h("div", { class: "vm-hold-top" },
        h("span", { text: x.symbol }),
        h("span", { class: "mono" }, h("b", { text: fmt.usd(x.valueUsd) }), " USDC · " + Number(x.weightPct).toFixed(2) + "%")),
      h("div", { class: "vm-hold-track", title: "Weight " + Number(x.weightPct).toFixed(2) + "% against a cap of " + x.maxWeightPct + "%" },
        h("div", { class: "vm-hold-fill", style: { transform: "scaleX(" + Math.min(1, Number(x.weightPct) / 100) + ")" } }),
        h("div", { class: "vm-hold-cap", style: { left: Math.min(100, Number(x.maxWeightPct)) + "%" } })),
      h("div", { class: "vm-hold-note", text: "Cap " + x.maxWeightPct + "% · P&L " + (pnl > 0 ? "+" : pnl < 0 ? "-" : "") + fmt.usd(Math.abs(pnl)) + " USDC" }));
  });
  items.push(h("li", { class: "vm-hold" }, h("div", { class: "vm-hold-top" }, h("span", { text: "USDC (cash)" }), h("span", { class: "mono" }, h("b", { text: fmt.usd(holdings.cashUsd) }), " USDC"))));
  ui.dHoldings.replaceChildren(...items);
  if (mode === "fade") ui.dHoldings.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200, easing: "ease-out" });
}

function renderEns(ens, mode) {
  if (mode === "loading") { ui.dEns.replaceChildren(h("li", { class: "is-unknown" }, h("span", { text: "Reading the name's records…" }))); return; }
  if (!ens) { ui.dEns.replaceChildren(h("li", { class: "is-unknown" }, h("span", { text: "The ENS records could not be read." }))); return; }
  const items = (ens.checks ?? []).map((c) => h("li", { class: c.ok === true ? "" : c.ok === false ? "is-off" : "is-unknown", title: c.detail ?? "" },
    h("span", { text: c.label }), h("span", { class: "mono", text: c.ok === true ? "Pass" : c.ok === false ? "Fail" : "Unchecked" })));
  ui.dEns.replaceChildren(...items);
  const link = ui.dEns.parentElement.querySelector(".vm-ens-link") ?? ui.dEns.parentElement.appendChild(h("a", { class: "vm-ens-link", target: "_blank", rel: "noopener" }));
  link.href = ens.appUrl ?? "https://sepolia.app.ens.domains/" + ens.name;
  link.textContent = "View " + ens.name + " on the ENS app ↗";
  if (mode === "fade") ui.dEns.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200, easing: "ease-out" });
}

// The chart's label says what the points cover: "1D" only for a full day, else "since 18:26 IST" (the API's history
// restarted at its 5 Dec 12:56:48Z re-index, so its 1d range can hold minutes).
function renderChart(a, history, mode) {
  const box = ui.dChart;
  const span = mode === "loading" ? null : L.historySpan(history, { listedAt: a.listedAt });
  ui.dChartLabel.textContent = "Share price vs NAV" + (span?.label ? " · " + span.label : "");
  if (mode === "loading") { box.replaceChildren(h("div", { class: "vm-chart-empty", text: "Reading the share price history…" })); return; }
  const w = Math.max(200, Math.round(box.clientWidth - 26)) || 380, ht = 120;
  const p = L.premiumPaths(history?.points ?? [], { width: w, height: ht, pad: 5 });
  if (!p) { box.replaceChildren(h("div", { class: "vm-chart-empty", text: "No share price history yet." })); return; }
  const s = svg("svg", { viewBox: "0 0 " + w + " " + ht, role: "img", "aria-label": a.label + ": share price against NAV per share, " + time.span(p.first.time, p.last.time, " to ") + (span?.full ? "" : ", " + span.label) });
  const gap = p.area ? svg("path", { class: "c-gap", d: p.area }) : null;
  const navLine = svg("path", { class: "c-nav", d: p.nav });
  const priceLine = p.price ? svg("path", { class: "c-price", d: p.price }) : null;
  const y = (v) => 5 + (1 - (Number(v) - p.lo) / (p.hi - p.lo)) * (ht - 10);
  const endNav = svg("circle", { class: "c-end nav", cx: w - 5, cy: y(p.last.navPerShareUsd), r: 2.5 });
  const endPrice = p.last.sharePriceUsd != null ? svg("circle", { class: "c-end", cx: w - 5, cy: y(p.last.sharePriceUsd), r: 2.5 }) : null;
  for (const el of [gap, navLine, priceLine, endNav, endPrice]) if (el) s.appendChild(el);
  const legend = h("div", { class: "vm-chart-legend" },
    h("span", { class: "k-price" }, h("i"), "Share price"),
    h("span", { class: "k-nav" }, h("i"), "NAV / share"),
    p.area ? h("span", { class: "k-gap" }, h("i"), "Premium") : null,
    h("span", { text: time.span(p.first.time, p.last.time) }));
  box.replaceChildren(s, legend);
  if (mode !== "draw") return;
  L.drawStroke(navLine, { duration: 700, delay: 120 });
  if (priceLine) L.drawStroke(priceLine, { duration: 700, delay: 180 });
  if (gap) gap.animate([{ opacity: 0 }, { opacity: 1 }], { duration: L.reducedMotion() ? 160 : 240, delay: L.reducedMotion() ? 0 : 820, easing: "ease-out", fill: "backwards" });
  for (const dot of [endNav, endPrice]) if (dot) dot.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 160, delay: L.reducedMotion() ? 0 : 860, fill: "backwards" });
}
