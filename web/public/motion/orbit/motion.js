// The orbit page: Juice's markup bound to the live VouchMarket API, with the WebGL field as its hero.
// Data, the live stream and the agent drawer come from the shared motion module; the field, its labels
// and the replay choreography are this page's own.
import { get, load, connect, loadDetail, cachedDetail, createDrawer, registerDrawer, snapshot, SITE, EASE_OUT, EASE_IN_OUT } from "../lib/live.js";
import { createField, delistSeconds } from "./field.js";
import { dedupeFills } from "../lib/records.js";
import { pct, usd, px4, notional, qty, tone, istDate, istDateTitle, istTime, istClock, revertShort, revertName, labelOf, stripPeriod, countWord } from "./fmt.js";

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const reducedMQ = matchMedia("(prefers-reduced-motion: reduce)");
const reduced = () => reducedMQ.matches;

const css = getComputedStyle(document.documentElement);
const cssVar = (n, fallback) => css.getPropertyValue(n).trim() || fallback;
const palette = {
  ink: cssVar("--ink-primary", "#e9e7e9"),
  muted: cssVar("--ink-muted", "#928691"),
  lime: cssVar("--lime", "#b7ff50"),
  red: cssVar("--red-refusal", "#ff5c6c"),
  husk: "#2a1216",
};
const DOT_VARS = { "ai-bull": "--dot-aibull", "momentum-v2": "--dot-momentum", fedwatch: "--dot-fedwatch" };
const isOff = (a) => a.status === "closed" || a.status === "delisting" || a.status === "redeemable" || !!a.delisting;
const colorOf = (a) => (isOff(a) ? palette.red : cssVar(DOT_VARS[a.label] || "", "") || palette.muted);
const dotVar = (a) => (DOT_VARS[a.label] ? "var(" + DOT_VARS[a.label] + ")" : isOff(a) ? "var(--red-refusal)" : "var(--ink-muted)");

// ── Number morphs: a digit roll between two real values; a short crossfade under reduced motion. ──
// (The page writes negatives with Juice's U+2212 minus, so the direction comes from the values themselves.)
function setText(el, text, { roll = true, dir = 0 } = {}) {
  if (!el) return;
  const prev = el.dataset.v;
  if (prev === text) return;
  el.dataset.v = text;
  if (prev === undefined || !roll || !el.isConnected) {
    el.textContent = text;
    return;
  }
  if (reduced() || prev.length !== text.length) {
    el.textContent = text;
    el.animate([{ opacity: 0.35 }, { opacity: 1 }], { duration: 180, easing: "ease-out" });
    return;
  }
  const up = dir ? dir > 0 : text > prev;
  el.textContent = "";
  let k = 0;
  const anims = [];
  for (let i = 0; i < text.length; i++) {
    if (prev[i] === text[i]) {
      el.append(text[i]);
      continue;
    }
    const cell = document.createElement("span");
    cell.className = "roll";
    const col = document.createElement("span");
    col.className = "roll-col";
    const a = document.createElement("span");
    const b = document.createElement("span");
    a.textContent = up ? prev[i] : text[i];
    b.textContent = up ? text[i] : prev[i];
    col.append(a, b);
    cell.append(col);
    el.append(cell);
    const frames = up ? [{ transform: "translateY(0)" }, { transform: "translateY(-50%)" }] : [{ transform: "translateY(-50%)" }, { transform: "translateY(0)" }];
    anims.push(col.animate(frames, { duration: 300, delay: k++ * 28, easing: EASE_OUT, fill: "both" }));
  }
  Promise.all(anims.map((x) => x.finished)).then(
    () => el.dataset.v === text && (el.textContent = text),
    () => {},
  );
}
const numDir = (a, b) => Math.sign((Number(b) || 0) - (Number(a) || 0));

// ── A live card enters at the front of a row of cards. No card box moves: each card's content steps one
// slot along and slides in from its old slot by transform, and the row keeps its height, so nothing shifts. ──
function shiftIn(grid, card) {
  const slots = [...grid.children];
  if (!slots.length) {
    grid.append(card);
    return;
  }
  const before = slots.map((s) => s.getBoundingClientRect());
  const h0 = grid.offsetHeight;
  for (let i = slots.length - 1; i > 0; i--) {
    slots[i].replaceChildren(...slots[i - 1].childNodes);
    slots[i].dataset.trade = slots[i - 1].dataset.trade || "";
  }
  slots[0].replaceChildren(...card.childNodes);
  slots[0].dataset.trade = card.dataset.trade || "";
  if (grid.offsetHeight < h0) grid.style.minHeight = h0 + "px";
  if (reduced()) {
    slots[0].animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200, easing: "ease-out" });
    return;
  }
  slots.forEach((s, i) => {
    if (i === 0) {
      s.animate([{ opacity: 0, transform: "scale(0.97)" }, { opacity: 1, transform: "none" }], { duration: 260, delay: 80, easing: EASE_OUT, fill: "backwards" });
      return;
    }
    const a = before[i - 1];
    const b = before[i];
    s.animate([{ transform: "translate(" + (a.left - b.left) + "px, " + (a.top - b.top) + "px)" }, { transform: "none" }], { duration: 340, easing: EASE_IN_OUT });
  });
}

// ── State ──
const S = { listed: [], closed: [], trades: {}, charters: {}, payouts: {}, iposActive: [], iposCleared: [], asOf: null, last: null, ev: null, seenTrades: new Set() };
const byName = (name) => S.listed.find((a) => a.name === name) || S.closed.find((a) => a.name === name) || null;
const autoLimit = (name) => S.charters[name]?.autoLimitUsd ?? null;
const OFF_MARKET = "/agents?status=delisting,redeemable,closed";

// Each redemption a delisting's events record, oldest first: the running paid total and holder count after
// it, the shares redeemed so far, and when it landed.
function payoutsOf(events) {
  const out = [];
  let held = 0;
  for (const e of [...events].sort((a, b) => a.seq - b.seq)) {
    const r = e.data?.redemption;
    if (!r || !(r.holdersPaid > held)) continue;
    out.push({ time: e.time, paidUsd: r.paidUsd, holdersPaid: r.holdersPaid, redeemedShares: r.redeemedShares, remainingShares: r.remainingShares, payoutPerShareUsd: r.payoutPerShareUsd });
    held = r.holdersPaid;
  }
  return out;
}
const payoutsRead = (a) =>
  a.delisting ? get("/events?types=delisting&agent=" + encodeURIComponent(a.name) + "&after=0&limit=200").then((x) => payoutsOf(x.data.events || []), () => []) : Promise.resolve([]);

// The whole market state the page renders: the shared load() plus what only this page shows, the
// delisted agents' trades (the guardian's liquidation) and the IPOs that cleared, read alongside it.
async function loadAll() {
  const offRead = get(OFF_MARKET).then(
    async (r) => {
      const off = r.data;
      const [trades, charters, payouts] = await Promise.all([
        Promise.all(off.map((a) => get("/agents/" + a.name + "/trades?limit=50").then((x) => dedupeFills(x.data), () => []))),
        Promise.all(off.map((a) => get("/agents/" + a.name + "/charter").then((x) => x.data, () => null))),
        Promise.all(off.map(payoutsRead)),
      ]);
      return { off, trades, charters, payouts };
    },
    () => ({ off: [], trades: [], charters: [], payouts: [] }),
  );
  const [st, offR, cleared] = await Promise.all([load(), offRead, get("/ipos?status=listed").then((r) => r.data, () => [])]);
  const payouts = {};
  offR.off.forEach((a, i) => {
    st.trades[a.name] = offR.trades[i];
    st.charters[a.name] = offR.charters[i];
    payouts[a.name] = offR.payouts[i];
  });
  return { asOf: st.asOf, listed: st.listed, closed: offR.off, trades: st.trades, charters: st.charters, payouts, iposActive: st.ipos || [], iposCleared: cleared, last: st.last };
}

// This tab's last read, kept by the shared module for 10 minutes, so a reload paints the real page at once.
const SNAPSHOT = "orbit";
const saveSnapshot = () =>
  snapshot.write(SNAPSHOT, { asOf: S.asOf, listed: S.listed, closed: S.closed, trades: S.trades, charters: S.charters, payouts: S.payouts, iposActive: S.iposActive, iposCleared: S.iposCleared, last: S.last });

// The four Juice replay chips, resolved to the real events they name.
function replayEvents() {
  const all = [...S.listed, ...S.closed];
  const tradesOf = (name) => S.trades[name] || [];
  const everyTrade = all.flatMap((a) => tradesOf(a.name));
  const newest = (list) => list.slice().sort((a, b) => Date.parse(b.time) - Date.parse(a.time))[0] || null;
  const prefer = (agent, pick) => newest(tradesOf(agent).filter(pick)) || newest(everyTrade.filter(pick));
  const aiBull = all.find((a) => a.label === "ai-bull")?.name || "ai-bull.vouchmarket.eth";
  const fill =
    prefer(aiBull, (t) => t.status === "filled" && t.side === "buy" && t.symbol === "tANT") ||
    newest(everyTrade.filter((t) => t.status === "filled"));
  const overLimit = prefer(aiBull, (t) => t.status === "refused" && t.refusal?.code === "over_limit");
  const notInCharter = prefer(aiBull, (t) => t.status === "refused" && t.refusal?.code === "asset_not_allowed");
  const delisted = S.closed
    .filter((a) => a.delisting)
    .sort((a, b) => Date.parse(b.delisting.triggeredAt) - Date.parse(a.delisting.triggeredAt))[0] || null;
  const liquidation = delisted ? newest(tradesOf(delisted.name).filter((t) => t.path === "liquidation" && t.status === "filled")) : null;
  return { fill, overLimit, notInCharter, delisted, liquidation };
}

// NAV per share at the trigger, as the delisting message states it ("NAV per share fell to 1.0842 USDC ...").
function triggerNav(delisting) {
  const m = /fell to ([0-9]+(?:\.[0-9]+)?) USDC/.exec(delisting?.message || "");
  return m ? m[1] : null;
}

// ── DOM ──
const stage = $("#spatialStage");
const fieldEl = $("#spatialField");
const hudMode = $("#hudMode");
const hudModeText = $("#hudModeText");
const hudStatus = $("#hudStatus");
const hudLive = $("#hudLive");
const chips = $$(".replay-btn");
const legend = $(".spatial-legend");
const HINT = hudStatus.textContent;

function obstacles() {
  const fr = fieldEl.getBoundingClientRect();
  const rects = [];
  let top = 0;
  let bottom = 0;
  for (const el of [hudMode, hudStatus, ...chips, legend]) {
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) continue;
    const x = r.left - fr.left;
    const y = r.top - fr.top;
    if (y >= fr.height || y + r.height <= 0 || x >= fr.width || x + r.width <= 0) continue;
    rects.push({ x, y, w: r.width, h: r.height });
    if (y + r.height / 2 < fr.height / 2) top = Math.max(top, y + r.height);
    else bottom = Math.max(bottom, fr.height - y);
  }
  return { top: top ? top + 8 : 0, bottom: bottom ? bottom + 8 : 0, rects };
}

const field = createField({
  field: fieldEl,
  canvas: $("#spatialCanvas"),
  labelLayer: $("#spatialLabels"),
  palette,
  getObstacles: obstacles,
  onPick: (name) => pickAgent(name),
  onHold: (on) => setHold("drag", on),
});
new ResizeObserver(() => field.refresh()).observe($(".spatial-hud-top"));
new ResizeObserver(() => field.refresh()).observe($(".spatial-hud-bottom"));
new ResizeObserver(() => field.refresh()).observe(hudMode);
new ResizeObserver(() => fieldEl.classList.toggle("is-narrow", fieldEl.clientWidth < 560)).observe(fieldEl);

// ── Body labels ──
function renderLabel(a, roll) {
  const el = field.labelOf(a.name);
  if (!el) return;
  const name = $(".bl-name", el);
  const sub = $(".bl-sub", el);
  const off = isOff(a);
  if (!name.dataset.ready) {
    name.dataset.ready = "1";
    name.dataset.vt = "name";
    name.textContent = off ? a.label + " (delisted)" : a.label;
    el.setAttribute("aria-label", off ? "Replay " + a.label + "'s delisting" : "Open " + a.name);
    if (off) {
      const d = a.delisting;
      const nav = triggerNav(d);
      const r = d?.redemption;
      const parts = [nav ? "NAV " + nav : null, r ? r.holdersPaid + " holders paid " + usd(r.paidUsd) : null].filter(Boolean);
      sub.innerHTML = parts.map((p) => '<span class="bl-part">' + esc(p) + "</span>").join('<span class="bl-sep"> · </span>');
    } else {
      sub.innerHTML = '<span class="bl-part"><span class="num" data-k="prem"></span> prem</span><span class="bl-sep"> · </span><span class="bl-part"><span class="num" data-k="ret"></span> vs <span class="num" data-k="spy"></span></span>';
    }
    el.addEventListener("pointerenter", () => !off && loadDetail(a.name), { once: true });
  }
  if (!off) {
    const prev = el.__a;
    el.__a = { ...a };
    setText($('[data-k="prem"]', sub), pct(a.premiumPct), { roll, dir: numDir(prev?.premiumPct, a.premiumPct) });
    setText($('[data-k="ret"]', sub), pct(a.returnPct), { roll, dir: numDir(prev?.returnPct, a.returnPct) });
    setText($('[data-k="spy"]', sub), pct(a.spyReturnPct), { roll, dir: numDir(prev?.spyReturnPct, a.spyReturnPct) });
  }
}

// ── Leaderboard ──
const tbody = $(".leader-table tbody");
function rowHTML(a) {
  return (
    '<td><div class="agent-id"><span class="dot" data-vt="mark" style="background: ' + dotVar(a) + ';"></span><span class="agent-name"><span class="n-label" data-vt="name">' + esc(a.label) + "</span>" + esc(a.name.slice(a.label.length)) + "</span></div>" +
    '<div class="agent-desc">' + esc(a.strategy?.summary || "") + "</div></td>" +
    '<td class="mono" data-label="SHARE PRICE"><span class="num" data-k="price"></span> USDC</td>' +
    '<td class="mono" data-label="NAV / SHARE"><span class="num" data-k="nav"></span></td>' +
    '<td class="mono" data-k="premCell" data-label="PREMIUM"><span class="num" data-k="prem"></span></td>' +
    '<td class="mono"><span class="num" data-k="ret" data-label="RETURN"></span> <span class="val-muted" data-label="S&amp;P 500"><span class="vs">vs </span><span class="num" data-k="spy"></span></span></td>' +
    '<td class="mono" data-label="TREASURY"><span class="num" data-k="treasury"></span> USDC</td>'
  );
}
function renderTable(roll) {
  const rows = new Map($$("tr[data-agent]", tbody).map((tr) => [tr.dataset.agent, tr]));
  const order = S.listed.map((a) => a.name);
  const firstRects = new Map([...rows.values()].map((tr) => [tr, tr.getBoundingClientRect()]));
  let reordered = false;
  if (!rows.size) tbody.innerHTML = "";
  for (const a of S.listed) {
    let tr = rows.get(a.name);
    if (!tr) {
      tr = document.createElement("tr");
      tr.dataset.agent = a.name;
      tr.tabIndex = 0;
      tr.setAttribute("aria-label", "Open " + a.name);
      tr.innerHTML = rowHTML(a);
      tr.addEventListener("click", () => openAgent(a.name, tr));
      tr.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          openAgent(a.name, tr);
        }
      });
      tr.addEventListener("pointerenter", () => loadDetail(a.name), { once: true });
      rows.set(a.name, tr);
    }
    const prev = tr.__a;
    tr.__a = { ...a };
    setText($('[data-k="price"]', tr), px4(a.sharePriceUsd), { roll, dir: numDir(prev?.sharePriceUsd, a.sharePriceUsd) });
    setText($('[data-k="nav"]', tr), px4(a.navPerShareUsd), { roll, dir: numDir(prev?.navPerShareUsd, a.navPerShareUsd) });
    const prem = $('[data-k="prem"]', tr);
    $('[data-k="premCell"]', tr).className = "mono " + tone(a.premiumPct);
    setText(prem, pct(a.premiumPct), { roll, dir: numDir(prev?.premiumPct, a.premiumPct) });
    const ret = $('[data-k="ret"]', tr);
    ret.className = "num " + tone(a.returnPct);
    setText(ret, pct(a.returnPct), { roll, dir: numDir(prev?.returnPct, a.returnPct) });
    setText($('[data-k="spy"]', tr), pct(a.spyReturnPct), { roll, dir: numDir(prev?.spyReturnPct, a.spyReturnPct) });
    setText($('[data-k="treasury"]', tr), usd(a.navUsd), { roll, dir: numDir(prev?.navUsd, a.navUsd) });
  }
  const current = $$("tr[data-agent]", tbody).map((tr) => tr.dataset.agent);
  if (current.join() !== order.join()) {
    reordered = current.length > 0;
    for (const name of order) tbody.append(rows.get(name));
    for (const [name, tr] of rows) if (!order.includes(name)) tr.remove();
  }
  if (reordered && !reduced()) {
    for (const [tr, a] of firstRects) {
      if (!tr.isConnected) continue;
      const dy = a.top - tr.getBoundingClientRect().top;
      if (dy) tr.animate([{ transform: "translateY(" + dy + "px)" }, { transform: "none" }], { duration: 340, easing: EASE_IN_OUT });
    }
  }
}

function renderLeaderMeta() {
  const t = S.ev?.time || S.asOf?.time;
  const ipo = [...new Set(S.listed.map((a) => Number(a.ipoPriceUsd)).sort((x, y) => x - y).map(px4))];
  const ipoText = ipo.length === 1 ? ipo[0] : ipo.length ? ipo[0] + "–" + ipo[ipo.length - 1] : "–";
  const parts = [t ? istTime(t) : null, t ? istDate(t) : null, "NAV / SHARE AT LISTING " + ipoText + " USDC"].filter(Boolean);
  $("#lbMeta").textContent = parts.map((p) => p.replace(/ /g, "\u00a0")).join(" · ");
}

// ── IPOs ──
function renderIpos() {
  const active = S.iposActive;
  const listedNames = new Set(S.listed.map((a) => a.name));
  const cleared = S.iposCleared.filter((i) => listedNames.has(i.agent) && i.result?.finalPriceUsd);
  const finals = cleared.map((i) => Number(i.result.finalPriceUsd)).sort((a, b) => a - b);
  let clearedText = "";
  if (finals.length) {
    const n = finals.length;
    const price = finals[0] === finals[n - 1] ? "at " + px4(finals[0]) + " USDC" : "between " + px4(finals[0]) + " and " + px4(finals[n - 1]) + " USDC";
    clearedText = n === 1 ? "The one listed agent cleared " + price + " and trades in a Uniswap v4 pool." : "All " + countWord(n) + " listed agents cleared " + price + " and trade in Uniswap v4 pools.";
  }
  if (!active.length) {
    $("#ipoTitle").textContent = "No IPO auctions running right now.";
    $("#ipoDesc").textContent = "A running auction shows its clearing price, USDC raised, bidders and time left. " + clearedText;
  } else {
    $("#ipoTitle").textContent = active.length + " IPO auction" + (active.length > 1 ? "s" : "") + " running right now.";
    $("#ipoDesc").textContent =
      active
        .map((i) => labelOf(i.agent) + ": " + (i.clearingPriceUsd ? "clearing " + px4(i.clearingPriceUsd) + " USDC, " : "") + usd(i.raisedUsd) + " USDC raised, " + i.bidders + " bidders, " + (i.status === "scheduled" ? "starts " + istTime(i.startsAt) : "ends " + istTime(i.endsAt)) + ".")
        .join(" ") + (clearedText ? " " + clearedText : "");
  }
  $("#ipoPill").textContent = active.length + " ACTIVE";
}

// ── Recent activity ──
const tradeAction = (t) => (t.side === "buy" ? "Bought " : "Sold ") + qty(t.quantity) + " " + t.symbol + " for " + notional(t.notionalUsd) + " USDC at " + usd(t.fillPriceUsd);
function tradeReason(t) {
  if (/^(Bought|Sold) /.test(t.reason || "")) {
    const lim = autoLimit(t.agent);
    if (t.path === "auto" && lim) return "Settled inside the " + notional(lim) + " USDC automatic charter limit.";
  }
  return t.reason || "";
}
function activityCard(t) {
  const el = document.createElement("div");
  el.className = "activity-card";
  el.dataset.trade = t.id;
  el.innerHTML =
    '<div class="activity-top"><span class="trade-tag">' + esc(t.side.toUpperCase()) + '</span><span class="mono val-muted">' + esc(t.agent) + "</span></div>" +
    '<div class="activity-action">' + esc(tradeAction(t)) + "</div>" +
    '<p class="activity-reason">' + esc(tradeReason(t)) + "</p>";
  return el;
}
function renderActivity() {
  const listed = new Set(S.listed.map((a) => a.name));
  const fills = Object.entries(S.trades)
    .filter(([name]) => listed.has(name))
    .flatMap(([, list]) => list.filter((t) => t.status === "filled"))
    .sort((a, b) => Date.parse(b.time) - Date.parse(a.time))
    .slice(0, 3);
  $("#activityGrid").replaceChildren(...fills.map(activityCard));
}

// ── Refused trades ──
function refusalCard(t) {
  const el = document.createElement("div");
  el.className = "refusal-card";
  el.dataset.trade = t.id;
  el.innerHTML =
    '<div class="refusal-struck">' + esc(stripPeriod(t.reason)) + "</div>" +
    '<div class="refusal-reason">' + esc(t.refusal?.message || "") + "</div>" +
    (t.tx?.url ? '<a class="refusal-revert" href="' + esc(t.tx.url) + '" target="_blank" rel="noopener" title="' + esc(t.refusal?.revert || "") + '">' : '<span class="refusal-revert">') +
    "revert " + esc(revertShort(t.refusal?.revert)) + (t.tx?.url ? "</a>" : "</span>");
  return el;
}
function renderRefusals(ev) {
  const list = [ev.overLimit, ev.notInCharter].filter(Boolean);
  $("#refusalsGrid").replaceChildren(...list.map(refusalCard));
}

// ── Delisted, paid out ──
function renderDelisting(ev) {
  const a = ev.delisted;
  const card = $("#delistCard");
  if (!a) return;
  const d = a.delisting;
  const r = d.redemption;
  const nav = triggerNav(d);
  const sym = ev.liquidation?.symbol;
  const proceeds = d.liquidation?.proceedsUsd;
  $("#delistMeta").textContent = istDate(d.triggeredAt);
  $("#delistBadge").textContent = ["POOL HALTED", d.nameRemovedAt ? "ENS REMOVED" : null].filter(Boolean).join(" · ");
  $("#delistName").textContent = a.name;
  const parts = [];
  if (d.reason === "nav_floor" && nav) parts.push(a.name + " fell to a NAV per share of " + nav + " USDC, below its charter's floor, on " + istDateTitle(d.triggeredAt) + ".");
  else parts.push(a.name + ": " + d.message);
  const paid = r ? " its " + r.holdersPaid + " holder" + (r.holdersPaid === 1 ? " was" : "s were") + " paid " + usd(r.paidUsd) + " USDC at " + px4(r.payoutPerShareUsd) + " a share." : "";
  if (d.liquidation?.status === "settled") parts.push("Its pool halted, the guardian sold " + usd(proceeds) + " USDC" + (sym ? " of " + sym : "") + "," + (paid ? " and" + paid : ""));
  else parts.push("Its pool halted." + (paid ? " " + paid.trim().replace(/^i/, "I") : ""));
  if (d.nameRemovedAt) parts.push("Its ENS name was removed" + (d.replacement ? " and " + labelOf(d.replacement) + " replaced it." : "."));
  $("#delistBody").textContent = parts.join(" ");
  const rows = [
    ["NAV per share", nav ? nav + " USDC" : null],
    ["Guardian sold", proceeds ? usd(proceeds) + " USDC" + (sym ? " of " + sym : "") : null],
    [r ? "Holders paid (" + r.holdersPaid + ")" : "Holders paid", r ? usd(r.paidUsd) + " USDC" : null],
    ["Redemption rate", r ? px4(r.payoutPerShareUsd) + " USDC / share" : null],
    ["Replacement", d.replacement || null],
  ].filter(([, v]) => v);
  $("#delistLedger").innerHTML = rows.map(([k, v]) => '<div class="ledger-row"><span>' + esc(k) + "</span><strong>" + esc(v) + "</strong></div>").join("");
  card.classList.remove("is-skeleton");
}

// ── The replay: Juice's four chips, wired to the real events they name. ──
let steps = [];
let stepIndex = -1;
let mode = "idle";
let stepToken = 0;
// What holds the replay: the pause button, a drag or arrow key on the field (until 1.5 s after it lets go), the
// open drawer, a hidden tab or the field scrolled away. Hovering and focus hold nothing.
const holds = { user: false, drag: false, hidden: document.visibilityState === "hidden", offscreen: false, drawer: false };
const clock = { fn: null, left: 0, at: 0, h: 0 };
const held = () => holds.user || holds.drag || holds.hidden || holds.offscreen || holds.drawer;
function schedule(ms, fn) {
  clearTimeout(clock.h);
  clock.h = 0;
  clock.fn = fn;
  clock.left = ms;
  runClock();
}
function runClock() {
  if (clock.h || !clock.fn || held()) return;
  clock.at = performance.now();
  clock.h = setTimeout(() => {
    clock.h = 0;
    const f = clock.fn;
    clock.fn = null;
    f();
  }, Math.max(0, clock.left));
}
function holdClock() {
  if (!clock.h) return;
  clearTimeout(clock.h);
  clock.h = 0;
  clock.left -= performance.now() - clock.at;
}
function setHold(key, v) {
  holds[key] = v;
  if (held()) holdClock();
  else runClock();
  renderMode();
}

let statusText = "";
function setStatus(text) {
  if (text === statusText) return;
  statusText = text;
  hudStatus.textContent = text;
  if (!reduced()) hudStatus.animate([{ opacity: 0.4 }, { opacity: 1 }], { duration: 180, easing: "ease-out" });
}
// The status pill keeps the width of its longest replay line and the height of its tallest, so neither the
// pill nor the field it shares the stage with jumps between steps (a narrow screen wraps the longer lines).
let statusTexts = [];
function fitStatusWidth(texts = statusTexts) {
  statusTexts = texts;
  const probe = hudStatus.cloneNode(false);
  probe.removeAttribute("id");
  probe.setAttribute("aria-hidden", "true");
  probe.style.cssText = "position:absolute;left:0;top:0;width:auto;max-width:none;white-space:nowrap;visibility:hidden;pointer-events:none";
  hudStatus.parentElement.append(probe);
  let w = 0;
  for (const t of texts) {
    probe.textContent = t;
    w = Math.max(w, probe.getBoundingClientRect().width);
  }
  if (w) hudStatus.style.setProperty("--status-w", Math.ceil(w) + "px");
  probe.style.whiteSpace = "normal";
  probe.style.width = hudStatus.getBoundingClientRect().width + "px";
  let h = 0;
  for (const t of texts) {
    probe.textContent = t;
    h = Math.max(h, probe.getBoundingClientRect().height);
  }
  probe.remove();
  if (h) hudStatus.style.setProperty("--status-h", Math.ceil(h) + "px");
}
let statusFitTimer = 0;
addEventListener("resize", () => {
  clearTimeout(statusFitTimer);
  statusFitTimer = setTimeout(() => statusTexts.length && fitStatusWidth(), 150);
});

let modeTime = null;
let modeDateOnly = false;
function renderMode() {
  const live = mode === "live";
  // A pause the visitor can see says so: the pause button's, and a drag's until the replay resumes.
  const paused = !live && (holds.user || holds.drag);
  hudMode.classList.toggle("is-live", live);
  hudMode.classList.toggle("is-paused", paused);
  hudMode.setAttribute("aria-pressed", String(!live && holds.user));
  hudMode.title = live ? "Back to the replay" : holds.user ? "Resume the replay" : holds.drag ? "The replay resumes when you let go" : "Pause the replay";
  const when = modeTime ? (modeDateOnly ? istDate(modeTime) : istDate(modeTime) + " · " + istTime(modeTime)) : "";
  const label = live ? "LIVE" : paused ? "REPLAY PAUSED" : "REPLAY";
  hudModeText.textContent = when ? label + " · " + when : label;
}

const tradeVerb = (t, past) => (t.side === "buy" ? (past ? "bought" : "buys") : past ? "sold" : "sells");
const fillCallout = (t) => '<div class="fc-line fc-lime">' + esc(t.side.toUpperCase()) + " " + esc(qty(t.quantity)) + " " + esc(t.symbol) + '</div><div class="fc-line">' + esc(notional(t.notionalUsd)) + " USDC at " + esc(usd(t.fillPriceUsd)) + "</div>";
function refusalCallout(t) {
  return (
    '<div class="fc-line fc-struck">' + esc(stripPeriod(t.reason)) + "</div>" +
    '<div class="fc-line fc-ink">' + esc(t.refusal?.message || "") + "</div>" +
    '<div class="fc-line fc-red fc-big">revert ' + esc(revertShort(t.refusal?.revert)) + "</div>"
  );
}

// A delisting as the beats it went through on chain, oldest first: the halt, the guardian's sale, each
// redemption (the running paid total and holder count after it, from the delisting events) and the ENS
// removal. Each carries its own time; a payout known only from the agent's totals carries none.
function delistBeats(a, sym) {
  const d = a.delisting;
  const r = d.redemption;
  const nav = triggerNav(d);
  const out = [{ kind: "halt", time: d.triggeredAt, status: "REPLAY: " + a.label + " pool halted" + (nav ? " · NAV " + nav + " below the charter's floor" : ""), lines: ['<div class="fc-line fc-red">POOL HALTED</div>', nav ? '<div class="fc-line fc-ink">NAV ' + esc(nav) + " below the charter's floor</div>" : ""] }];
  if (d.liquidation?.status === "settled") {
    const sold = "guardian sold " + usd(d.liquidation.proceedsUsd) + " USDC" + (sym ? " of " + sym : "");
    out.push({ kind: "liquidate", time: d.liquidation.settledAt, status: "REPLAY: " + sold, lines: ['<div class="fc-line fc-ink">' + esc(sold[0].toUpperCase() + sold.slice(1)) + "</div>"] });
  }
  const known = S.payouts[a.name] || [];
  const pays = known.length ? known : r?.holdersPaid ? [{ time: null, ...r }] : [];
  const total = Number(r?.redeemedShares) + Number(r?.remainingShares) || 0;
  let prev = null;
  for (const p of pays) {
    const share = total ? (Number(p.redeemedShares) - Number(prev?.redeemedShares || 0)) / total : 1 / pays.length;
    out.push({ kind: "pay", time: p.time, from: prev?.holdersPaid || 0, to: p.holdersPaid, share, pay: p, status: "REPLAY: " + a.label + " · " + p.holdersPaid + " holder" + (p.holdersPaid === 1 ? "" : "s") + " paid " + usd(p.paidUsd) + " USDC" });
    prev = p;
  }
  if (d.nameRemovedAt) {
    const by = d.replacement ? labelOf(d.replacement) + " replaced it" : "";
    out.push({ kind: "replace", time: d.nameRemovedAt, status: "REPLAY: ENS name removed" + (by ? " · " + by : ""), lines: ['<div class="fc-line fc-ink">ENS name removed</div>', by ? '<div class="fc-line">' + esc(by) + "</div>" : ""] });
  }
  if (out.every((x) => x.time)) out.sort((x, y) => Date.parse(x.time) - Date.parse(y.time));
  return out;
}

const stamp = (iso) => (iso ? istClock(iso) + " · " + istDate(iso) : "");

// One beat on screen: the HUD carries its time and words; a callout next to the body carries the same, and the
// payouts' callout sits by the holder nodes, its paid total stepping from one real total to the next.
function playBeat(a, b, replay) {
  if (!b) {
    field.uncallout("step");
    field.uncallout("paid");
    return;
  }
  if (replay) {
    modeTime = b.time;
    modeDateOnly = false;
    setStatus(b.status);
  }
  if (b.kind !== "pay") {
    field.callout("step", { anchor: { body: a.name }, tone: "red", html: b.lines.join("") + (b.time ? '<div class="fc-line fc-stamp">' + esc(stamp(b.time)) + "</div>" : "") });
  } else {
    const p = b.pay;
    const paid = usd(p.paidUsd);
    const who = p.holdersPaid + " holder" + (p.holdersPaid === 1 ? "" : "s") + " paid";
    const el = field.calloutEl("paid");
    if (el) {
      setText(el.querySelector(".fc-num"), paid, { dir: 1 });
      setText(el.querySelector(".fc-who"), who);
      setText(el.querySelector(".fc-stamp"), stamp(p.time));
    } else
      field.callout("paid", {
        anchor: { holders: a.name },
        tone: "red",
        html:
          '<div class="fc-line fc-ink fc-big"><span class="fc-num" data-v="' + esc(paid) + '">' + esc(paid) + "</span> USDC</div>" +
          '<div class="fc-line"><span class="fc-who" data-v="' + esc(who) + '">' + esc(who) + "</span> at " + esc(px4(p.payoutPerShareUsd)) + " a share</div>" +
          '<div class="fc-line fc-stamp" data-v="' + esc(stamp(p.time)) + '">' + esc(stamp(p.time)) + "</div>",
      });
  }
  renderMode();
}

function buildSteps(ev) {
  const out = [];
  if (ev.fill) {
    const t = ev.fill;
    const label = labelOf(t.agent);
    const status = "REPLAY: " + label + " " + tradeVerb(t, true) + " " + qty(t.quantity) + " " + t.symbol + " for " + notional(t.notionalUsd) + " USDC";
    out.push({
      key: "trade",
      chip: "Replay: " + label + " " + tradeVerb(t, false) + " " + qty(t.quantity) + " " + t.symbol,
      statuses: [status],
      dur: 5400,
      run() {
        modeTime = t.time;
        modeDateOnly = false;
        setStatus(status);
        field.fill(t.agent, { notionalUsd: t.notionalUsd, autoLimitUsd: autoLimit(t.agent) });
        field.callout("step", { anchor: { body: t.agent }, tone: "lime", html: fillCallout(t) });
      },
    });
  }
  for (const [key, t, chipText, statusFor] of [
    ["refuse-limit", ev.overLimit, (t) => revertShort(t.refusal.revert), (t) => "REPLAY: revert " + revertShort(t.refusal.revert)],
    ["refuse-asset", ev.notInCharter, (t) => revertName(t.refusal.revert), (t) => "REPLAY: revert " + revertName(t.refusal.revert) + " (" + t.symbol + ")"],
  ]) {
    if (!t) continue;
    const status = statusFor(t);
    out.push({
      key,
      chip: "Replay: " + chipText(t),
      statuses: [status],
      dur: 6400,
      run() {
        modeTime = t.time;
        modeDateOnly = false;
        setStatus(status);
        const token = stepToken;
        field.refuse(t.agent, { notionalUsd: t.notionalUsd, autoLimitUsd: autoLimit(t.agent), onImpact: () => token === stepToken && field.callout("step", { anchor: { body: t.agent }, tone: "red", html: refusalCallout(t) }) });
      },
    });
  }
  if (ev.delisted) {
    const a = ev.delisted;
    const beats = delistBeats(a, ev.liquidation?.symbol);
    out.push({
      key: "delist",
      chip: "Replay: " + a.label + " delisting",
      statuses: ["REPLAY: " + a.label + " delisting", ...beats.map((x) => x.status)],
      dur: Math.round(delistSeconds(beats.length) * 1000) + 700,
      run() {
        field.uncallout("step");
        field.uncallout("paid");
        modeTime = a.delisting.triggeredAt;
        modeDateOnly = false;
        setStatus("REPLAY: " + a.label + " delisting");
        const token = stepToken;
        field.delist(a.name, { beats, replacement: a.delisting.replacement, holders: a.delisting.redemption?.holdersPaid || 0, onPhase: (kind, i) => token === stepToken && playBeat(a, beats[i] || null, true) });
      },
    });
  }
  return out;
}

function playStep(i, { manual = false } = {}) {
  if (!steps.length) return;
  stepIndex = (i + steps.length) % steps.length;
  const s = steps[stepIndex];
  mode = "replay";
  stepToken++;
  field.clearEffects();
  field.uncallout("step");
  field.uncallout("paid");
  chips.forEach((c) => {
    const on = c.dataset.event === s.key;
    c.classList.toggle("active", on);
    c.setAttribute("aria-pressed", String(on));
  });
  s.run();
  renderMode();
  schedule(s.dur, () => playStep(stepIndex + 1));
}

chips.forEach((c) =>
  c.addEventListener("click", () => {
    const i = steps.findIndex((s) => s.key === c.dataset.event);
    if (i < 0) return;
    holds.user = false;
    playStep(i, { manual: true });
  }),
);
hudMode.addEventListener("click", () => {
  if (mode === "live") {
    holds.user = false;
    playStep(stepIndex + 1);
    return;
  }
  setHold("user", !holds.user);
});
document.addEventListener("visibilitychange", () => setHold("hidden", document.visibilityState === "hidden"));
new IntersectionObserver((en) => setHold("offscreen", !en[en.length - 1].isIntersecting)).observe(stage);

// ── Live events: they interrupt the replay; the replay resumes once the market is quiet again. ──
const LIVE_HOLD = 8000;
let navBatch = [];
let navTimer = 0;
function goLive(time, text) {
  mode = "live";
  stepToken++;
  modeTime = time;
  modeDateOnly = false;
  chips.forEach((c) => {
    c.classList.remove("active");
    c.setAttribute("aria-pressed", "false");
  });
  setStatus(text);
  hudLive.textContent = text;
  renderMode();
  schedule(LIVE_HOLD, () => playStep(stepIndex + 1));
}

let refreshTimer = 0;
function refreshSoon(ms = 2500) {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(async () => {
    try {
      const [listed, off] = await Promise.all([get("/agents?status=listed"), get(OFF_MARKET)]);
      const changedSet = listed.data.map((a) => a.name).join() !== S.listed.map((a) => a.name).join() || off.data.map((a) => a.name).join() !== S.closed.map((a) => a.name).join();
      S.listed = listed.data;
      S.closed = off.data;
      S.asOf = listed.asOf;
      if (changedSet) field.setAgents([...S.listed, ...S.closed].map(fieldAgent));
      else for (const a of S.listed) field.update(a.name, fieldValues(a));
      for (const a of [...S.listed, ...S.closed]) renderLabel(a, true);
      renderTable(true);
      renderLeaderMeta();
      if (drawer.current) renderDrawerMetrics(byName(drawer.current), true);
      saveSnapshot();
    } catch {}
  }, ms);
}

function onNav(ev) {
  const d = ev.data;
  const a = S.listed.find((x) => x.name === (d.agent || ev.agent));
  if (!a) return;
  Object.assign(a, { navUsd: d.nav?.navUsd ?? a.navUsd, navPerShareUsd: d.nav?.navPerShareUsd ?? a.navPerShareUsd, sharePriceUsd: d.sharePriceUsd ?? a.sharePriceUsd, premiumPct: d.premiumPct ?? a.premiumPct, returnPct: d.returnPct ?? a.returnPct, alphaPct: d.alphaPct ?? a.alphaPct });
  S.ev = ev;
  field.update(a.name, fieldValues(a));
  renderLabel(a, true);
  renderTable(true);
  renderLeaderMeta();
  if (drawer.current === a.name) renderDrawerMetrics(a, true);
  navBatch.push({ a: { ...a }, time: ev.time });
  clearTimeout(navTimer);
  navTimer = setTimeout(() => {
    const list = navBatch;
    navBatch = [];
    const last = list[list.length - 1];
    const text =
      list.length === 1
        ? "LIVE: " + last.a.label + " · NAV " + px4(last.a.navPerShareUsd) + " · " + pct(last.a.premiumPct) + " prem · " + pct(last.a.alphaPct) + " vs S&P 500"
        : "LIVE: NAV · " + [...new Map(list.map((x) => [x.a.name, x])).values()].map((x) => x.a.label + " " + px4(x.a.navPerShareUsd)).join(" · ");
    goLive(last.time, text);
  }, 350);
  refreshSoon();
}

function onTrade(ev) {
  const t = ev.data;
  if (!t || !t.id) return;
  const key = t.id + ":" + t.status;
  if (S.seenTrades.has(key)) return;
  S.seenTrades.add(key);
  S.seenTrades.add(t.id + ":treasury");
  const label = labelOf(t.agent);
  const list = (S.trades[t.agent] ||= []);
  const at = list.findIndex((x) => x.id === t.id);
  if (at >= 0) list[at] = t;
  else list.unshift(t);
  field.uncallout("step");
  if (t.status === "filled" || t.status === "approved") {
    field.fill(t.agent, { notionalUsd: t.notionalUsd, autoLimitUsd: autoLimit(t.agent) });
    field.callout("step", { anchor: { body: t.agent }, tone: "lime", html: fillCallout(t) });
    goLive(ev.time, "LIVE: " + label + " " + tradeVerb(t, true) + " " + qty(t.quantity) + " " + t.symbol + " for " + notional(t.notionalUsd) + " USDC");
    if (S.listed.some((a) => a.name === t.agent) && t.fillPriceUsd) shiftIn($("#activityGrid"), activityCard(t));
  } else if (t.status === "refused") {
    goLive(ev.time, "LIVE: revert " + revertShort(t.refusal?.revert));
    const token = stepToken;
    field.refuse(t.agent, { notionalUsd: t.notionalUsd, autoLimitUsd: autoLimit(t.agent), onImpact: () => token === stepToken && field.callout("step", { anchor: { body: t.agent }, tone: "red", html: refusalCallout(t) }) });
    shiftIn($("#refusalsGrid"), refusalCard(t));
  } else {
    goLive(ev.time, "LIVE: " + label + "'s " + notional(t.notionalUsd) + " USDC " + t.symbol + " " + t.side + " is " + t.status);
  }
  refreshSoon();
}

function onTreasuryRefused(ev) {
  const r = ev.data;
  if (!r || S.seenTrades.has(r.id + ":treasury") || S.seenTrades.has(r.id + ":refused")) return;
  S.seenTrades.add(r.id + ":treasury");
  field.uncallout("step");
  field.uncallout("paid");
  goLive(ev.time, "LIVE: revert " + revertShort(r.refusal?.revert));
  const token = stepToken;
  const html = '<div class="fc-line fc-ink">' + esc(r.refusal?.message || "") + '</div><div class="fc-line fc-red fc-big">revert ' + esc(revertShort(r.refusal?.revert)) + "</div>";
  field.refuse(r.agent, { onImpact: () => token === stepToken && field.callout("step", { anchor: { body: r.agent }, tone: "red", html }) });
}

// A live delisting event plays the one beat it adds: the halt, the guardian's sale, a redemption (the paid
// total stepping from the last one) or the ENS removal.
async function onDelisting(ev) {
  const d = ev.data;
  const prev = byName(ev.agent)?.delisting || null;
  const r = d?.redemption;
  const list = (S.payouts[ev.agent] ||= []);
  const isPay = !!r && r.holdersPaid > (list.length ? list[list.length - 1].holdersPaid : 0);
  if (isPay) list.push({ time: ev.time, paidUsd: r.paidUsd, holdersPaid: r.holdersPaid, redeemedShares: r.redeemedShares, remainingShares: r.remainingShares, payoutPerShareUsd: r.payoutPerShareUsd });
  const kind = !prev ? "halt" : prev.liquidation?.status !== "settled" && d?.liquidation?.status === "settled" ? "liquidate" : isPay ? "pay" : d?.nameRemovedAt && !prev.nameRemovedAt ? "replace" : null;
  const a = { name: ev.agent, label: labelOf(ev.agent), delisting: d };
  const beat = kind && d ? delistBeats(a, null).filter((x) => x.kind === kind).pop() : null;
  field.uncallout("step");
  field.uncallout("paid");
  goLive(ev.time, beat ? beat.status.replace(/^REPLAY: /, "LIVE: ") : "LIVE: " + labelOf(ev.agent) + " · " + stripPeriod(d?.message || "delisting"));
  const token = stepToken;
  try {
    S.closed = (await get(OFF_MARKET)).data;
  } catch {}
  field.setAgents([...S.listed, ...S.closed].map(fieldAgent));
  if (beat && token === stepToken && field.has(ev.agent))
    field.delist(ev.agent, { beats: [beat], replacement: d.replacement, holders: r?.holdersPaid || 0, onPhase: (k, i) => token === stepToken && playBeat(a, i === 0 ? beat : null, false) });
  refreshSoon(800);
}

function onEvent(ev) {
  switch (ev.type) {
    case "nav":
      return onNav(ev);
    case "trade":
      return onTrade(ev);
    case "treasury_refused":
      return onTreasuryRefused(ev);
    case "delisting":
      return onDelisting(ev);
    case "agent":
      goLive(ev.time, "LIVE: " + labelOf(ev.agent || ev.data?.agent) + " is " + (ev.data?.status || "updated"));
      return refreshSoon(500);
    case "reset":
      return boot(true);
    default:
      return;
  }
}

// ── The agent drawer: the shared module's, opened with a shared-element View Transition from a table
// row's mark and name, or from a body: a disc laid over the body and its label's name. ──
const backdrop = $("#drawerBackdrop");
const panel = $(".drawer", backdrop);
const drawerDot = $("#drawerDot");
const drawerName = $("#drawerName");
drawerDot.dataset.vt = "mark";
$("#drawerClose").setAttribute("data-drawer-focus", "");
let bodyMark = null;

function renderDrawerMetrics(a, roll) {
  if (!a) return;
  const was = panel.__a;
  setText($("#dPrice"), px4(a.sharePriceUsd) + " USDC", { roll, dir: numDir(was?.sharePriceUsd, a.sharePriceUsd) });
  setText($("#dNav"), px4(a.navPerShareUsd) + " USDC", { roll, dir: numDir(was?.navPerShareUsd, a.navPerShareUsd) });
  const prem = $("#dPrem");
  prem.className = "metric-val mono " + tone(a.premiumPct);
  setText(prem, pct(a.premiumPct), { roll, dir: numDir(was?.premiumPct, a.premiumPct) });
  setText($("#dRet"), pct(a.returnPct) + " vs " + pct(a.spyReturnPct), { roll });
  panel.__a = { ...a };
}

function fillDrawer(name) {
  const a = byName(name);
  if (!a) return;
  drawerDot.style.background = dotVar(a);
  drawerName.innerHTML = '<span class="dn-label" data-vt="name">' + esc(a.label) + "</span>" + esc(a.name.slice(a.label.length));
  $("#drawerDesc").textContent = a.strategy?.summary || "";
  for (const id of ["#dPrice", "#dNav", "#dPrem", "#dRet"]) delete $(id).dataset.v;
  panel.__a = null;
  renderDrawerMetrics(a, false);
  $("#dQuote").href = SITE + "/agents/" + encodeURIComponent(a.label);
  const cached = cachedDetail(name);
  const charter = cached?.charter || S.charters[name];
  $("#dCharter").innerHTML = (charter?.plain || []).map((l) => "<li>" + esc(l) + "</li>").join("");
  if (cached) {
    renderHoldings(a, cached.holdings);
    renderChart(a, cached.history);
  } else {
    $("#dHoldings").innerHTML = '<li class="is-loading">Loading holdings…</li>';
    $("#dChart").innerHTML = "";
    $("#dChartMeta").textContent = "";
  }
  loadDetail(name).then((d) => {
    if (drawer.current !== name || d === cached) return;
    if (d.charter?.plain) $("#dCharter").innerHTML = d.charter.plain.map((l) => "<li>" + esc(l) + "</li>").join("");
    renderHoldings(a, d.holdings);
    renderChart(a, d.history);
  });
}

function renderHoldings(a, h) {
  const ul = $("#dHoldings");
  if (!h) {
    ul.innerHTML = "<li>Holdings are unavailable right now.</li>";
    return;
  }
  const rows = (h.holdings || []).map(
    (x) =>
      '<li class="holding"><div class="holding-top"><span class="holding-sym">' + esc(x.symbol) + '</span><span class="mono">' + esc(usd(x.valueUsd)) + ' USDC</span></div>' +
      '<div class="holding-bar" role="img" aria-label="' + esc(x.symbol + " is " + Number(x.weightPct).toFixed(2) + " % of the portfolio, cap " + x.maxWeightPct + " %") + '"><span class="holding-fill" style="background: ' + dotVar(a) + "; transform: scaleX(" + Math.min(1, Number(x.weightPct) / 100) + ');"></span><span class="holding-cap" style="left: ' + Math.min(100, Number(x.maxWeightPct)) + '%;"></span></div>' +
      '<div class="holding-meta mono">' + esc(Number(x.weightPct).toFixed(2)) + " % · cap " + esc(String(x.maxWeightPct)) + " % · " + esc(qty(x.quantity)) + " " + esc(x.symbol) + "</div></li>",
  );
  rows.push('<li class="holding"><div class="holding-top"><span class="holding-sym">USDC</span><span class="mono">' + esc(usd(h.cashUsd)) + " USDC</span></div></li>");
  ul.innerHTML = rows.join("");
  if (!reduced()) $$(".holding-fill", ul).forEach((f, i) => f.animate([{ transform: "scaleX(0)" }, { transform: f.style.transform }], { duration: 420, delay: 60 + i * 50, easing: EASE_OUT, fill: "backwards" }));
}

function renderChart(a, h) {
  const box = $("#dChart");
  const pts = (h?.points || []).filter((p) => p.navPerShareUsd != null && p.sharePriceUsd != null);
  if (pts.length < 2) {
    box.innerHTML = "";
    $("#dChartMeta").textContent = h ? "Not enough history yet." : "History is unavailable right now.";
    return;
  }
  const Wc = 424;
  const Hc = 132;
  const pad = { t: 8, b: 8 };
  const t0 = Date.parse(pts[0].time);
  const t1 = Date.parse(pts[pts.length - 1].time);
  const vals = pts.flatMap((p) => [Number(p.navPerShareUsd), Number(p.sharePriceUsd)]);
  let lo = Math.min(...vals);
  let hi = Math.max(...vals);
  const span = Math.max(hi - lo, 0.0001);
  lo -= span * 0.08;
  hi += span * 0.08;
  const X = (t) => ((t - t0) / Math.max(1, t1 - t0)) * Wc;
  const Y = (v) => pad.t + (1 - (v - lo) / (hi - lo)) * (Hc - pad.t - pad.b);
  const line = (k) => pts.map((p, i) => (i ? "L" : "M") + X(Date.parse(p.time)).toFixed(1) + " " + Y(Number(p[k])).toFixed(1)).join(" ");
  const back = pts
    .slice()
    .reverse()
    .map((p) => "L" + X(Date.parse(p.time)).toFixed(1) + " " + Y(Number(p.navPerShareUsd)).toFixed(1))
    .join(" ");
  const color = colorOf(a);
  box.innerHTML =
    '<svg viewBox="0 0 ' + Wc + " " + Hc + '" preserveAspectRatio="none" role="img" aria-label="' + esc(a.label + ": share price against NAV per share, " + istTime(pts[0].time) + " to " + istTime(pts[pts.length - 1].time)) + '">' +
    '<path class="chart-gap" d="' + line("sharePriceUsd") + " " + back + ' Z" fill="' + color + '"></path>' +
    '<path class="chart-line chart-nav" d="' + line("navPerShareUsd") + '" pathLength="1"></path>' +
    '<path class="chart-line chart-price" d="' + line("sharePriceUsd") + '" stroke="' + color + '" pathLength="1"></path>' +
    "</svg>";
  const last = pts[pts.length - 1];
  $("#dChartMeta").innerHTML =
    '<span><i style="background: ' + color + ';"></i>Share price ' + esc(px4(last.sharePriceUsd)) + '</span><span><i class="is-nav"></i>NAV ' + esc(px4(last.navPerShareUsd)) + "</span><span>" + esc(istTime(pts[0].time)) + " – " + esc(istTime(last.time)) + "</span>";
  if (reduced()) return;
  $$(".chart-line", box).forEach((p, i) => p.animate([{ strokeDashoffset: 1 }, { strokeDashoffset: 0 }], { duration: 700, delay: 80 + i * 90, easing: EASE_OUT, fill: "backwards" }));
  $(".chart-gap", box).animate([{ opacity: 0 }, { opacity: 1 }], { duration: 300, delay: 520, easing: "ease-out", fill: "backwards" });
}

const drawer = registerDrawer(
  createDrawer({
    backdrop,
    panel,
    closeButtons: [$("#drawerClose")],
    render: fillDrawer,
    onClose: () => {
      bodyMark?.remove();
      bodyMark = null;
      field.setPaused(false);
      setHold("drawer", false);
    },
  }),
);

function openAgent(name, source) {
  if (!byName(name)) return;
  field.setPaused(true);
  setHold("drawer", true);
  drawer.open(name, source);
}

// A body has no DOM mark of its own, so a disc of its colour is laid over it inside its label for the
// transition to morph from (and back to on close). It sits under the drawer's backdrop while open.
function openFromBody(name) {
  const label = field.labelOf(name);
  const s = field.screenOf(name);
  bodyMark?.remove();
  bodyMark = null;
  if (label && s && typeof document.startViewTransition === "function" && !reduced()) {
    const lr = label.getBoundingClientRect();
    const d = Math.max(8, s.r * 2);
    bodyMark = document.createElement("span");
    bodyMark.className = "vt-mark";
    bodyMark.dataset.vt = "mark";
    bodyMark.setAttribute("aria-hidden", "true");
    Object.assign(bodyMark.style, { left: s.x - lr.left - d / 2 + "px", top: s.y - lr.top - d / 2 + "px", width: d + "px", height: d + "px", background: s.color });
    label.append(bodyMark);
  }
  openAgent(name, label);
}

// Keep keyboard focus inside the open drawer.
document.addEventListener("keydown", (e) => {
  if (e.key !== "Tab" || !backdrop.classList.contains("open")) return;
  const f = $$("a[href], button:not([disabled]), [tabindex]:not([tabindex='-1'])", panel).filter((x) => x.offsetParent !== null);
  if (!f.length) return;
  const first = f[0];
  const last = f[f.length - 1];
  if (e.shiftKey && (document.activeElement === first || !panel.contains(document.activeElement))) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && (document.activeElement === last || !panel.contains(document.activeElement))) {
    e.preventDefault();
    first.focus();
  }
});

function pickAgent(name) {
  const a = byName(name);
  if (!a) return;
  if (isOff(a)) {
    const i = steps.findIndex((s) => s.key === "delist");
    if (i >= 0) {
      holds.user = false;
      playStep(i, { manual: true });
    }
    return;
  }
  openFromBody(name);
}

$("#walletBtn").addEventListener("click", () => {
  location.href = SITE + "/portfolio";
});

// ── Boot ──
const fieldValues = (a) => ({ navUsd: a.navUsd, premiumPct: a.premiumPct, alphaPct: a.alphaPct, status: a.status, delisting: a.delisting });
const fieldAgent = (a) => ({ name: a.name, label: a.label, color: colorOf(a), status: a.status, navUsd: a.navUsd, premiumPct: a.premiumPct, alphaPct: a.alphaPct, listedAt: a.listedAt, delisting: a.delisting });

// Paints the page from a market state: this tab's snapshot first when it has one, then each fresh read,
// whose values roll from the ones on screen.
let shown = false;
function show(data, { roll = false } = {}) {
  Object.assign(S, data);
  for (const list of Object.values(S.trades)) for (const t of list) S.seenTrades.add(t.id + ":" + t.status);
  const ev = replayEvents();
  field.setAgents([...S.listed, ...S.closed].map(fieldAgent));
  for (const a of [...S.listed, ...S.closed]) renderLabel(a, roll);
  renderTable(roll);
  renderLeaderMeta();
  renderIpos();
  renderActivity();
  renderRefusals(ev);
  renderDelisting(ev);
  steps = buildSteps(ev);
  chips.forEach((c) => {
    const s = steps.find((x) => x.key === c.dataset.event);
    c.hidden = !s;
    if (s) c.textContent = s.chip;
  });
  const texts = [HINT, ...steps.flatMap((s) => s.statuses)];
  fitStatusWidth(texts);
  document.fonts?.ready.then(() => fitStatusWidth(texts));
  field.refresh();
  hudStatus.classList.remove("is-error");
  document.documentElement.classList.add("is-ready");
  if (!shown) setTimeout(() => playStep(0), reduced() ? 0 : 1600);
  shown = true;
}

let conn = null;
async function boot(again = false) {
  if (!shown) {
    const snap = snapshot.read(SNAPSHOT);
    if (snap) show(snap);
  }
  try {
    show(await loadAll(), { roll: shown });
    saveSnapshot();
    if (!again && !conn) conn = connect({ after: S.last, onEvent });
  } catch (err) {
    console.warn("[orbit] load failed, retrying", err);
    if (!shown) {
      hudStatus.classList.add("is-error");
      setStatus("API unavailable · retrying");
    }
    setTimeout(() => boot(again), 8000);
  }
}
renderMode();
boot();
