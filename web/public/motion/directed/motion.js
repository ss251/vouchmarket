// VouchMarket · Directed. Juice's Market page with the field as the first viewport and a camera directed
// around real events: each one plays as a 2.4–4.8 s shot, replayed from the API's records or live from its stream.
import { API, connect, normalize, applyNav, applyTrade, setNumber, crossfade, numberMorph, SITE, labelOf, snapshot, EVENT_REFRESH_MS } from "./live.js";
import { loadMarket, buildChapters, settledShot, refusalShot, delistShot, tapeEntries, delistRecord, allTrades, agentBy, f, t, isNum, revertName, revertShort, hasRationale, fillWords, triedWords, chapterOfCode } from "./data.js";
import { createStage, SHOT } from "./stage.js";

const $ = (id) => document.getElementById(id);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const MARK = { "ai-bull": "0", momentum: "1", fedwatch: "2" };
const DOT = { "ai-bull": "var(--dot-aibull)", momentum: "var(--dot-momentum)", fedwatch: "var(--dot-fedwatch)" };
const markSrc = (a) => (a.status && a.status !== "listed" ? "/motion/img/6.jpg" : MARK[a.strategy?.id] ? "/motion/img/" + MARK[a.strategy.id] + ".jpg" : null);

/* ───────── Runtime styles: hold Juice's sample values out of sight until the API answers, and give
   every control a 44-px hit area without changing how it looks. ───────── */
const style = document.createElement("style");
style.textContent = [
  "html.dm-pending .body-callout, html.dm-pending #shotCaption > *, html.dm-pending .chapter-sub, html.dm-pending #mobileActingCard > *, html.dm-pending .tape-track > .tape-entry, html.dm-pending main .table-wrap, html.dm-pending main .ipos-panel, html.dm-pending main .activity-grid, html.dm-pending main .refusals-grid, html.dm-pending main .delisting-card, html.dm-pending .section-meta { visibility: hidden; }",
  ".hud-btn, .wallet-btn, .nav-links a, .footer-links a, .drawer-close, .brand { position: relative; }",
  ".hud-btn::after, .wallet-btn::after, .nav-links a::after, .footer-links a::after, .drawer-close::after, .brand::after { content: ''; position: absolute; left: -6px; right: -6px; top: 50%; height: 44px; transform: translateY(-50%); }",
  ".nav-links a.active::after { top: auto; bottom: -2px; height: 2px; left: 0; right: 0; transform: none; }",
  ".nav-links a.active::before { content: ''; position: absolute; left: -6px; right: -6px; top: 50%; height: 44px; transform: translateY(-50%); }",
  ".dm-swap { display: inline-block; }",
].join("\n");
document.head.appendChild(style);
document.head.appendChild(Object.assign(document.createElement("link"), { rel: "icon", href: "data:," }));
document.documentElement.classList.add("dm-pending");

/* ───────── Elements ───────── */
const wrap = document.querySelector(".stage-wrap");
const canvas = $("stageCanvas");
const flash = $("ruleFlash");
flash.classList.remove("visible");
const caption = $("shotCaption");
const stampEl = $("shotStamp");
const sentenceEl = $("shotSentence");
const dotEl = $("shotDot");
const playBtn = $("playToggleBtn");
const resetBtn = $("resetCamBtn");
const chapterBtns = $$(".chapter-btn");
const fills = chapterBtns.map((b, i) => $("prog-" + i));
fills.forEach((el) => { el.style.width = "100%"; el.style.transformOrigin = "0 50%"; el.style.transform = "scaleX(0)"; });
canvas.setAttribute("role", "img");
canvas.setAttribute("aria-label", "The VouchMarket field: each listed agent is a body sized by its treasury, glowing by its premium over NAV, floating above or below the S&P 500 plane by its return against it.");
const srLive = document.createElement("div");
srLive.setAttribute("aria-live", "polite");
srLive.className = "vm-sr";
wrap.appendChild(srLive);

// Links go to the live dashboard; the wallet lives there too.
for (const a of $$(".nav-links a, .footer-links a")) {
  if (a.textContent.trim() === "Refusals") a.href = SITE + "/safety";
  if (a.textContent.trim() === "Portfolio") a.href = SITE + "/portfolio";
}
$("walletBtn").addEventListener("click", () => { location.href = SITE + "/portfolio"; });

const stage = createStage({
  wrap, canvas, labelLayer: $("stageLabels"), flash,
  bottom: document.querySelector(".stage-bottom"), top: document.querySelector(".stage-pitch"), hud: document.querySelector(".stage-top-right"),
  onPick: (key) => openDrawerFor(key),
});

/* ───────── State ───────── */
let state = null;
let chapters = [[], [], [], []];
const cursor = [0, 0, 0, 0];
const lastPlayed = [null, null, null, null];
let chapterIdx = 0;
let current = null; // { def, mode, chapter }
const liveQueue = [];
let resumeTimer = 0;
let userPaused = false;

/* ───────── Callouts on the stage ───────── */
const callouts = new Map(); // agent name -> { el, prem, sh, nav, ret, spy, nav$, kind }
const template = $("label-ai-bull").cloneNode(true);
function valueSpan(holder) {
  const last = holder.lastChild;
  if (last && last.nodeType === 3) { const s = document.createElement("span"); s.textContent = last.textContent; holder.replaceChild(s, last); return s; }
  return holder.querySelector("span:not(.lbl)") ?? holder;
}
function bindListedCallout(el) {
  const prem = el.querySelector(".callout-prem");
  const [shH, navH] = el.querySelectorAll(".callout-nums > span");
  const sub = el.querySelector(".callout-sub");
  sub.innerHTML = '<span class="dm-ret"></span> vs S&amp;P <span class="dm-spy"></span> · <span class="dm-treasury"></span>';
  return { el, prem, sh: valueSpan(shH), nav: valueSpan(navH), ret: sub.querySelector(".dm-ret"), spy: sub.querySelector(".dm-spy"), treasury: sub.querySelector(".dm-treasury"), name: el.querySelector(".callout-name"), dot: el.querySelector(".callout-name .dot") };
}
function calloutFor(a) {
  let c = callouts.get(a.name);
  if (c) return c;
  let el = $$(".body-callout[data-agent]").find((x) => x.dataset.agent === a.label && !x.__bound);
  if (!el) {
    const fresh = $$(".body-callout[data-agent]").find((x) => !x.__bound && !state.listed.some((y) => y.label === x.dataset.agent));
    el = fresh ?? template.cloneNode(true);
    el.id = "label-" + a.label;
    el.dataset.agent = a.label;
    el.classList.remove("is-revert", "is-acting");
    if (!el.isConnected) $("stageLabels").insertBefore(el, flash);
    const name = el.querySelector(".callout-name");
    const dot = name.querySelector(".dot");
    name.replaceChildren(dot, document.createTextNode(a.label));
    dot.style.background = DOT[a.strategy?.id] ?? "var(--ink-muted)";
    el.querySelectorAll("[id]").forEach((x) => x.removeAttribute("id"));
  }
  el.__bound = true;
  el.classList.remove("is-revert");
  c = bindListedCallout(el);
  callouts.set(a.name, c);
  el.addEventListener("click", () => openDrawerFor(a.name, el));
  el.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openDrawerFor(a.name, el); } });
  return c;
}
function fillListedCallout(a, { animate = true } = {}) {
  const c = calloutFor(a);
  const put = (el, text) => (animate ? setNumber(el, text) : ((el.dataset.vmValue = text), (el.textContent = text)));
  put(c.prem, f.pct(a.premiumPct));
  c.prem.classList.toggle("val-red", Number(a.premiumPct) < 0);
  put(c.sh, f.px(a.sharePriceUsd));
  put(c.nav, f.px(a.navPerShareUsd));
  put(c.ret, f.pct(a.returnPct));
  put(c.spy, f.pct(a.spyReturnPct));
  put(c.treasury, f.usd(a.navUsd));
  stage.attachCallout(a.name, c.el);
}

// momentum's card: what the record says at the moment the replay shows.
const husk = (() => {
  const el = $("label-momentum");
  const head = el.querySelector(".callout-name");
  const paid = $("lbl-delist-paid");
  const [navH, redeemH] = el.querySelectorAll(".callout-nums > span");
  return { el, head, paid, nav: valueSpan(navH), redeem: valueSpan(redeemH), sub: el.querySelector(".callout-sub"), name: null };
})();
husk.el.setAttribute("role", "link");
husk.el.addEventListener("click", () => $("delisted").scrollIntoView({ behavior: reduced() ? "auto" : "smooth" }));
husk.el.addEventListener("keydown", (e) => { if (e.key === "Enter") $("delisted").scrollIntoView(); });

function huskState(rec, at) {
  // at: null for the record as it stands now; otherwise the payout step reached in the replay (-1 before any).
  const pays = rec.payouts;
  const i = at == null ? pays.length - 1 : at;
  const p = i >= 0 ? pays[i] : null;
  const when = p?.time ? Date.parse(p.time) : at == null ? Infinity : -Infinity;
  const removed = rec.nameRemovedAt && Date.parse(rec.nameRemovedAt) <= when;
  return {
    paid: p ? f.usd(p.paidUsd) + " USDC" : "pool halted",
    paidMobile: p ? f.usd(p.paidUsd) + " paid" : "pool halted",
    holders: p ? p.holdersPaid + " holder" + (p.holdersPaid === 1 ? "" : "s") + " paid" : "no holder paid yet",
    sub: p ? p.holdersPaid + " holder" + (p.holdersPaid === 1 ? "" : "s") + " paid" + (removed ? " · ENS removed" : "") : "pool halted · NAV below its floor",
    remaining: p ? Math.max(0, Number(rec.agent.navUsd) - Number(p.paidUsd)) : Number(rec.agent.navUsd),
  };
}
function fillHusk(rec, at = null, { animate = true } = {}) {
  const s = huskState(rec, at);
  const label = rec.label + " (delisted)";
  if (husk.head.lastChild?.textContent !== label) husk.head.lastChild.textContent = label;
  const swap = (el, text) => {
    if (el.textContent === text) return;
    const numeric = /^[\d,.]+ USDC$/.test(text) && /^[\d,.]+ USDC$/.test(el.textContent) && text.length === el.textContent.length;
    if (!animate) { el.textContent = text; el.dataset.vmValue = text; return; }
    if (numeric) numberMorph(el, el.textContent, text); else crossfade(el, text);
    el.dataset.vmValue = text;
  };
  swap(husk.paid, s.paid);
  swap(husk.nav, rec.navAtTrigger ?? f.px(rec.agent.navPerShareUsd));
  swap(husk.redeem, f.px(rec.perShare));
  swap(husk.sub, s.sub);
  return s;
}

/* ───────── Mobile: the acting agent's card pinned under the stage ───────── */
const mob = { name: $("mobAgentName"), prem: $("mobAgentPrem"), nums: $("mobAgentNums") };
const mobSpans = [...mob.nums.children];
function fillMobile(def, stepState = null) {
  const a = agentBy(state, def.agent);
  if (!a) return;
  if (a.status && a.status !== "listed") {
    const rec = delistRecord(state, a);
    const s = stepState ?? huskState(rec, null);
    mob.name.textContent = a.name;
    mob.prem.classList.remove("val-lime"); mob.prem.classList.add("val-red");
    setText(mob.prem, s.paidMobile);
    setText(mobSpans[0], "NAV " + (rec.navAtTrigger ?? f.px(a.navPerShareUsd)));
    setText(mobSpans[1], "REDEEM " + f.px(rec.perShare));
    setText(mobSpans[2], s.holders.replace(" paid", ""));
    return;
  }
  mob.name.textContent = a.name;
  mob.prem.classList.toggle("val-lime", Number(a.premiumPct) >= 0); mob.prem.classList.toggle("val-red", Number(a.premiumPct) < 0);
  setText(mob.prem, f.pct(a.premiumPct) + " prem");
  setText(mobSpans[0], "SH " + f.px(a.sharePriceUsd));
  setText(mobSpans[1], "NAV " + f.px(a.navPerShareUsd));
  setText(mobSpans[2], f.pct(a.returnPct) + " vs " + f.pct(a.spyReturnPct));
}
function setText(el, text) { if (el.textContent !== text) { el.textContent = text; } }

/* ───────── The shot caption and the chapter rail ───────── */
let captionToken = 0;
let captionSet = false;
function stampFor(time, live) {
  return (userPaused ? "PAUSED · " : "") + (live ? "LIVE" : "REPLAY") + (time ? " · " + t.stamp(time) : "");
}
function setCaption({ stamp, sentence, tone }, { instant = false } = {}) {
  const token = ++captionToken;
  const apply = () => {
    caption.classList.toggle("is-revert", tone === "revert");
    caption.classList.toggle("is-settled", tone !== "revert");
    dotEl.className = "dot " + (tone === "revert" ? "dot-red" : "dot-lime");
    stampEl.textContent = stamp;
    sentenceEl.textContent = sentence;
  };
  if (instant || document.hidden || !captionSet) { captionSet = true; apply(); return; }
  const kids = [stampEl.parentElement, sentenceEl];
  const rm = reduced();
  const out = kids.map((el) => el.animate(rm ? [{ opacity: 1 }, { opacity: 0 }] : [{ opacity: 1, transform: "none" }, { opacity: 0, transform: "translateY(-4px)" }], { duration: 120, easing: "ease-in", fill: "forwards" }));
  out[1].finished.then(() => {
    if (token !== captionToken) return;
    apply();
    out.forEach((a) => a.cancel());
    kids.forEach((el) => el.animate(rm ? [{ opacity: 0 }, { opacity: 1 }] : [{ opacity: 0, transform: "translateY(4px)" }, { opacity: 1, transform: "none" }], { duration: 180, easing: "cubic-bezier(0.23, 1, 0.32, 1)" }));
  }, () => {});
}
function setRail(ch) {
  chapterBtns.forEach((btn, i) => {
    const on = i === ch;
    btn.classList.toggle("active", on);
    btn.setAttribute("aria-selected", on ? "true" : "false");
    if (!on) fills[i].style.transform = "scaleX(0)";
  });
}
function railSubs() {
  chapterBtns.forEach((btn, i) => {
    const list = chapters[i];
    const def = lastPlayed[i] ?? (list.length ? list[cursor[i] % list.length] : null);
    const sub = btn.querySelector(".chapter-sub");
    const text = def ? def.sub : "No such event yet";
    if (sub.textContent !== text) sub.textContent = text;
    btn.disabled = !list.length;
  });
}

/* ───────── The director ───────── */
function toneOf(def) { return def.kind === "settled" ? "settled" : "revert"; }
function actingClass(def, on) {
  for (const [name, c] of callouts) c.el.classList.remove("is-acting", "is-revert");
  husk.el.classList.remove("is-acting");
  if (!on) return;
  const c = callouts.get(def.agent);
  if (c) c.el.classList.add(def.kind === "settled" ? "is-acting" : "is-revert");
}

function playShot(def, mode) {
  clearTimeout(resumeTimer);
  current = { def, mode, chapter: def.chapter };
  if (def.chapter != null) lastPlayed[def.chapter] = def;
  const live = mode === "live";
  if (def.chapter != null) setRail(def.chapter);
  actingClass(def, true);
  fillMobile(def, def.kind === "delist" ? huskState(def.rec, -1) : null);
  const first = def.kind === "delist" ? def.beats[0] : def;
  if (def.kind === "refusal") setFlash(def);
  setCaption({ stamp: stampFor(first.time, live), sentence: first.sentence, tone: toneOf(def) });
  srLive.textContent = (live ? "Live: " : "Replay, ") + t.stamp(first.time) + ". " + first.sentence;
  railSubs();
  const rec = def.kind === "delist" ? def.rec : null;
  if (rec) { fillHusk(rec, -1); stage.setHuskMass(def.agent, rec.agent.navUsd); }
  if (def.kind === "settled" && def.navBefore && def.navAfter) showNav(def.agent, def.navBefore, false);
  stage.play(def, {
    onFrame: (k) => { if (def.chapter != null) fills[def.chapter].style.transform = "scaleX(" + k.toFixed(3) + ")"; },
    onBeat: (i, beat) => {
      if (i === 0 || def.kind !== "delist") return;
      if (beat.kind === "haltRefusal") setFlash(beat);
      if (beat.kind === "payout") {
        setCaption({ stamp: stampFor(beat.time, live), sentence: beat.sentence, tone: "revert" });
        return;
      }
      setCaption({ stamp: stampFor(beat.time, live), sentence: beat.sentence, tone: "revert" });
      srLive.textContent = t.stamp(beat.time) + ". " + beat.sentence;
    },
    onPass: () => { if (def.kind === "settled" && def.navAfter) showNav(def.agent, def.navAfter, true); },
    onStep: (j, p) => {
      if (!rec) return;
      const s = fillHusk(rec, j);
      stage.setHuskMass(def.agent, s.remaining);
      fillMobile(def, s);
      const last = j === rec.payouts.length - 1 && rec.closed;
      const sentence = "Holder " + p.holdersPaid + " paid at " + f.px(p.perShare ?? rec.perShare) + " USDC a share: " + f.usd(p.paidUsd) + " USDC " + (last ? "paid to " + p.holdersPaid + " holders." : "paid in total.");
      setCaption({ stamp: p.time ? stampFor(p.time, live) : stampEl.textContent, sentence, tone: "revert" });
      srLive.textContent = (p.time ? t.stamp(p.time) + ". " : "") + s.holders + ": " + f.usd(p.paidUsd) + " USDC paid in total.";
    },
    onEnd: () => {
      actingClass(def, false);
      if (rec) { fillHusk(rec, null); stage.setHuskMass(def.agent, null); }
      if (def.kind === "settled" && def.navAfter) { const a = agentBy(state, def.agent); if (a) fillListedCallout(a); }
      if (def.chapter != null) fills[def.chapter].style.transform = "scaleX(1)";
      stage.after(SHOT.gap, advance);
    },
  });
}

function showNav(agent, v, animate) {
  const c = callouts.get(agent);
  if (!c) return;
  const put = (el, text) => (animate ? setNumber(el, text) : crossfade(el, text));
  if (v.premiumPct != null) put(c.prem, f.pct(v.premiumPct));
  if (v.sharePriceUsd != null) put(c.sh, f.px(v.sharePriceUsd));
  if (v.navPerShareUsd != null) put(c.nav, f.px(v.navPerShareUsd));
}

function setFlash(def) {
  $("ruleFlashTag").textContent = def.rule ? "CHARTER SHELL · RULE " + (def.rule.index + 1) + " BROKEN" : "CHARTER SHELL · RULE BROKEN";
  $("ruleFlashReason").textContent = def.reason;
  const code = $("ruleFlashCode");
  code.replaceChildren("revert", ...(("revert " + def.revert).length > 40 ? [document.createElement("br")] : []), (("revert " + def.revert).length > 40 ? "" : " ") + def.revert);
}


function advance() {
  if (liveQueue.length) { playShot(liveQueue.shift(), "live"); return; }
  for (let n = 1; n <= 4; n++) {
    const i = (chapterIdx + n) % 4;
    if (chapters[i].length) { chapterIdx = i; playShot(chapters[i][cursor[i]++ % chapters[i].length], "replay"); return; }
  }
}
// A shot cut short (a chapter tap or a live event) leaves the cards as the record stands now.
function endCurrent() {
  if (!current) return;
  const def = current.def;
  actingClass(def, false);
  if (def.kind === "delist" && def.rec) { fillHusk(def.rec, null); stage.setHuskMass(def.agent, null); }
  if (def.kind === "settled" && def.navAfter) { const a = agentBy(state, def.agent); if (a) fillListedCallout(a); }
}
function jump(i) {
  if (!chapters[i].length) return;
  stage.clearTimers();
  endCurrent();
  stage.stop();
  stage.resetView();
  liveQueue.length = 0;
  chapterIdx = i;
  playShot(chapters[i][cursor[i]++ % chapters[i].length], "replay");
}
function interruptLive(def) {
  if (!def) return;
  if (current?.mode === "live" && stage.running) { if (liveQueue.length < 6) liveQueue.push(def); return; }
  stage.clearTimers();
  endCurrent();
  stage.stop();
  playShot(def, "live");
}

chapterBtns.forEach((btn, i) => btn.addEventListener("click", () => jump(i)));
playBtn.addEventListener("click", () => {
  userPaused = !userPaused;
  stage.setPaused(userPaused);
  playBtn.textContent = userPaused ? "Play" : "Pause";
  playBtn.setAttribute("aria-pressed", userPaused ? "true" : "false");
  const now = stampEl.textContent.replace(/^PAUSED · /, "");
  stampEl.textContent = (userPaused ? "PAUSED · " : "") + now;
});
resetBtn.addEventListener("click", () => stage.resetView());

/* ───────── Below the stage ───────── */
const rowTemplate = document.querySelector('.leader-table tbody tr').cloneNode(true);
function renderLeaderboard() {
  const body = document.querySelector(".leader-table tbody");
  const rows = state.listed.slice().sort((a, b) => Number(b.premiumPct ?? -1e9) - Number(a.premiumPct ?? -1e9));
  const maxPrem = Math.max(0.01, ...rows.map((a) => Math.max(0, Number(a.premiumPct) || 0)));
  const existing = new Map($$("tr[data-agent]", body).map((tr) => [tr.dataset.agent, tr]));
  const out = rows.map((a) => {
    let tr = existing.get(a.label);
    const fresh = !tr || !tr.__bound;
    if (!tr) tr = rowTemplate.cloneNode(true);
    tr.dataset.agent = a.label;
    if (fresh) {
      tr.__bound = true;
      tr.addEventListener("click", () => openDrawerFor(a.name, tr));
      tr.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openDrawerFor(a.name, tr); } });
      const img = tr.querySelector(".avatar");
      const src = markSrc(a);
      const file = src ? src.split("/").pop() : null;
      if (!file || !img.src.endsWith("/" + file)) img.src = src ?? API + "/agents/" + a.name + "/avatar.svg";
      img.alt = a.label + " agent mark";
      img.width = 36; img.height = 36;
      tr.querySelector(".agent-id .dot").style.background = DOT[a.strategy?.id] ?? "var(--ink-muted)";
      tr.querySelector(".agent-id span:last-child").textContent = a.name;
      tr.querySelector(".agent-desc").textContent = a.strategy?.summary ?? "";
      const [price, nav, prem, ret, treas] = tr.querySelectorAll("td.mono");
      tr.__c = { price, nav, premText: prem.querySelector(".prem-wrap > span"), bar: prem.querySelector(".prem-bar-fill"), ret: ret.querySelector(".ret-stack > span:first-child"), bench: ret.querySelector(".ret-bench"), treas };
      tr.__c.bar.style.width = "100%"; tr.__c.bar.style.transformOrigin = "0 50%";
    }
    const c = tr.__c;
    const put = (el, text) => (fresh ? ((el.dataset.vmValue = text), (el.textContent = text)) : setNumber(el, text));
    put(c.price, f.px(a.sharePriceUsd) + " USDC");
    put(c.nav, f.px(a.navPerShareUsd));
    put(c.premText, f.pct(a.premiumPct));
    c.bar.style.transform = "scaleX(" + (Math.max(0, Number(a.premiumPct) || 0) / maxPrem).toFixed(3) + ")";
    const beat = Number(a.alphaPct) > 0;
    put(c.ret, f.pct(a.returnPct));
    c.ret.className = beat ? "val-lime" : "val-red";
    put(c.bench, "S&P 500 " + f.pct(a.spyReturnPct));
    put(c.treas, f.usd(a.navUsd) + " USDC");
    return tr;
  });
  const same = out.length === body.children.length && out.every((tr, i) => body.children[i] === tr);
  if (!same) body.replaceChildren(...out);
  const meta = document.querySelector("#leaderboard .section-meta");
  const nav = [...new Set(state.listed.map((a) => f.px(a.ipoPriceUsd, 3)))];
  meta.textContent = t.asOf(state.asOf?.time) + (nav.length === 1 ? " · LISTING NAV " + nav[0] + " USDC" : "");
}

function renderIpos() {
  const panel = document.querySelector(".ipos-panel");
  const title = panel.querySelector(".ipos-title"), desc = panel.querySelector(".ipos-desc"), pill = panel.querySelector(".status-pill");
  const running = (state.ipos ?? []).filter((i) => ["scheduled", "auction", "ended"].includes(i.status));
  pill.textContent = running.length + " ACTIVE";
  if (!running.length) { title.textContent = "None running right now."; desc.textContent = "A running auction shows its clearing price, USDC raised, bidders and time left."; return; }
  const i = running[0];
  const left = Math.max(0, Date.parse(i.endsAt) - Date.now());
  const mins = Math.round(left / 60000);
  title.textContent = labelOf(i.agent) + (i.status === "auction" ? " · clearing " + f.px(i.clearingPriceUsd) + " USDC" : i.status === "scheduled" ? " · starts " + t.stamp(i.startsAt) : " · ended, listing next");
  desc.textContent = f.usd(i.raisedUsd) + " USDC raised from " + i.bidders + " bidder" + (i.bidders === 1 ? "" : "s") + (i.status === "auction" ? " · " + (mins >= 1 ? mins + " min left" : "under a minute left") : "") + (running.length > 1 ? " · " + (running.length - 1) + " more running" : "");
}

const activityTemplate = document.querySelector(".activity-card").cloneNode(true);
function renderActivity() {
  const grid = document.querySelector(".activity-grid");
  const fillsBy = new Map();
  for (const tr of allTrades(state)) if ((tr.status === "filled" || tr.status === "approved") && tr.path !== "liquidation" && state.listed.some((a) => a.name === tr.agent) && !fillsBy.has(tr.agent)) fillsBy.set(tr.agent, tr);
  const cards = [...fillsBy.values()].slice(0, 4).map((tr) => {
    const el = activityTemplate.cloneNode(true);
    const label = labelOf(tr.agent);
    el.dataset.agent = label;
    el.querySelector(".trade-tag").textContent = tr.side.toUpperCase() + " · SETTLED · " + t.stamp(tr.time);
    el.querySelector(".activity-top .val-muted").textContent = tr.agent;
    el.querySelector(".activity-action").textContent = fillWords(tr).replace(/^./, (c) => c.toUpperCase());
    el.querySelector(".activity-reason").textContent = hasRationale(tr) ? "“" + tr.reason.trim() + "”" : "Settled inside " + label + "'s on-chain treasury charter on Sepolia.";
    el.addEventListener("click", () => openDrawerFor(tr.agent, el));
    el.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openDrawerFor(tr.agent, el); } });
    return el;
  });
  grid.replaceChildren(...cards);
}

const refusalTemplate = document.querySelector(".refusal-card").cloneNode(true);
function renderRefusals() {
  const grid = document.querySelector(".refusals-grid");
  const byCode = new Map();
  for (const tr of allTrades(state)) if (tr.status === "refused" && tr.refusal && !byCode.has(tr.refusal.code)) byCode.set(tr.refusal.code, tr);
  const cards = [...byCode.values()].slice(0, 3).map((tr) => {
    const el = refusalTemplate.cloneNode(true);
    el.querySelector(".refusal-agent").textContent = tr.agent + " · " + t.stamp(tr.time);
    el.querySelector(".refusal-struck").textContent = triedWords(tr);
    el.querySelector(".refusal-reason").textContent = tr.refusal.message;
    el.querySelector(".refusal-revert").textContent = "revert " + tr.refusal.revert;
    return el;
  });
  grid.replaceChildren(...cards);
}

function renderDelisted() {
  const section = $("delisted");
  const a = state.shelf.find((x) => x.delisting);
  if (!a) { section.hidden = true; return; }
  section.hidden = false;
  const rec = delistRecord(state, a);
  const card = section.querySelector(".delisting-card");
  const img = card.querySelector(".avatar");
  if (!img.src.endsWith("/6.jpg")) img.src = "/motion/img/6.jpg";
  img.alt = rec.label + " delisted mark";
  const halted = a.sharePriceUsd == null;
  card.querySelector(".delisting-head .mono").textContent = [halted ? "POOL HALTED" : null, rec.nameRemovedAt ? "ENS REMOVED" : null, !halted && !rec.nameRemovedAt ? "DELISTED" : null].filter(Boolean).join(" · ");
  card.querySelector(".delisting-title").textContent = a.name;
  const sale = rec.sales[0];
  const last = rec.payouts.at(-1);
  const s = (x) => "<strong>" + esc(x) + "</strong>";
  card.querySelector(".delisting-body").innerHTML =
    "At " + s(t.prose(rec.d.triggeredAt)) + ", " + esc(a.name) + " fell to a NAV per share of " + s((rec.navAtTrigger ?? "—") + " USDC") + ", below its charter's floor. It was delisted and its share pool halted." +
    (sale ? " At " + s(t.clock(sale.time)) + ", the guardian sold " + s(f.qty(sale.quantity) + " " + sale.symbol + " for " + f.amount(sale.notionalUsd) + " USDC") + "." : "") +
    (last ? " Holders redeemed at " + s(f.px(rec.perShare) + " USDC") + " a share: " + s(f.usd(last.paidUsd) + " USDC") + " was paid to " + s(last.holdersPaid + " holder" + (last.holdersPaid === 1 ? "" : "s")) + "." : "") +
    (rec.nameRemovedAt ? " Its ENS name was removed at " + s(t.clock(rec.nameRemovedAt)) + (rec.replacement ? ", and " + s(labelOf(rec.replacement)) + " replaced it." : ".") : "");
  const rows = [];
  rows.push([rec.d.triggeredAt, "Delisted", "NAV " + (rec.navAtTrigger ?? "—") + " USDC · pool halted"]);
  for (const tr of rec.halted) rows.push([tr.time, "Refused", f.usd(tr.notionalUsd) + " USDC " + tr.symbol + " · " + revertName(tr.refusal.revert)]);
  for (const tr of rec.sales) rows.push([tr.time, "Guardian", "Sold " + f.qty(tr.quantity) + " " + tr.symbol + " for " + f.amount(tr.notionalUsd) + " USDC"]);
  if (rec.opened?.time) rows.push([rec.opened.time, "Redemption", "Opened at " + f.px(rec.opened.perShare) + " USDC a share"]);
  rec.payouts.forEach((p, i) => { if (p.time) rows.push([p.time, "Holder " + p.holdersPaid, rec.closed && i === rec.payouts.length - 1 ? f.usd(p.paidUsd) + " USDC paid to " + p.holdersPaid + " holders" : f.usd(p.paidUsd) + " USDC paid in total"]); });
  if (rec.nameRemovedAt) rows.push([rec.nameRemovedAt, "ENS", "Name removed"]);
  rows.sort((x, y) => Date.parse(x[0]) - Date.parse(y[0]));
  card.querySelector(".delisting-ledger").innerHTML = rows.map(([tm, what, val]) => '<div class="ledger-row"><span>' + esc(t.row(tm) + " · " + what) + "</span><strong>" + esc(val) + "</strong></div>").join("");
  const d0 = t.day(rows[0][0]), d1 = t.day(rows.at(-1)[0]);
  section.querySelector(".section-meta").textContent = (d0.MON === d1.MON && d0.year === d1.year ? (d0.day === d1.day ? d0.day : d0.day + "–" + d1.day) + " " + d0.MON + " " + d0.year : d0.day + " " + d0.MON + " – " + d1.day + " " + d1.MON + " " + d1.year) + " · IST";
}

const tapeTemplate = document.querySelector(".tape-entry").cloneNode(true);
function tapeEl(e) {
  const el = tapeTemplate.cloneNode(true);
  el.dataset.key = e.key;
  el.replaceChildren();
  const pill = document.createElement("span"); pill.className = "tape-pill " + e.tone; pill.textContent = e.pill;
  const when = document.createElement("span"); when.textContent = t.stamp(e.time);
  const who = document.createElement("strong"); who.textContent = e.agent;
  const what = document.createElement("span"); what.textContent = e.text;
  el.append(pill, when, who, what);
  return el;
}
function renderTape() {
  const track = document.querySelector(".tape-track");
  const label = track.querySelector(".tape-label");
  const entries = tapeEntries(state);
  const have = new Map($$(".tape-entry", track).map((el) => [el.dataset.key, el]));
  const els = entries.map((e) => have.get(e.key) ?? tapeEl(e));
  const same = els.length === track.children.length - 1 && els.every((el, i) => track.children[i + 1] === el);
  if (!same) track.replaceChildren(label, ...els);
}

/* ───────── The agent drawer ───────── */
const backdrop = $("drawerBackdrop");
const drawer = backdrop.querySelector(".drawer");
let drawerAgent = null, opener = null;
function fillDrawer(name) {
  const a = agentBy(state, name);
  if (!a) return;
  $("drawerTitle").textContent = a.name;
  $("drawerDesc").textContent = a.strategy?.summary ?? "";
  const put = (id, text) => { const el = $(id); if (drawerAgent === name && el.dataset.vmValue) setNumber(el, text); else { el.textContent = text; el.dataset.vmValue = text; } };
  put("dPrice", a.sharePriceUsd == null ? "— (pool halted)" : f.px(a.sharePriceUsd) + " USDC");
  put("dNav", f.px(a.navPerShareUsd) + " USDC");
  put("dPrem", f.pct(a.premiumPct));
  $("dPrem").classList.toggle("val-red", Number(a.premiumPct) < 0);
  put("dRet", f.pct(a.returnPct) + " vs " + f.pct(a.spyReturnPct));
  put("dTreasury", f.usd(a.navUsd) + " USDC");
  put("dIpo", state.clearing[a.name] ? f.px(state.clearing[a.name]) + " USDC" : "—");
  const lines = state.charters[a.name]?.plain ?? [];
  $("dCharter").replaceChildren(...lines.map((l) => { const li = document.createElement("li"); li.textContent = l; return li; }));
}
function openDrawerFor(name, from) {
  const a = agentBy(state, name);
  if (!a) return;
  if (a.status && a.status !== "listed") { $("delisted").scrollIntoView({ behavior: reduced() ? "auto" : "smooth" }); return; }
  opener = from ?? document.activeElement;
  drawerAgent = null;
  fillDrawer(name);
  drawerAgent = name;
  backdrop.classList.add("open");
  drawer.scrollTop = 0;
  backdrop.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200, easing: "ease-out" });
  if (!reduced()) drawer.animate([{ transform: "translateX(24px)" }, { transform: "none" }], { duration: 260, easing: "cubic-bezier(0.23, 1, 0.32, 1)" });
  $("drawerClose").focus({ preventScroll: true });
}
function closeDrawer() {
  if (!backdrop.classList.contains("open")) return;
  const fade = backdrop.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 150, easing: "ease-in", fill: "forwards" });
  fade.finished.then(() => { backdrop.classList.remove("open"); fade.cancel(); drawerAgent = null; opener?.focus?.({ preventScroll: true }); }, () => {});
}
$("drawerClose").addEventListener("click", closeDrawer);
backdrop.addEventListener("click", (e) => { if (e.target === backdrop) closeDrawer(); });
document.addEventListener("keydown", (e) => {
  if (!backdrop.classList.contains("open")) return;
  if (e.key === "Escape") { e.preventDefault(); closeDrawer(); }
  if (e.key === "Tab") {
    const focusables = $$("button, a[href], [tabindex]:not([tabindex='-1'])", drawer).filter((x) => !x.disabled);
    const first = focusables[0], last = focusables.at(-1);
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  }
});
drawer.querySelector(".quote-btn").addEventListener("click", () => { if (drawerAgent) location.href = SITE + "/agents/" + labelOf(drawerAgent); });

/* ───────── Render everything ───────── */
function renderAll({ animate = false } = {}) {
  const husks = state.shelf.filter((a) => a.delisting).map((a) => ({ name: a.name, label: a.label, holders: a.delisting.redemption?.holdersPaid ?? 0, navUsd: a.navUsd }));
  stage.setAgents(state.listed, husks);
  for (const a of state.listed) fillListedCallout(a, { animate });
  for (const [name, c] of callouts) if (!state.listed.some((a) => a.name === name)) { c.el.style.opacity = "0"; }
  const huskAgent = state.shelf.find((a) => a.delisting);
  if (huskAgent) { stage.attachCallout(huskAgent.name, husk.el); if (!(current?.def.kind === "delist" && stage.running)) fillHusk(delistRecord(state, huskAgent), null, { animate }); }
  else husk.el.style.display = "none";
  renderLeaderboard();
  renderIpos();
  renderActivity();
  renderRefusals();
  renderDelisted();
  renderTape();
  chapters = buildChapters(state);
  railSubs();
}

/* ───────── Live ───────── */
let refreshTimer = 0;
let lastEventAt = 0;
// A refresh replaces the page's state with a fresh read, so it never reads before EVENT_REFRESH_MS has passed since
// the last live event the page applied: an earlier copy could predate that event and roll it back.
function scheduleRefresh(ms = 1500) {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(async () => {
    const wait = lastEventAt + EVENT_REFRESH_MS - Date.now();
    if (wait > 0) return scheduleRefresh(wait);
    try {
      const next = await loadMarket();
      next.navLog = mergeLogs(state.navLog, next.navLog);
      state = next;
      renderAll({ animate: true });
      snapshot.write("directed", state);
    } catch (err) { console.warn("[directed] refresh failed", err); }
  }, ms);
}
const mergeLogs = (a, b) => { const out = { ...a }; for (const [k, v] of Object.entries(b)) { const seen = new Set((out[k] ?? []).map((e) => e.seq)); out[k] = [...(out[k] ?? []), ...v.filter((e) => !seen.has(e.seq))].sort((x, y) => x.seq - y.seq); } return out; };

function onEvent(ev) {
  const e = normalize(ev, state);
  if (!e) return;
  lastEventAt = Date.now();
  if (e.kind === "nav") {
    (state.navLog[e.agent] ??= []).push(ev);
    const a = applyNav(state, e);
    if (!a) return;
    if (e.returnPct != null && e.alphaPct != null) a.spyReturnPct = Math.round((e.returnPct - e.alphaPct) * 100) / 100;
    if (ev.data?.nav?.navUsd != null) a.navUsd = ev.data.nav.navUsd;
    state.asOf = { ...(state.asOf ?? {}), time: ev.time };
    fillListedCallout(a);
    stage.setNumbers(a.name, a);
    renderLeaderboard();
    if (drawerAgent === a.name) fillDrawer(a.name);
    if (current?.def.agent === a.name) fillMobile(current.def);
    return;
  }
  if (e.kind === "fill" || e.kind === "refusal") {
    applyTrade(state, e);
    renderTape(); renderActivity(); renderRefusals();
    chapters = buildChapters(state);
    railSubs();
    const tr = e.trade;
    if (Number(tr.quantity) > 0) interruptLive(e.kind === "fill" ? settledShot(state, tr, { live: true }) : refusalShot(state, tr, { live: true }));
    return;
  }
  if (e.kind === "delist") {
    const a = state.shelf.find((x) => x.name === e.agent);
    if (a) a.delisting = e.delisting;
    (state.delistLog[e.agent] ??= []).push(ev);
    const agent = agentBy(state, e.agent);
    if (agent?.delisting) {
      renderDelisted(); renderTape();
      interruptLive(delistShot(state, agent, { live: true, step: e.step }));
    }
    scheduleRefresh(EVENT_REFRESH_MS);
    return;
  }
  if (e.kind === "agent" || e.kind === "reset") scheduleRefresh(EVENT_REFRESH_MS);
}

// A handle for the proof scripts: pause, jump to a chapter and read what the stage shows.
window.directed = { stage, jump, get state() { return state; }, get current() { return current; }, onEvent };

/* ───────── Start ───────── */
function begin() {
  document.documentElement.classList.remove("dm-pending");
  if (!current) {
    chapterIdx = 0; // the replay opens on chapter 02, the limit refusal, as Juice drew it
    advance();
  }
}

const cached = snapshot.read("directed");
if (cached) { state = cached; renderAll(); begin(); }
try {
  const fresh = await loadMarket();
  const first = !state;
  if (state) fresh.navLog = mergeLogs(state.navLog ?? {}, fresh.navLog);
  state = fresh;
  renderAll({ animate: !first });
  snapshot.write("directed", state);
  if (first) begin();
  connect({ after: state.last, onEvent, onStatus: (s) => { wrap.dataset.live = s; } });
  setInterval(() => scheduleRefresh(0), 5 * 60 * 1000);
} catch (err) {
  console.warn("[directed] the API did not answer", err);
  if (!state) {
    document.documentElement.classList.remove("dm-pending");
    stampEl.textContent = "OFFLINE";
    sentenceEl.textContent = "The VouchMarket API did not answer. The field fills in when it does.";
    setTimeout(() => location.reload(), 15000);
  }
}
