// Ledger direction: Juice's editorial page driven by the live VouchMarket API.
import * as L from "/motion/ledger/live.js";

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const K = (key) => $('[data-k="' + key + '"]');
const pad2 = (n) => String(n).padStart(2, "0");

const state = {
  data: null,
  agents: new Map(), // full name -> AgentSummary (listed and delisted)
  listed: [], // listed AgentSummary objects, in table order
  trades: new Map(), // trade id -> Trade
  stream: null,
  snapshotIso: null,
  scrollTimeline: L.supportsScrollTimeline(),
};

const REPLAY_STEP = 1700;
const REPLAY_LEAD = 1200;
const LEDGER_ROWS = 4;
const SETTLED = new Set(["filled", "approved"]);
const LISTED_STATUS = "listed";

/* ════════════════════════════════════════════════════════════════
   Boot
   ════════════════════════════════════════════════════════════════ */

function setSpringVars() {
  const move = L.spring({ visualDuration: 0.5, bounce: 0.1 });
  const stamp = L.spring({ visualDuration: 0.45, bounce: 0.22 });
  const root = document.documentElement.style;
  root.setProperty("--spring-move", move.easing);
  root.setProperty("--spring-move-dur", move.duration + "ms");
  root.setProperty("--stamp-ease", stamp.easing);
  root.setProperty("--stamp-dur", stamp.duration + "ms");
}

async function boot() {
  setSpringVars();
  setupWallet();
  waves.init();
  drawer.init();
  ledger.init();
  setLiveStatus("connecting");
  start();
}

async function start() {
  if (!state.data) {
    const snap = L.snapshot.read("ledger");
    if (snap?.listed) {
      const cached = { ...snap, trades: new Map(snap.trades) };
      state.data = cached;
      ingest(cached);
      renderAll(cached);
    }
  }
  let data;
  try {
    data = await L.load();
  } catch (err) {
    if (state.data) setLiveStatus("offline");
    else renderUnavailable(err);
    window.setTimeout(start, 15000);
    return;
  }
  L.snapshot.write("ledger", { ...data, trades: [...data.trades], recentEvents: [] });
  if (state.data) applyData(data);
  else {
    state.data = data;
    ingest(data);
    renderAll(data);
  }
  waves.seed(data.recentEvents);
  state.stream = L.connect({ after: data.last, onEvent, onStatus: setLiveStatus });
  const idle = window.requestIdleCallback || ((fn) => window.setTimeout(fn, 1200));
  idle(() => state.listed.forEach((a) => L.loadAgent(a.label).catch(() => {})));
  document.fonts?.ready.then(() => relayoutText());
}

function ingest(data) {
  state.agents = new Map([...data.listed, ...data.delisted].map((a) => [a.name, a]));
  state.listed = byReturn(data.listed);
  state.trades = new Map();
  for (const list of data.trades.values()) for (const t of list) state.trades.set(t.id, t);
}

function renderAll(data) {
  renderMasthead(data);
  renderIpo(data.ipos);
  renderCharter(data);
  ledger.setRecord(settledTrades());
  renderRefusals();
  renderDelisting(data);
  renderLeaderboard();
  reveal.scan();
}

function renderUnavailable(err) {
  setLiveStatus("offline");
  const msg = "Unavailable";
  ["snapshot", "network", "ipo-price", "identity"].forEach((k) => K(k) && (K(k).textContent = msg));
  $$('[data-net][data-await], [data-k="stocks"][data-await]').forEach((el) => (el.hidden = true));
  const row = $("#agentRows");
  if (row && !row.children.length) {
    row.appendChild(
      L.h("tr", {}, L.h("td", { colspan: "6", class: "agent-desc", text: "The market API did not answer (" + err.message + "). Retrying." })),
    );
  }
}

/* ════════════════════════════════════════════════════════════════
   Masthead
   ════════════════════════════════════════════════════════════════ */

function renderMasthead(data) {
  const network = networkName(data.market.chainId);
  L.setText(K("network"), network);
  $$("[data-net]").forEach((el) => fill(el, " · " + network));
  const stocks = K("stocks");
  if (data.stocks?.length) fill(stocks, " (" + [...data.stocks].sort().join(", ") + ")");
  else if (stocks.hasAttribute("data-await")) stocks.hidden = true;
  L.setText(K("identity"), "*." + data.market.name);
  L.setText(K("ipo-price"), ipoPriceText(state.listed));
  setSnapshot(data.asOf.time, data.asOf.stale);
}

const networkName = (chainId) => L.NETWORKS[chainId] || "Chain " + chainId;

// Puts the API's words where Juice's only held their space.
function fill(el, text) {
  if (!el) return;
  if (el.textContent !== text) el.textContent = text;
  el.removeAttribute("data-await");
  el.hidden = false;
}

function ipoPriceText(agents) {
  const prices = [...new Set(agents.map((a) => L.num(a.ipoPriceUsd)).filter(Number.isFinite))].sort((a, b) => a - b);
  if (!prices.length) return "—";
  const shown = [...new Set(prices.map((p) => L.fixed(p, 3)))];
  return shown.length === 1 ? shown[0] + " USDC" : shown[0] + "–" + shown[shown.length - 1] + " USDC";
}

function setSnapshot(iso, stale = false) {
  if (!iso) return;
  if (state.snapshotIso && Date.parse(iso) < Date.parse(state.snapshotIso)) return;
  state.snapshotIso = iso;
  const text = L.istTime(iso) + " · " + L.istDate(iso) + (stale ? " · delayed" : "");
  L.morphText(K("snapshot"), text, { direction: 1, flash: false });
  L.morphText(K("lb-time"), L.istTime(iso) + " on " + L.istDate(iso), { direction: 1, flash: false });
}

function setLiveStatus(status) {
  const dot = $("#liveDot");
  if (dot) dot.dataset.status = status;
}

function beat(el) {
  if (!el) return;
  el.classList.remove("is-beat");
  void el.offsetWidth;
  el.classList.add("is-beat");
}

/* ════════════════════════════════════════════════════════════════
   01 · IPOs
   ════════════════════════════════════════════════════════════════ */

let ipoTimer = 0;
function renderIpo(ipos) {
  window.clearInterval(ipoTimer);
  const live = ipos.find((i) => i.status === "auction");
  const next = ipos.filter((i) => i.status === "scheduled").sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt))[0];
  const pill = K("ipo-pill");
  [pill, K("ipo-copy").closest("p")].forEach((el) => el.removeAttribute("data-await"));
  const vals = ["ipo-clearing", "ipo-raised", "ipo-bidders", "ipo-left"].map(K);
  vals.forEach((v) => v.classList.toggle("is-live", !!live));
  if (live) {
    pill.classList.add("is-lime");
    L.setText(pill, "Auction live");
    L.setText(K("ipo-copy"), labelOf(live.agent) + " is selling its shares in a continuous clearing auction until " + L.istStamp(live.endsAt) + ".");
    L.morphText(vals[0], L.fixed(live.clearingPriceUsd, 4) + " USDC");
    L.morphText(vals[1], L.usdc(live.raisedUsd));
    L.morphText(vals[2], String(live.bidders ?? "—"));
    const tick = () => L.setText(vals[3], countdown(Date.parse(live.endsAt) - Date.now()));
    tick();
    ipoTimer = window.setInterval(tick, 1000);
    return;
  }
  pill.classList.remove("is-lime");
  if (next) {
    L.setText(pill, "Next " + L.istShortDate(next.startsAt));
    L.setText(K("ipo-copy"), "No IPO is running right now. " + labelOf(next.agent) + "'s auction opens " + L.istStamp(next.startsAt) + ".");
  } else {
    L.setText(pill, "None running right now");
    L.setText(K("ipo-copy"), "No IPO is running right now.");
  }
  vals.forEach((v) => L.setText(v, "Shown when live"));
}

function countdown(ms) {
  if (ms <= 0) return "Ended";
  const s = Math.floor(ms / 1000);
  const d = Math.floor(s / 86400);
  const hh = Math.floor((s % 86400) / 3600);
  const mm = Math.floor((s % 3600) / 60);
  const ss = s % 60;
  if (d > 0) return d + "d " + hh + "h " + pad2(mm) + "m";
  if (hh > 0) return hh + "h " + pad2(mm) + "m " + pad2(ss) + "s";
  return mm + "m " + pad2(ss) + "s";
}

const labelOf = (name) => state.agents.get(name)?.label || String(name || "").split(".")[0];

/* ════════════════════════════════════════════════════════════════
   02 · Charter
   ════════════════════════════════════════════════════════════════ */

function checkIcon(ok = true) {
  const s = L.svg("svg", { class: "rule-check" + (ok ? "" : " is-fail"), viewBox: "0 0 14 14", "aria-hidden": "true" });
  s.appendChild(L.svg("path", { pathLength: "1", d: ok ? "M2.6 7.6 5.7 10.6 11.6 3.6" : "M3.5 3.5 10.5 10.5 M10.5 3.5 3.5 10.5" }));
  return s;
}

function ruleItem(text, i, ok = true, title) {
  return L.h(
    "li",
    { class: "charter-rule", style: { "--i": i }, title },
    L.h("span", { class: "rule-idx", text: pad2(i + 1) }),
    L.h("span", { class: "rule-text", text }),
    checkIcon(ok),
  );
}

function renderCharter(data) {
  const ul = $("#charterRules");
  K("charter-agent").closest("h3").removeAttribute("data-await");
  if (!data.lead || !data.charter) {
    L.setText(K("charter-agent"), "—");
    ul.replaceChildren();
    return;
  }
  L.setText(K("charter-agent"), data.lead.label);
  const sig = JSON.stringify(data.charter.plain);
  if (ul.dataset.sig === sig) return;
  ul.dataset.sig = sig;
  ul.replaceChildren(...data.charter.plain.map((line, i) => ruleItem(line, i)));
  reveal.charter(ul);
}

/* ════════════════════════════════════════════════════════════════
   Halftone waves: drift whose amplitude follows real market activity
   ════════════════════════════════════════════════════════════════ */

const waves = {
  list: [],
  energy: 0,
  amp: 0.85,
  vel: 0,
  last: performance.now(),
  running: false,
  init() {
    const hero = $("#mastheadWave");
    const band = $("#marketWave");
    if (hero) this.list.push(makeWave(hero, ["#8a5a3b", "#b88864", "#d9c5b2"], 0.3, 0.55));
    if (band) this.list.push(makeWave(band, ["#a58bfc", "#6f6680", "#3a3739"], 0.36, 1));
    L.motionQuery.addEventListener("change", () => this.kick());
    document.addEventListener("visibilitychange", () => this.kick());
    this.kick();
  },
  target() {
    return 0.82 + 0.55 * (1 - Math.exp(-this.energy));
  },
  seed(events) {
    const now = Date.now();
    for (const e of events) {
      const age = (now - Date.parse(e.time)) / 1000;
      if (!(age >= 0 && age < 900)) continue;
      this.energy += energyOf(e) * Math.exp(-age / 25);
    }
    this.amp = this.target();
    this.list.forEach((w) => w.draw(performance.now() / 1000, this.amp));
  },
  event(e) {
    this.energy = Math.min(6, this.energy + energyOf(e));
    if (e.type === "trade" && e.data) {
      const agent = state.agents.get(e.data.agent);
      const refused = e.data.status === "refused";
      const color = refused ? "#ff5c5c" : L.resolveColor(agent);
      const strength = refused ? 0.9 : Math.min(1.4, 0.55 + L.num(e.data.notionalUsd) / 2000);
      this.list.forEach((w) => w.packet(color, strength, refused));
    }
    this.kick();
  },
  kick() {
    if (this.running) return;
    if (L.reduced() || document.hidden) {
      this.list.forEach((w) => w.draw(0, 1));
      return;
    }
    this.running = true;
    this.last = performance.now();
    requestAnimationFrame((t) => this.frame(t));
  },
  frame(now) {
    if (L.reduced() || document.hidden) {
      this.running = false;
      this.kick();
      return;
    }
    const dt = Math.min(0.05, (now - this.last) / 1000);
    this.last = now;
    this.energy *= Math.exp(-dt / 25);
    const k = 10;
    const c = 2 * Math.sqrt(k);
    this.vel += (-k * (this.amp - this.target()) - c * this.vel) * dt;
    this.amp += this.vel * dt;
    let any = false;
    for (const w of this.list) {
      if (!w.visible) continue;
      any = true;
      w.advance(dt);
      w.draw(now / 1000, this.amp);
    }
    if (!any && this.list.every((w) => !w.packets.length)) {
      this.running = false;
      return;
    }
    requestAnimationFrame((t) => this.frame(t));
  },
};

function energyOf(e) {
  if (e.type === "trade") return e.data?.status === "refused" ? 0.8 : 0.6 + 0.4 * Math.min(2, L.num(e.data?.notionalUsd) / 1000 || 0);
  if (e.type === "treasury_refused") return 0.5;
  if (e.type === "nav") return 0.14;
  if (e.type === "price") return 0.05;
  if (e.type === "delisting" || e.type === "agent") return 1.2;
  return 0.03;
}

function makeWave(canvas, palette, speed, packetGain) {
  const ctx = canvas.getContext("2d");
  const w = { canvas, visible: true, phase: 0, packets: [], width: 0, height: 0 };
  let dpr = 1;
  w.resize = () => {
    const rect = canvas.getBoundingClientRect();
    w.width = rect.width;
    w.height = rect.height;
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.max(1, Math.floor(w.width * dpr));
    canvas.height = Math.max(1, Math.floor(w.height * dpr));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    w.draw(performance.now() / 1000, L.reduced() ? 1 : waves.amp);
  };
  w.advance = (dt) => {
    w.phase += speed * dt;
    const now = performance.now();
    w.packets = w.packets.filter((p) => now - p.born < p.dur);
  };
  w.packet = (color, strength, refused) => {
    if (L.reduced()) return;
    w.packets.push({ color, strength: strength * packetGain, refused, born: performance.now(), dur: refused ? 1700 : 2600 });
  };
  w.draw = (_t, amp) => {
    const { width, height } = w;
    if (!width || !height) return;
    ctx.clearRect(0, 0, width, height);
    const step = width < 640 ? 11 : 9;
    const cols = Math.ceil(width / step);
    const rows = Math.ceil(height / step);
    const t = w.phase;
    const band = height * 0.34;
    const now = performance.now();
    const spread = Math.max(60, width * 0.05);
    const live = w.packets.map((p) => {
      const q = Math.min(1, (now - p.born) / p.dur);
      const e = q < 0.5 ? 2 * q * q : 1 - Math.pow(-2 * q + 2, 2) / 2;
      const reach = p.refused ? 0.55 : 1;
      const fade = p.refused ? Math.max(0, 1 - Math.max(0, q - 0.55) / 0.45) : 1;
      return { cx: -spread + (width + 2 * spread) * e * reach, s: p.strength * fade, color: p.color };
    });
    const paths = palette.map(() => new Path2D());
    const extra = new Map();
    for (let i = 0; i <= cols; i += 1) {
      const x = i * step;
      const nx = x / Math.max(width, 1);
      const center =
        height * 0.52 +
        Math.sin(nx * Math.PI * 3.2 + t) * (height * 0.24 * amp) +
        Math.cos(nx * Math.PI * 1.6 - t * 0.6) * (height * 0.12 * amp);
      let g = 0;
      let gColor = null;
      for (const p of live) {
        const v = Math.exp(-(((x - p.cx) / spread) ** 2)) * p.s;
        if (v > g) {
          g = v;
          gColor = p.color;
        }
      }
      for (let j = 0; j <= rows; j += 1) {
        const y = j * step;
        const dist = Math.abs(y - center);
        if (dist > band) continue;
        const intensity = 1 - dist / band;
        let radius = intensity * (step * 0.36);
        if (radius < 0.55) continue;
        let path;
        if (g > 0.22 && intensity > 0.3) {
          radius = Math.min(step * 0.48, radius * (1 + 0.5 * g));
          if (!extra.has(gColor)) extra.set(gColor, new Path2D());
          path = extra.get(gColor);
        } else {
          path = paths[intensity > 0.68 ? 0 : intensity > 0.35 ? 1 : 2];
        }
        path.moveTo(x + radius, y);
        path.arc(x, y, radius, 0, Math.PI * 2);
      }
    }
    paths.forEach((p, i) => {
      ctx.fillStyle = palette[i];
      ctx.fill(p);
    });
    for (const [color, p] of extra) {
      ctx.fillStyle = color;
      ctx.fill(p);
    }
  };
  new ResizeObserver(w.resize).observe(canvas);
  new IntersectionObserver((entries) => {
    w.visible = entries[0].isIntersecting;
    if (w.visible) waves.kick();
  }).observe(canvas);
  w.resize();
  return w;
}

/* ════════════════════════════════════════════════════════════════
   03 · Agents at work: a ledger of settled trades, replayable
   ════════════════════════════════════════════════════════════════ */

const tradeKey = (t) => [t.tx?.hash || t.id, t.symbol, t.side, t.notionalUsd].join("|");

function settledTrades() {
  const byKey = new Map();
  for (const t of state.trades.values()) {
    if (!SETTLED.has(t.status) && !(t.status === "held" && t._live)) continue;
    const key = tradeKey(t);
    const prev = byKey.get(key);
    if (!prev || (t.path === "liquidation" && prev.path !== "liquidation")) byKey.set(key, t);
  }
  return [...byKey.values()].sort((a, b) => Date.parse(b.time) - Date.parse(a.time) || (a.id < b.id ? 1 : -1));
}

function badgeText(t) {
  const qty = L.num(t.quantity);
  const px = L.num(t.fillPriceUsd);
  const fill = Number.isFinite(qty) && qty > 0 && Number.isFinite(px) ? L.fixed(qty, 4) + " " + t.symbol + " @ " + L.fixed(px, 2) : t.symbol;
  switch (t.status) {
    case "filled":
      return "Settled · " + fill;
    case "approved":
      return "Approved · " + fill;
    case "held":
      return "Held · awaiting approval · " + t.symbol;
    case "denied":
      return "Denied · " + t.symbol;
    case "expired":
      return "Expired · " + t.symbol;
    default:
      return t.status + " · " + t.symbol;
  }
}

function logRow(t) {
  const agent = state.agents.get(t.agent);
  const pending = !SETTLED.has(t.status);
  return L.h(
    "li",
    { class: "log-row", "data-id": t.id, "data-key": tradeKey(t) },
    L.h("div", { class: "log-rule" }),
    L.h(
      "div",
      { class: "log-top" },
      L.h("span", { class: "log-agent" }, L.h("span", { class: "agent-dot", style: { background: L.agentColor(agent || { label: labelOf(t.agent) }) } }), t.agent),
      L.h("span", { class: "log-badge" + (pending ? " is-pending" : ""), text: badgeText(t) }),
    ),
    L.h("div", { class: "log-body" }, L.h("span", { class: "log-reason", text: t.reason }), L.h("span", { class: "log-amount num-mono", text: L.amount(t.notionalUsd) })),
  );
}

const ledger = {
  ul: null,
  bar: null,
  items: [], // { t, el, h } newest first
  record: [],
  reserved: 0,
  token: 0,
  playing: false,
  visible: false,
  started: false,
  liveTimer: 0,
  init() {
    this.ul = $("#activityLog");
    this.bar = $("#replayBar");
    this.ul.classList.add("is-ledger");
    $("#replayTradesBtn").addEventListener("click", () => {
      this.started = true;
      this.play();
    });
    let width = 0;
    new ResizeObserver((entries) => {
      const w = entries[0].contentRect.width;
      if (Math.abs(w - width) < 0.5) return;
      width = w;
      this.relayout();
    }).observe(this.ul);
    new IntersectionObserver(
      (entries) => {
        this.visible = entries[0].isIntersecting;
        this.maybeStart();
      },
      { rootMargin: "0px 0px -18% 0px", threshold: 0.01 },
    ).observe(this.ul);
  },
  maybeStart() {
    if (this.visible && !this.started && this.record.length > LEDGER_ROWS && !L.reduced()) {
      this.started = true;
      this.play({ lead: REPLAY_LEAD });
    }
  },
  setMode(mode) {
    this.bar.dataset.mode = mode;
    $$(".replay-state", this.bar).forEach((s) => s.setAttribute("aria-hidden", String(s.dataset.state !== (mode === "live" ? "live" : "replay"))));
  },
  measure(trades) {
    const rows = trades.map((t) => {
      const row = logRow(t);
      row.classList.add("log-measure");
      this.ul.appendChild(row);
      return row;
    });
    const heights = rows.map((row) => row.offsetHeight);
    rows.forEach((row) => row.remove());
    return heights;
  },
  reserve() {
    const pool = [...this.record, ...this.items.map((i) => i.t)];
    if (!pool.length) return;
    const heights = this.measure(pool).sort((a, b) => b - a);
    const need = heights.slice(0, LEDGER_ROWS).reduce((s, x) => s + x, 0);
    const current = this.items.reduce((s, i) => s + i.h, 0);
    this.reserved = Math.max(need, current);
    this.ul.style.height = this.reserved + "px";
  },
  setRecord(trades) {
    this.record = trades;
    if (this.playing) return;
    this.items.forEach((i) => i.el.remove());
    this.items = trades.slice(0, LEDGER_ROWS).map((t) => {
      const el = logRow(t);
      el.classList.add("no-move");
      this.ul.appendChild(el);
      return { t, el, h: 0 };
    });
    this.reserve();
    this.layout(false);
    this.maybeStart();
  },
  relayout() {
    if (!this.items.length && !this.record.length) return;
    this.items.forEach((i) => i.el.classList.add("no-move"));
    this.reserve();
    this.layout(false);
  },
  layout(animate = true) {
    let y = 0;
    for (const item of this.items) {
      item.h = item.el.offsetHeight;
      item.el.classList.toggle("no-move", !animate);
      item.el.style.translate = "0 " + y + "px";
      y += item.h;
    }
    if (y > this.reserved) {
      this.reserved = y;
      this.ul.style.height = y + "px";
    }
    if (!animate) requestAnimationFrame(() => this.items.forEach((i) => i.el.classList.remove("no-move")));
  },
  push(t) {
    const el = logRow(t);
    el.classList.add("no-move");
    el.style.translate = "0 0px";
    this.ul.prepend(el);
    const item = { t, el, h: el.offsetHeight };
    void el.offsetWidth;
    el.classList.remove("no-move");
    this.items.unshift(item);
    while (this.items.length > LEDGER_ROWS) this.exit(this.items.pop());
    this.layout(true);
    this.enter(el, t);
  },
  update(t) {
    const item = this.items.find((i) => i.t.id === t.id);
    if (!item) return false;
    item.t = t;
    const badge = $(".log-badge", item.el);
    badge.classList.toggle("is-pending", !SETTLED.has(t.status));
    L.setText(badge, badgeText(t));
    if (SETTLED.has(t.status) && !L.reduced()) {
      $(".log-rule", item.el).animate([{ transform: "scaleX(0)" }, { transform: "scaleX(1)" }], { duration: 520, easing: L.EASE_OUT });
    }
    return true;
  },
  // A trade settling: it takes the top slot and its rule is drawn across the ledger in its agent's colour.
  enter(el, t) {
    if (L.reduced()) {
      el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 180, easing: "ease-out" });
      return;
    }
    el.animate([{ opacity: 0, transform: "translateY(-12px)" }, { opacity: 1, transform: "none" }], { duration: 260, easing: L.EASE_OUT });
    const rule = $(".log-rule", el);
    const ink = L.resolveColor(state.agents.get(t?.agent) || { label: labelOf(t?.agent) });
    const rest = getComputedStyle(rule).backgroundColor;
    rule.animate(
      [
        { transform: "scaleX(0)", backgroundColor: ink },
        { transform: "scaleX(1)", backgroundColor: ink, offset: 0.55 },
        { transform: "scaleX(1)", backgroundColor: rest },
      ],
      { duration: 1100, easing: L.EASE_OUT },
    );
  },
  exit(item, delay = 0, dir = 1) {
    const el = item.el;
    const anim = L.reduced()
      ? el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 150, delay, easing: "ease-in", fill: "forwards" })
      : el.animate([{ opacity: 1 }, { opacity: 0, transform: "translateY(" + 10 * dir + "px)" }], { duration: 180, delay, easing: "cubic-bezier(0.4, 0, 1, 1)", fill: "forwards" });
    anim.onfinish = () => el.remove();
  },
  // Rewinds the tape to an older page of real trades in one move: the rows leave upward as the
  // older ones arrive from below, so every slot always holds a real trade.
  rewind(trades) {
    const old = this.items;
    this.items = trades.map((t) => {
      const el = logRow(t);
      el.classList.add("no-move");
      this.ul.appendChild(el);
      return { t, el, h: 0 };
    });
    this.layout(false);
    old.forEach((item) => this.exit(item, 0, -1));
    const rm = L.reduced();
    this.items.forEach(({ el }) =>
      el.animate(rm ? [{ opacity: 0 }, { opacity: 1 }] : [{ opacity: 0, transform: "translateY(12px)" }, { opacity: 1, transform: "none" }], { duration: rm ? 180 : 240, easing: L.EASE_OUT }),
    );
  },
  progress(p) {
    $("#replayProgress").style.transform = "scaleX(" + p + ")";
  },
  async wait(ms, token) {
    let left = ms;
    while (left > 0) {
      if (token !== this.token) return false;
      const step = Math.min(100, left);
      await L.sleep(step);
      if (this.visible && !document.hidden) left -= step;
    }
    return token === this.token;
  },
  // Plays the real settled trades oldest first. The ledger keeps its four rows the whole time: it
  // rewinds to the four oldest, then each later trade settles into the top slot and pushes the rest down,
  // until the newest four are back where they were at rest.
  async play({ lead = 0 } = {}) {
    const seq = [...this.record].reverse();
    if (!seq.length) return;
    const token = ++this.token;
    window.clearTimeout(this.liveTimer);
    if (lead && !(await this.wait(lead, token))) return;
    this.playing = true;
    this.setMode("replay");
    beat($(".replay-dot", this.bar));
    const first = Math.min(LEDGER_ROWS, seq.length);
    if (seq.length > LEDGER_ROWS) {
      this.reserve();
      this.rewind(seq.slice(0, first).reverse());
    }
    this.mark(first, seq);
    if (!(await this.wait(first === seq.length ? 900 : REPLAY_STEP, token))) return;
    for (let i = first; i < seq.length; i += 1) {
      this.push(seq[i]);
      this.mark(i + 1, seq);
      beat($(".replay-dot", this.bar));
      if (!(await this.wait(i === seq.length - 1 ? 900 : REPLAY_STEP, token))) return;
    }
    this.playing = false;
    this.setMode("idle");
    this.progress(0);
  },
  // The counter: how far into the real sequence the ledger is, and when that trade settled.
  mark(n, seq) {
    this.progress(n / seq.length);
    L.setText($("#replayPlayhead"), String(n).padStart(String(seq.length).length, "0") + " / " + seq.length + " · " + L.istStamp(seq[n - 1].time));
  },
  stopReplay() {
    if (!this.playing) return;
    this.token += 1;
    this.playing = false;
    const keep = new Set(this.record.slice(0, LEDGER_ROWS).map((t) => t.id));
    this.items.filter((i) => !keep.has(i.t.id)).forEach((i) => this.exit(i));
    const have = new Map(this.items.filter((i) => keep.has(i.t.id)).map((i) => [i.t.id, i]));
    this.items = this.record.slice(0, LEDGER_ROWS).map((t) => {
      if (have.has(t.id)) return have.get(t.id);
      const el = logRow(t);
      el.classList.add("no-move");
      this.ul.appendChild(el);
      el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200, easing: "ease-out" });
      return { t, el, h: 0 };
    });
    this.layout(true);
  },
  live(t, prevStatus) {
    if (this.update(t)) {
      this.record = settledTrades();
      this.markLive(t);
      return;
    }
    const nowSettled = SETTLED.has(t.status) && !SETTLED.has(prevStatus || "");
    if (prevStatus && !nowSettled) {
      this.record = settledTrades();
      return;
    }
    this.stopReplay();
    this.record = settledTrades();
    this.reserve();
    this.push(t);
    this.markLive(t);
  },
  // A refresh can find trades the stream did not deliver (after a reset): they enter like live ones.
  sync() {
    const next = settledTrades();
    this.record = next;
    if (this.playing) return;
    if (!this.items.length) {
      this.setRecord(next);
      return;
    }
    const byId = new Map(next.map((t) => [t.id, t]));
    for (const item of this.items) {
      const t = byId.get(item.t.id);
      if (t && t.status !== item.t.status) this.update(t);
    }
    const shown = new Set(this.items.map((i) => i.t.id));
    const newest = Date.parse(this.items[0].t.time);
    const fresh = next.filter((t) => !shown.has(t.id) && Date.parse(t.time) > newest);
    if (!fresh.length) return;
    const latest = fresh[0];
    if (fresh.length > LEDGER_ROWS) this.setRecord(next);
    else {
      this.reserve();
      fresh.reverse().forEach((t) => this.push(t));
    }
    this.markLive(latest);
  },
  // Live mode's playhead names when the arriving trade happened, never a stale replay position.
  markLive(t) {
    this.setMode("live");
    this.progress(0);
    if (t) L.setText($("#replayPlayhead"), L.istStamp(t.time));
    beat($(".replay-dot", this.bar));
    window.clearTimeout(this.liveTimer);
    this.liveTimer = window.setTimeout(() => this.setMode("idle"), 30000);
  },
};

/* ════════════════════════════════════════════════════════════════
   04 · Refused trades
   ════════════════════════════════════════════════════════════════ */

function refusedTrades() {
  const seen = new Set();
  const out = [];
  const all = [...state.trades.values()].filter((t) => t.status === "refused" && t.refusal).sort((a, b) => Date.parse(b.time) - Date.parse(a.time));
  for (const t of all) {
    const key = t.agent + "|" + t.refusal.code;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(t);
    if (out.length === 4) break;
  }
  return out;
}

function refusalCard(t) {
  const agent = state.agents.get(t.agent);
  const time = t.tx?.url
    ? L.h("a", { class: "refusal-time", href: t.tx.url, target: "_blank", rel: "noopener", title: "The reverted transaction on Etherscan", text: L.istStamp(t.time) })
    : L.h("span", { class: "refusal-time", text: L.istStamp(t.time) });
  return L.h(
    "div",
    { class: "refusal-card", "data-id": t.id },
    L.h("div", { class: "refusal-meta" }, L.h("span", { class: "refusal-agent" }, L.h("span", { class: "agent-dot", style: { background: L.agentColor(agent || { label: labelOf(t.agent) }) } }), t.agent), time),
    L.h("div", { class: "refusal-inner-frame" }, L.h("div", { class: "refusal-struck", text: t.reason }), L.h("div", { class: "refusal-reason", text: t.refusal.message })),
    L.h("div", { class: "revert-code", title: "revert " + t.refusal.revert }, "revert ", L.h("span", { class: "revert-call", text: L.revertCode(t.refusal) })),
  );
}

function renderRefusals(freshId) {
  const grid = $("#refusalsGrid");
  const list = refusedTrades();
  const sig = list.map((t) => t.id).join(",");
  if (grid.dataset.sig === sig) return;
  grid.dataset.sig = sig;
  const prevHeight = grid.offsetHeight;
  grid.replaceChildren(...list.map(refusalCard));
  if (freshId) grid.style.minHeight = prevHeight + "px";
  strikeAll();
  $$(".refusal-card", grid).forEach((card) => {
    if (card.dataset.id === freshId) {
      card.classList.add("is-fresh");
      if (!L.reduced()) refusalHit(card);
    } else {
      refusalBeat.arm(card);
    }
  });
}

// The card is whole at rest: trade, reason and revert are always readable. The first time a card
// is seen, its refusal plays once: the strike is drawn through the attempted trade, then the
// revert lands on the chain's error with a short knock.
const refusalBeat = {
  io: null,
  arm(card) {
    if (L.reduced() || !("IntersectionObserver" in window)) return;
    const r = card.getBoundingClientRect();
    if (r.top < window.innerHeight && r.bottom > 0) return;
    card.classList.add("is-armed");
    this.io ??= new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (!e.isIntersecting) continue;
          this.io.unobserve(e.target);
          refusalHit(e.target);
        }
      },
      { threshold: 0.5 },
    );
    this.io.observe(card);
  },
};

function refusalHit(card) {
  card.classList.remove("is-armed");
  if (L.reduced()) return;
  const lines = $$(".strike-line", card);
  lines.forEach((l, i) =>
    l.animate([{ transform: "scaleX(0)" }, { transform: "scaleX(1)" }], { duration: 420, delay: 100 + i * 140, easing: "cubic-bezier(0.22, 1, 0.36, 1)", fill: "backwards" }),
  );
  const at = 100 + lines.length * 140 + 320;
  const chip = $(".revert-code", card);
  chip.animate(
    [{ transform: "none" }, { transform: "translateX(-3px)" }, { transform: "translateX(2px)" }, { transform: "translateX(-1px)" }, { transform: "none" }],
    { duration: 320, delay: at, easing: "ease-out" },
  );
  chip.animate(
    [
      { backgroundColor: "rgba(180, 35, 24, 0.22)", borderColor: "rgba(180, 35, 24, 0.7)" },
      { backgroundColor: "rgba(180, 35, 24, 0.08)", borderColor: "rgba(180, 35, 24, 0.22)" },
    ],
    { duration: 900, delay: at, easing: "ease-out" },
  );
}

// One strike per rendered line, positioned like Juice's ::after (or mid-line for a removed name).
function strikeLines(el, { midline = false } = {}) {
  $$(".strike-line", el).forEach((n) => n.remove());
  const text = el.firstChild;
  if (!text || !el.getClientRects().length) return;
  const range = document.createRange();
  range.selectNodeContents(el);
  const box = el.getBoundingClientRect();
  const lh = parseFloat(getComputedStyle(el).lineHeight) || 23;
  const lines = [];
  for (const r of range.getClientRects()) {
    if (r.width < 1) continue;
    const idx = Math.max(0, Math.round((r.top - box.top) / lh - 0.15));
    const line = lines[idx] || (lines[idx] = { left: r.left, right: r.right });
    line.left = Math.min(line.left, r.left);
    line.right = Math.max(line.right, r.right);
  }
  lines.forEach((line, i) => {
    if (!line) return;
    const s = L.h("span", { class: "strike-line" + (midline ? " is-name" : ""), "aria-hidden": "true" });
    s.style.left = line.left - box.left + "px";
    s.style.width = line.right - line.left + "px";
    s.style.top = (midline ? i * lh + lh * 0.56 : (i + 1) * lh - 9 - 2.5) + "px";
    s.style.setProperty("--line", i);
    s.style.setProperty("--s0", 6 + i * 6 + "%");
    s.style.setProperty("--s1", (midline ? 26 : 18) + i * 6 + "%");
    el.appendChild(s);
  });
  el.classList.add("has-lines");
}

function strikeAll() {
  $$(".refusal-struck").forEach((el) => strikeLines(el));
  const name = $(".payout-name-text");
  if (name) {
    if (name.classList.contains("is-removed")) strikeLines(name, { midline: true });
    else $$(".strike-line", name).forEach((n) => n.remove());
  }
}

/* ════════════════════════════════════════════════════════════════
   05 · Delisted, paid out
   ════════════════════════════════════════════════════════════════ */

function navAtTrigger(dl) {
  const m = /([0-9]+\.[0-9]+)\s*USDC/.exec(dl?.message || "");
  return m ? m[1] : null;
}

const DELIST_CAUSE = { nav_floor: "Charter floor breached", charter_expired: "Charter expired", guardian_halt: "Halted by the guardian" };

function renderDelisting(data) {
  const a = data.latestDelisted;
  $("#delisted").hidden = !a;
  if (!a) return;
  const dl = a.delisting;
  const nav = navAtTrigger(dl);
  const trades = data.trades.get(a.name) || [];
  const sale = trades.find((t) => t.path === "liquidation" && SETTLED.has(t.status));
  const red = dl.redemption;
  const liq = dl.liquidation;
  const paid = red?.holdersPaid > 0;
  fill(K("dl-title"), paid ? "Delisted, paid out" : "Delisted");
  fill(K("dl-cause"), DELIST_CAUSE[dl.reason] || "Delisted");
  fill(K("dl-halt"), "Pool halted · " + (paid ? "Redeemed at NAV" : red ? "Redeemable at NAV" : liq?.status === "settled" ? "Holdings sold" : "Sale awaits approval"));

  const nameEl = K("dl-name");
  nameEl.dataset.text = a.name;
  nameEl.textContent = a.name;
  nameEl.classList.toggle("is-removed", !!dl.nameRemovedAt);
  requestAnimationFrame(strikeAll);
  L.setText(K("dl-date"), L.istDate(dl.triggeredAt));

  const copy = $("#payoutCopy");
  const strong = (t) => L.h("strong", { text: t });
  const parts = [strong(a.name)];
  if (dl.reason === "nav_floor" && nav) parts.push(" fell to a NAV per share of ", strong(nav + " USDC"), ", below its charter's floor, on " + L.istDate(dl.triggeredAt) + ".");
  else parts.push(" was delisted on " + L.istDate(dl.triggeredAt) + ". " + dl.message);
  if (liq?.status === "settled") {
    parts.push(" Its pool halted, the guardian sold ", strong(L.usdc(liq.proceedsUsd)), sale ? " of " + sale.symbol : "");
    if (paid) parts.push(", and its ", strong(red.holdersPaid + (red.holdersPaid === 1 ? " holder" : " holders")), " were paid ", strong(L.usdc(red.paidUsd)), " at ", strong(L.fixed(red.payoutPerShareUsd, 4)), " a share.");
    else if (red) parts.push(", and holders can redeem at ", strong(L.fixed(red.payoutPerShareUsd, 4)), " a share.");
    else parts.push(".");
  } else {
    parts.push(" Its pool halted; the guardian's sale of its holdings waits for approval.");
  }
  if (dl.nameRemovedAt && dl.replacement) parts.push(" Its ENS name was removed and ", strong(labelOf(dl.replacement)), " replaced it.");
  else if (dl.nameRemovedAt) parts.push(" Its ENS name was removed.");
  else if (dl.replacement) parts.push(" ", strong(labelOf(dl.replacement)), " replaced it.");
  copy.replaceChildren(...parts.map((p) => (typeof p === "string" ? document.createTextNode(p) : p)));

  L.setText(K("dl-sold-symbol"), sale ? sale.symbol : "Holdings");
  L.setText(K("dl-sold"), liq?.proceedsUsd ? L.usdc(liq.proceedsUsd) : "Pending");
  L.setText(K("dl-holders"), red ? String(red.holdersPaid) : "—");
  L.setText(K("dl-paid"), red ? L.usdc(red.paidUsd) : "Pending");
  L.setText(K("dl-redemption"), red ? L.fixed(red.payoutPerShareUsd, 4) + " / share" : "Pending");
  L.setText(K("dl-nav"), nav ? nav + " USDC" : "—");
  L.setText(K("dl-payout"), red ? L.fixed(red.payoutPerShareUsd, 4) + " USDC" : "—");

  renderPlot(a, dl, nav, data.delistedCharter?.navFloorPerShareUsd, { steps: payoutSteps(data.delistingEvents, dl), sale });
}

// Each holder's redemption, read from the agent's own delisting events: the time it landed and the
// running total the API reported after it. Kept only when it ends on the Delisting object's own count.
function payoutSteps(events, dl) {
  const red = dl.redemption;
  if (!red || !(red.holdersPaid > 0) || !events?.length) return [];
  const steps = [];
  let seen = 0;
  for (const e of [...events].sort((x, y) => x.seq - y.seq)) {
    const r = e.data?.redemption;
    if (!r || !(r.holdersPaid > seen)) continue;
    seen = r.holdersPaid;
    steps.push({ time: e.time, holders: r.holdersPaid, paidUsd: r.paidUsd });
  }
  const last = steps[steps.length - 1];
  return last && last.holders === red.holdersPaid && L.num(last.paidUsd) === L.num(red.paidUsd) ? steps : [];
}

const PAYOUT_STEP = 700;
const NARROW_PLOT = window.matchMedia("(max-width: 640px)");
const plot = { landed: false, stamp: null, geom: null, watching: false, check: null, steps: [], payout: NaN, timers: [] };

function stampLines(step, last) {
  if (!step) return [last.name + " at " + L.fixed(last.v, 4), ""];
  return [L.istTime(step.time) + " · " + step.holders + (step.holders === 1 ? " holder" : " holders") + " paid", L.usdc(step.paidUsd) + " at " + L.fixed(last.v, 4)];
}

function renderPlot(a, dl, nav, floorStr, { steps = [], sale = null } = {}) {
  const svgEl = $("#payoutSvg");
  const box = $("#payoutPlot");
  const paid = dl.redemption?.holdersPaid > 0;
  const soldAt = dl.liquidation?.status === "settled" ? dl.liquidation.settledAt : null;
  const sig = JSON.stringify([a.name, a.listedAt, a.ipoPriceUsd, dl.triggeredAt, nav, soldAt, dl.redemption?.payoutPerShareUsd, paid, floorStr, steps, sale?.symbol]);
  if (box.dataset.sig === sig) return;
  box.dataset.sig = sig;
  $$(".plot-label, .plot-stamp, .plot-axis", box.parentElement).forEach((n) => n.remove());
  box.parentElement.classList.remove("has-stamp");
  svgEl.replaceChildren();
  plot.timers.forEach((t) => window.clearTimeout(t));
  plot.timers = [];
  const pts = [{ t: a.listedAt, v: L.num(a.ipoPriceUsd), name: "Listed" }];
  if (nav) pts.push({ t: dl.triggeredAt, v: L.num(nav), name: "Breached" });
  if (dl.redemption && soldAt) {
    // Holders were paid when they redeemed, not when the guardian sold: the times come from their redemptions.
    const first = steps[0];
    const lastStep = steps[steps.length - 1];
    const when = !lastStep ? "" : steps.length === 1 ? L.istClock(lastStep.time) : L.istClock(first.time) + "–" + L.istClock(lastStep.time);
    pts.push({ t: lastStep?.time ?? null, when, v: L.num(dl.redemption.payoutPerShareUsd), name: paid ? "Paid out" : "Redeemable", payout: true });
  }
  const floor = L.num(floorStr);
  const values = pts.map((p) => p.v).concat(Number.isFinite(floor) ? [floor] : []);
  const hi = Math.max(...values);
  const lo = Math.min(...values);
  const span = hi - lo || hi * 0.01 || 1;
  const top = 14;
  const bottom = 94;
  const Y = (v) => top + ((hi - v) / span) * (bottom - top);
  const xs = pts.length === 3 ? [16, 121, 226] : pts.length === 2 ? [16, 226] : [121];
  pts.forEach((p, i) => {
    p.x = xs[i];
    p.y = Y(p.v);
  });
  const pctX = (x) => (x / 242) * 100 + "%";
  const pctY = (y) => (y / 110) * 100 + "%";

  if (Number.isFinite(floor)) {
    svgEl.appendChild(L.svg("line", { class: "chart-line", x1: 4, y1: Y(floor), x2: 238, y2: Y(floor), stroke: "#6b686b", "stroke-dasharray": "4 4" }));
    const fl = L.h("span", { class: "plot-label plot-label-floor", text: "Floor " + L.fixed(floor, 6) });
    fl.style.left = pctX(4);
    fl.style.top = "calc(" + pctY(Y(floor)) + " + 6px)";
    box.appendChild(fl);
  }
  if (pts[1]) {
    svgEl.appendChild(L.svg("line", { class: "plot-halt", x1: pts[1].x, y1: 3, x2: pts[1].x, y2: 107, stroke: "#ff5c5c", "stroke-width": 1, "stroke-dasharray": "2 3", opacity: 0.75 }));
    const hl = L.h("span", { class: "plot-label is-halt plot-label-halt", text: "Pool halted" });
    hl.style.left = "calc(" + pctX(pts[1].x) + " + 7px)";
    hl.style.top = "0px";
    box.appendChild(hl);
    if (soldAt) {
      // liquidation.settledAt: when the guardian's sale of the holdings settled.
      const sl = L.h("span", { class: "plot-label plot-label-sold", title: "The guardian sold " + (sale?.symbol || "the holdings") + " at " + L.istStamp(soldAt), text: "Sold " + L.istTime(soldAt) });
      sl.style.left = "calc(" + pctX(pts[1].x) + " + 7px)";
      sl.style.top = "16px";
      box.appendChild(sl);
    }
  }
  for (let i = 1; i < pts.length; i += 1) {
    svgEl.appendChild(L.svg("path", { class: "plot-seg plot-seg-" + i, d: "M" + pts[i - 1].x + "," + pts[i - 1].y + " L" + pts[i].x + "," + pts[i].y, stroke: "#a794ff", pathLength: 1 }));
  }
  pts.forEach((p, i) => {
    const payout = !!p.payout;
    svgEl.appendChild(L.svg("circle", { class: "plot-dot plot-dot-" + i, cx: p.x, cy: p.y, r: i === 0 ? 3.2 : 4.2, fill: payout ? "#2f7fe0" : "#6e5cd0" }));
  });
  const ipo = L.h("span", { class: "plot-label plot-label-ipo", text: "LISTING NAV " + L.fixed(pts[0].v, 4) });
  ipo.style.left = "calc(" + pctX(pts[0].x) + " + 12px)";
  ipo.style.top = "calc(" + pctY(pts[0].y) + " - 7px)";
  box.appendChild(ipo);

  const axis = L.h("div", { class: "plot-axis" });
  pts.forEach((p, i) => {
    const when = p.payout ? p.when : L.istClock(p.t);
    const time = when ? L.h("span", { class: "plot-time" }, when, L.h("span", { class: p.payout ? "plot-tz" : null, text: " IST" })) : null;
    const lab = L.h("span", { class: "plot-label" }, p.name + (when ? " " : ""), time);
    lab.style.left = pctX(p.x);
    lab.style.transform = i === 0 ? "translateX(-4px)" : i === pts.length - 1 ? "translateX(calc(-100% + 4px))" : "translateX(-50%)";
    axis.appendChild(lab);
  });
  box.after(axis);

  const last = pts[pts.length - 1];
  if (last.payout) {
    const [l1, l2] = stampLines(steps[steps.length - 1], last);
    const stamp = L.h("span", { class: "plot-stamp" }, L.h("span", { class: "stamp-line", text: l1 }), l2 ? L.h("span", { class: "stamp-line", text: l2 }) : null);
    plot.steps = steps;
    plot.last = last;
    const above = Number.isFinite(floor) ? Math.min(Y(floor), last.y) : last.y;
    stamp.style.right = 100 - (last.x / 242) * 100 + "%";
    stamp.style.bottom = "calc(" + (100 - (above / 110) * 100) + "% + 12px)";
    box.appendChild(stamp);
    box.parentElement.classList.add("has-stamp");
    plot.stamp = stamp;
    plot.geom = { pts, floorY: Number.isFinite(floor) ? Y(floor) : null };
    plot.landed = false;
    placeStamp();
    reveal.plot($("#payoutChart"));
  }
}

// Sits the stamp right-aligned on the payout dot, as low as it can go without covering the floor,
// a dot or a drawn segment; if that would cover a label, it falls back to just above the dot.
function placeStamp() {
  const s = plot.stamp;
  const g = plot.geom;
  if (!s?.isConnected || !g) return;
  const box = s.parentElement;
  // On a phone the plot is too narrow to hold the payout beside its line: the stamp sits in the
  // row reserved for it under the axis (motion.css), right-aligned under "Paid out".
  if (NARROW_PLOT.matches) {
    s.style.right = "";
    s.style.bottom = "";
    return;
  }
  const bb = box.getBoundingClientRect();
  const sv = $("#payoutSvg").getBoundingClientRect();
  if (!sv.width) return;
  const px = (x) => sv.left - bb.left + (x / 242) * sv.width;
  const py = (y) => sv.top - bb.top + (y / 110) * sv.height;
  const last = g.pts[g.pts.length - 1];
  const right = px(last.x);
  const left = right - s.offsetWidth;
  const h = s.offsetHeight;
  const base = Math.min(py(last.y), g.floorY === null ? Infinity : py(g.floorY)) - 12;
  let bottom = base;
  for (let i = 1; i < g.pts.length; i += 1) {
    const a = g.pts[i - 1];
    const b = g.pts[i];
    const x0 = Math.max(left, px(a.x));
    const x1 = Math.min(right, px(b.x));
    if (x0 > x1) continue;
    const yAt = (x) => py(a.y) + ((x - px(a.x)) / (px(b.x) - px(a.x))) * (py(b.y) - py(a.y));
    bottom = Math.min(bottom, yAt(x0) - 8, yAt(x1) - 8);
  }
  const labels = $$(".plot-label", box).map((n) => n.getBoundingClientRect());
  const covers = (y) => y - h < 0 || labels.some((r) => r.left - bb.left < right && r.right - bb.left > left && r.top - bb.top < y && r.bottom - bb.top > y - h);
  if (covers(bottom)) bottom = base;
  s.style.right = box.clientWidth - right + "px";
  s.style.bottom = box.clientHeight - bottom + "px";
}

function landStamp() {
  if (!plot.stamp || plot.landed) return;
  plot.landed = true;
  plot.stamp.classList.remove("is-waiting");
  plot.stamp.classList.remove("is-landed");
  void plot.stamp.offsetWidth;
  plot.stamp.classList.add("is-landed");
  playPayouts();
}

// The payout lands one real redemption at a time: each step is a holder's redemption, at its own time,
// with the running total the API reported after it. It ends on the final count and stays there.
function playPayouts() {
  plot.timers.forEach((t) => window.clearTimeout(t));
  plot.timers = [];
  const steps = plot.steps;
  if (steps.length < 2 || L.reduced()) return;
  setStamp(steps[0], false);
  steps.slice(1).forEach((s, i) => plot.timers.push(window.setTimeout(() => setStamp(s, true), PAYOUT_STEP * (i + 1))));
}

function setStamp(step, fade) {
  const lines = $$(".stamp-line", plot.stamp);
  stampLines(step, plot.last).forEach((text, i) => {
    if (!lines[i]) return;
    if (fade) L.setText(lines[i], text);
    else {
      lines[i].dataset.text = text;
      lines[i].textContent = text;
    }
  });
}

function watchStamp() {
  if (plot.watching) {
    requestAnimationFrame(plot.check);
    return;
  }
  plot.watching = true;
  let queued = false;
  const check = (plot.check = () => {
    queued = false;
    const dot = $(".plot-dot-2");
    if (!dot || !plot.stamp) return;
    const anim = dot.getAnimations().find((x) => x.timeline && !(x.timeline instanceof DocumentTimeline));
    if (!anim) return;
    const p = anim.effect.getComputedTiming().progress ?? 0;
    const done = p >= 0.999;
    if (done && !plot.landed) landStamp();
    if (!done && plot.landed && p < 0.05) {
      plot.landed = false;
      plot.timers.forEach((t) => window.clearTimeout(t));
      plot.timers = [];
      setStamp(plot.steps[plot.steps.length - 1], false);
      plot.stamp.classList.remove("is-landed");
      plot.stamp.classList.add("is-waiting");
    }
  });
  window.addEventListener("scroll", () => {
    if (!queued) {
      queued = true;
      requestAnimationFrame(check);
    }
  }, { passive: true });
  requestAnimationFrame(check);
}

/* ════════════════════════════════════════════════════════════════
   Live leaderboard
   ════════════════════════════════════════════════════════════════ */

const rowFields = (a, first) => ({
  price: a.sharePriceUsd === null ? "Halted" : L.fixed(a.sharePriceUsd, 4) + (first ? " USDC" : ""),
  nav: L.fixed(a.navPerShareUsd, 4),
  prem: a.premiumPct === null ? "—" : L.pct(a.premiumPct),
  ret: L.pct(a.returnPct),
  spy: "S&P 500 " + L.pct(a.spyReturnPct),
  treasury: L.usdc(a.navUsd),
});

function agentRow(a, i) {
  const f = rowFields(a, i === 0);
  const tr = L.h(
    "tr",
    { class: "agent-row", tabindex: "0", "data-agent": a.label, "data-name": a.name },
    L.h(
      "td",
      { "data-label": "Agent" },
      L.h("div", { class: "agent-id" }, L.h("span", { class: "agent-dot", style: { background: L.agentColor(a) } }), L.h("span", { class: "agent-name", text: a.name })),
      L.h("div", { class: "agent-desc", text: a.strategy?.summary || "" }),
    ),
    L.h("td", { "data-label": "Share price", class: "num-mono", "data-f": "price", text: f.price }),
    L.h("td", { "data-label": "NAV / share", class: "num-mono", "data-f": "nav", text: f.nav }),
    L.h("td", { "data-label": "Premium", class: "num-mono prem-val", "data-f": "prem", text: f.prem }),
    L.h(
      "td",
      { "data-label": "Return vs S&P 500" },
      L.h("div", { class: "ret-beat" }, L.h("span", { class: "ret-main num-mono", "data-f": "ret", text: f.ret }), L.h("span", { class: "ret-bench num-mono", "data-f": "spy", text: f.spy })),
    ),
    L.h("td", { "data-label": "Treasury", class: "num-mono", "data-f": "treasury", text: f.treasury }),
  );
  return tr;
}

function renderLeaderboard() {
  const tbody = $("#agentRows");
  const sig = state.listed.map((a) => a.name).join(",");
  L.setText(K("lb-count"), String(state.listed.length));
  L.setText(K("lb-ipo"), ipoSentence(state.listed));
  if (tbody.dataset.sig === sig) {
    updateLeaderboard();
    return;
  }
  tbody.dataset.sig = sig;
  tbody.replaceChildren(...state.listed.map((a, i) => agentRow(a, i)));
  $$(".agent-row", tbody).forEach((row) => {
    row.addEventListener("click", () => drawer.open(row.dataset.agent, row));
    row.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        drawer.open(row.dataset.agent, row);
      }
    });
    row.addEventListener("pointerenter", (e) => {
      if (e.pointerType === "mouse") L.loadAgent(row.dataset.agent).catch(() => {});
    });
    row.addEventListener("focus", () => L.loadAgent(row.dataset.agent).catch(() => {}));
  });
}

function ipoSentence(agents) {
  const text = ipoPriceText(agents);
  if (text === "—") return "";
  return (text.includes("–") ? "Listed at NAVs per share of " : "Each listed at a NAV per share of ") + text + ".";
}

// The API's leaderboard order: return since listing, highest first, agents with no value last.
function byReturn(list) {
  const r = (a) => (Number.isFinite(L.num(a.returnPct)) ? L.num(a.returnPct) : -Infinity);
  return [...list].sort((a, b) => r(b) - r(a));
}
function visualOrder() {
  return byReturn(state.listed);
}

function updateLeaderboard(changed) {
  const order = visualOrder();
  const first = order[0]?.name;
  for (const a of state.listed) {
    const row = $('.agent-row[data-name="' + CSS.escape(a.name) + '"]');
    if (!row) continue;
    const f = rowFields(a, a.name === first);
    const prev = changed?.get(a.name);
    for (const key of Object.keys(f)) {
      const cell = $('[data-f="' + key + '"]', row);
      if (!cell) continue;
      const dir = prev ? Math.sign(numericOf(key, a) - numericOf(key, prev)) : 0;
      L.morphText(cell, f[key], { direction: dir });
    }
  }
  reorderRows(order);
}

function numericOf(key, a) {
  return L.num({ price: a.sharePriceUsd, nav: a.navPerShareUsd, prem: a.premiumPct, ret: a.returnPct, spy: a.spyReturnPct, treasury: a.navUsd }[key]);
}

// Rank changes move rows by transform only, so the table never shifts its layout.
function reorderRows(order) {
  const rows = $$("#agentRows .agent-row");
  if (rows.length < 2) return;
  const byName = new Map(rows.map((r) => [r.dataset.name, r]));
  const outer = (r) => r.offsetHeight + (parseFloat(getComputedStyle(r).marginBottom) || 0);
  const base = rows[0].offsetTop;
  let y = base;
  const animate = !L.reduced();
  for (const a of order) {
    const r = byName.get(a.name);
    if (!r) continue;
    r.classList.toggle("no-move", !animate);
    r.style.translate = "0 " + (y - r.offsetTop) + "px";
    y += outer(r);
  }
}

/* ════════════════════════════════════════════════════════════════
   Agent drawer: shared-element View Transition from the row
   ════════════════════════════════════════════════════════════════ */

const drawer = {
  el: null,
  panel: null,
  label: null,
  source: null,
  vt: null,
  init() {
    this.el = $("#agentDrawer");
    this.panel = $("#drawerPanel");
    $("#drawerClose").addEventListener("click", () => this.close());
    this.el.addEventListener("click", (e) => {
      if (e.target === this.el) this.close();
    });
    document.addEventListener("keydown", (e) => {
      if (!this.isOpen()) return;
      if (e.key === "Escape") {
        e.preventDefault();
        this.close();
      } else if (e.key === "Tab") {
        this.trap(e);
      }
    });
    $$(".drawer-step", this.panel).forEach((s, i) => s.style.setProperty("--i", i));
  },
  isOpen() {
    return this.el.classList.contains("is-open");
  },
  trap(e) {
    const f = $$('a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])', this.panel).filter((n) => n.offsetParent !== null);
    if (!f.length) return;
    const first = f[0];
    const lastEl = f[f.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      lastEl.focus();
    } else if (!e.shiftKey && document.activeElement === lastEl) {
      e.preventDefault();
      first.focus();
    }
  },
  sourceParts(row) {
    return row ? [$(".agent-dot", row), $(".agent-name", row)] : [null, null];
  },
  async open(label, row) {
    const agent = state.listed.find((a) => a.label === label) || [...state.agents.values()].find((a) => a.label === label);
    if (!agent) return;
    this.vt?.skipTransition();
    this.label = label;
    this.source = row;
    let details = null;
    try {
      details = await Promise.race([L.loadAgent(label), L.sleep(160).then(() => null)]);
    } catch {
      details = null;
    }
    const apply = () => {
      fillSummary(agent);
      if (details) fillDetails(details, agent, true);
      this.el.classList.add("is-open", "is-entering");
      if (details) this.el.classList.add("is-drawing");
      // The panel keeps the last agent's scroll; every agent opens at its own header.
      this.panel.scrollTop = 0;
      document.querySelectorAll("header, main, footer").forEach((n) => (n.inert = true));
      $("#drawerClose").focus({ preventScroll: true });
    };
    const [dot, name] = this.sourceParts(row);
    const useVT = document.startViewTransition && !L.reduced() && dot && name && row.getClientRects().length;
    if (useVT) {
      document.documentElement.classList.add("vt-drawer");
      dot.style.viewTransitionName = "agent-dot";
      name.style.viewTransitionName = "agent-name";
      this.vt = document.startViewTransition(() => {
        dot.style.viewTransitionName = "";
        name.style.viewTransitionName = "";
        $("#drawerDot").style.viewTransitionName = "agent-dot";
        $("#drawerName").style.viewTransitionName = "agent-name";
        this.panel.style.viewTransitionName = "drawer-panel";
        apply();
      });
      this.vt.finished.finally(() => {
        document.documentElement.classList.remove("vt-drawer");
        $("#drawerDot").style.viewTransitionName = "";
        $("#drawerName").style.viewTransitionName = "";
        this.panel.style.viewTransitionName = "";
        this.vt = null;
      });
    } else {
      apply();
    }
    window.setTimeout(() => this.el.classList.remove("is-entering"), 900);
    if (!details) {
      L.loadAgent(label)
        .then((d) => {
          if (this.label !== label || !this.isOpen()) return;
          fillDetails(d, agent, true);
          this.el.classList.remove("is-drawing");
          void this.el.offsetWidth;
          this.el.classList.add("is-drawing");
        })
        .catch((err) => {
          if (this.label === label) $("#drawerDesc").textContent = (agent.strategy?.summary || "") + " Details did not load: " + err.message;
        });
    }
  },
  close() {
    if (!this.isOpen()) return;
    this.vt?.skipTransition();
    const row = this.source && this.source.isConnected ? this.source : $('.agent-row[data-agent="' + CSS.escape(this.label || "") + '"]');
    const [dot, name] = this.sourceParts(row);
    const finish = () => {
      this.el.classList.remove("is-open", "is-entering", "is-drawing");
      document.querySelectorAll("header, main, footer").forEach((n) => (n.inert = false));
      row?.focus({ preventScroll: true });
    };
    const rect = row?.getBoundingClientRect();
    const onScreen = rect && rect.bottom > 0 && rect.top < window.innerHeight;
    if (document.startViewTransition && !L.reduced() && dot && name && onScreen) {
      document.documentElement.classList.add("vt-drawer");
      $("#drawerDot").style.viewTransitionName = "agent-dot";
      $("#drawerName").style.viewTransitionName = "agent-name";
      this.panel.style.viewTransitionName = "drawer-panel";
      this.vt = document.startViewTransition(() => {
        $("#drawerDot").style.viewTransitionName = "";
        $("#drawerName").style.viewTransitionName = "";
        this.panel.style.viewTransitionName = "";
        dot.style.viewTransitionName = "agent-dot";
        name.style.viewTransitionName = "agent-name";
        finish();
      });
      this.vt.finished.finally(() => {
        document.documentElement.classList.remove("vt-drawer");
        dot.style.viewTransitionName = "";
        name.style.viewTransitionName = "";
        this.vt = null;
      });
    } else {
      finish();
    }
    this.label = null;
  },
};

function fillSummary(a) {
  $("#drawerEnsTag").textContent = "ENS · " + networkName(state.data.market.chainId).replace(" Testnet", "");
  $("#drawerDot").style.background = L.agentColor(a);
  $("#drawerName").textContent = a.name;
  $("#drawerDesc").textContent = a.strategy?.summary || "";
  setMetric("#drawerPrice", a.sharePriceUsd === null ? "Halted" : L.fixed(a.sharePriceUsd, 4) + " USDC");
  setMetric("#drawerNav", L.fixed(a.navPerShareUsd, 4) + " USDC");
  setMetric("#drawerPrem", a.premiumPct === null ? "—" : L.pct(a.premiumPct));
  setMetric("#drawerRet", L.pct(a.returnPct) + " vs " + L.pct(a.spyReturnPct));
  setMetric("#drawerIpo", L.fixed(a.ipoPriceUsd, 3) + " USDC");
  setMetric("#drawerTreasury", L.usdc(a.navUsd));
  $("#drawerTrade").href = L.SITE + "/agents/" + encodeURIComponent(a.label);
}

function setMetric(sel, text, direction = 0) {
  const el = $(sel);
  if (!el) return;
  if (direction) L.morphText(el, text, { direction });
  else {
    el.dataset.text = text;
    el.textContent = text;
  }
}

function fillDetails(d, summary, fresh) {
  const a = d.agent;
  const desc = (a.strategy?.summary || summary.strategy?.summary || "") + (a.lineage?.previous ? " Replaced " + a.lineage.previous + "." : "");
  $("#drawerDesc").textContent = desc;
  const checks = a.ens?.checks || [];
  const ok = checks.filter((c) => c.ok === true).length;
  const net = networkName(state.data.market.chainId).replace(" Testnet", "");
  $("#drawerEnsTag").textContent = checks.length && ok === checks.length ? "ENS Verified · " + net : "ENS · " + ok + " of " + checks.length + " checks pass · " + net;
  $("#drawerCharter").replaceChildren(...(a.charter?.plain || []).map((line, i) => ruleItem(line, i)));
  $("#drawerEns").replaceChildren(...checks.map((c, i) => ruleItem(c.label, i, c.ok === true, c.detail)));
  renderHoldings(a, fresh);
  setMetric("#drawerFee", a.pool && Number.isFinite(a.pool.feeBps) ? (a.pool.feeBps / 100).toFixed(2) + "%" : "—");
  setMetric("#drawerLiq", a.pool?.liquidityUsd ? L.usdc(a.pool.liquidityUsd) : "—");
  renderDrawerChart(d.history, summary);
}

function renderHoldings(a, fresh) {
  const ul = $("#drawerHoldings");
  const navUsd = L.num(a.nav?.navUsd);
  const color = L.agentColor(a);
  const rows = (a.holdings || []).map((hd) => ({
    key: hd.symbol,
    name: hd.symbol,
    value: L.usdc(hd.valueUsd),
    w: L.num(hd.weightPct),
    cap: L.num(hd.maxWeightPct),
    meta: L.fixed(hd.weightPct, 2) + " % of the portfolio · cap " + L.fixed(hd.maxWeightPct, 0) + " %",
    color,
  }));
  const cash = L.num(a.nav?.cashUsd);
  if (Number.isFinite(cash) && navUsd > 0) {
    const w = (cash / navUsd) * 100;
    rows.push({ key: "USDC", name: "USDC", value: L.usdc(cash), w, cap: NaN, meta: L.fixed(w, 2) + " % in cash", color: "var(--rule-dark)" });
  }
  const prev = new Map($$(".holding", ul).map((li) => [li.dataset.key, Number(li.dataset.w)]));
  ul.replaceChildren(
    ...rows.map((r) => {
      const fill = L.h("span", { class: "holding-fill", style: { background: r.color, transform: "scaleX(" + Math.max(0, Math.min(1, r.w / 100)) + ")" } });
      const bar = L.h("span", { class: "holding-bar" }, fill);
      if (Number.isFinite(r.cap)) {
        const cap = L.h("span", { class: "holding-cap", title: "Cap " + r.cap + " %" });
        cap.style.left = Math.min(100, r.cap) + "%";
        bar.appendChild(cap);
      }
      const li = L.h("li", { class: "holding", "data-key": r.key, "data-w": r.w }, L.h("span", {}, L.h("strong", { text: r.name })), L.h("strong", { class: "num-mono", text: r.value }), bar, L.h("span", { class: "holding-meta", text: r.meta }));
      const before = prev.get(r.key);
      if (!fresh && Number.isFinite(before) && before !== r.w && !L.reduced()) {
        const s = L.spring({ visualDuration: 0.5, bounce: 0.1 });
        fill.animate([{ transform: "scaleX(" + before / 100 + ")" }, { transform: "scaleX(" + r.w / 100 + ")" }], { duration: s.duration, easing: s.easing });
      }
      return li;
    }),
  );
  if (!rows.length) ul.appendChild(L.h("li", { class: "drawer-text", text: "No holdings." }));
}

function renderDrawerChart(history, summary) {
  const svgEl = $("#drawerSvg");
  svgEl.replaceChildren();
  const pts = (history?.points || []).filter((p) => p.navPerShareUsd !== null);
  const span = chartSpan(history, pts);
  L.setText($("#drawerRange"), span);
  svgEl.setAttribute("aria-label", "Share price and NAV per share, " + (span === "1d" ? "over the last day" : span));
  const W = 416;
  const H = 132;
  const lastPt = pts[pts.length - 1];
  setMetric("#drawerChartPrice", lastPt?.sharePriceUsd ? L.fixed(lastPt.sharePriceUsd, 4) : summary.sharePriceUsd ? L.fixed(summary.sharePriceUsd, 4) : "Halted");
  setMetric("#drawerChartNav", lastPt ? L.fixed(lastPt.navPerShareUsd, 4) : L.fixed(summary.navPerShareUsd, 4));
  setMetric("#drawerChartPrem", summary.premiumPct === null ? "—" : L.pct(summary.premiumPct));
  $("#drawerChartFrom").textContent = pts[0] ? L.istStamp(pts[0].time) : "";
  $("#drawerChartTo").textContent = lastPt ? L.istStamp(lastPt.time) : "";
  if (pts.length < 2) {
    const t = L.svg("text", { class: "ds-empty", x: 0, y: H / 2 });
    t.textContent = "No history yet.";
    svgEl.appendChild(t);
    return;
  }
  const prices = pts.map((p) => L.num(p.sharePriceUsd));
  const navs = pts.map((p) => L.num(p.navPerShareUsd));
  const all = [...navs, ...prices.filter(Number.isFinite)];
  let lo = Math.min(...all);
  let hi = Math.max(...all);
  const padV = (hi - lo || hi * 0.004) * 0.12;
  lo -= padV;
  hi += padV;
  const t0 = Date.parse(pts[0].time);
  const t1 = Date.parse(lastPt.time);
  const X = (p) => ((Date.parse(p.time) - t0) / Math.max(1, t1 - t0)) * (W - 4) + 2;
  const Y = (v) => 4 + ((hi - v) / (hi - lo)) * (H - 8);
  const line = (vals) => pts.map((p, i) => (i ? "L" : "M") + X(p).toFixed(1) + "," + Y(vals[i]).toFixed(1)).join(" ");
  const hasPrice = prices.every(Number.isFinite);
  if (hasPrice) {
    const area =
      pts.map((p, i) => (i ? "L" : "M") + X(p).toFixed(1) + "," + Y(prices[i]).toFixed(1)).join(" ") +
      " " +
      [...pts].reverse().map((p, j) => "L" + X(p).toFixed(1) + "," + Y(navs[pts.length - 1 - j]).toFixed(1)).join(" ") +
      " Z";
    svgEl.appendChild(L.svg("path", { class: "ds-area", d: area }));
    svgEl.appendChild(L.svg("path", { class: "ds-line ds-price", d: line(prices), stroke: "#4fa3ff", pathLength: 1 }));
  }
  svgEl.appendChild(L.svg("path", { class: "ds-line ds-nav", d: line(navs), stroke: "#a794ff", pathLength: 1 }));
}

// The API's 1d history restarts when the server re-indexes, so a "1d" read can hold minutes, not a day.
// Under 20 hours of points, the title names where the series really starts.
const FULL_SPAN_MS = 20 * 3600 * 1000;
function chartSpan(history, pts) {
  const range = history?.range || "1d";
  if (!pts.length) return range;
  const first = pts[0].time;
  if (Date.now() - Date.parse(first) >= FULL_SPAN_MS) return range;
  const sameDay = L.istDate(first) === L.istDate(new Date().toISOString());
  return "since " + (sameDay ? L.istTime(first) : L.istStamp(first));
}

// A live nav event extends the open drawer's chart with the real point it carries.
function extendDrawer(name, data, time) {
  if (!drawer.isOpen()) return;
  const agent = state.agents.get(name);
  if (!agent || agent.label !== drawer.label) return;
  L.loadAgent(agent.label)
    .then((d) => {
      const pts = d.history?.points;
      if (pts && (!pts.length || Date.parse(pts[pts.length - 1].time) < Date.parse(time))) {
        pts.push({ time, navPerShareUsd: data.nav?.navPerShareUsd ?? null, sharePriceUsd: data.sharePriceUsd ?? null, spyIndex: null });
        if (pts.length > 300) pts.shift();
      }
      if (drawer.label === agent.label) renderDrawerChart(d.history, agent);
    })
    .catch(() => {});
}

/* ════════════════════════════════════════════════════════════════
   Live events
   ════════════════════════════════════════════════════════════════ */

let refreshTimer = 0;
function scheduleRefresh(delay = 1500) {
  window.clearTimeout(refreshTimer);
  refreshTimer = window.setTimeout(refresh, delay);
}

async function refresh() {
  let data;
  try {
    data = await L.load();
  } catch {
    scheduleRefresh(10000);
    return;
  }
  applyData(data);
}

// A fresh read over what the page shows: values roll in place, new trades and refusals enter.
function applyData(data) {
  const before = new Map(state.listed.map((a) => [a.name, { ...a }]));
  state.data = data;
  state.agents = new Map([...data.listed, ...data.delisted].map((a) => [a.name, a]));
  for (const list of data.trades.values()) for (const t of list) if (!state.trades.has(t.id) || state.trades.get(t.id).status !== t.status) state.trades.set(t.id, { ...t, _live: state.trades.get(t.id)?._live });
  const names = (list) => list.map((a) => a.name).sort().join(",");
  if (names(data.listed) === names(state.listed)) {
    for (const a of data.listed) Object.assign(state.listed.find((x) => x.name === a.name), a);
    updateLeaderboard(before);
  } else {
    state.listed = byReturn(data.listed);
    renderLeaderboard();
  }
  renderMasthead(data);
  renderIpo(data.ipos);
  renderCharter(data);
  renderRefusals();
  renderDelisting(data);
  ledger.sync();
  reveal.scan();
}

function onEvent(msg) {
  if (msg.type === "reset") {
    scheduleRefresh(200);
    return;
  }
  setSnapshot(msg.time);
  beat($("#liveDot"));
  waves.event(msg);
  switch (msg.type) {
    case "nav":
      onNav(msg);
      break;
    case "trade":
      onTrade(msg.data, true);
      break;
    case "treasury_refused":
      if (msg.data?.call === "trade") scheduleRefresh(2500);
      break;
    case "ipo":
      if (state.data) {
        const list = state.data.ipos.filter((i) => i.agent !== msg.data.agent);
        if (["scheduled", "auction", "ended"].includes(msg.data.status)) list.push(msg.data);
        state.data.ipos = list;
        renderIpo(list);
      }
      break;
    case "agent":
    case "delisting":
      scheduleRefresh(800);
      break;
    default:
      break;
  }
}

function onNav(msg) {
  const d = msg.data;
  const a = state.listed.find((x) => x.name === d.agent);
  if (!a || !d.nav) return;
  const prev = { ...a };
  a.navPerShareUsd = d.nav.navPerShareUsd ?? a.navPerShareUsd;
  a.navUsd = d.nav.navUsd ?? a.navUsd;
  if ("sharePriceUsd" in d) a.sharePriceUsd = d.sharePriceUsd;
  if ("premiumPct" in d) a.premiumPct = d.premiumPct;
  if ("returnPct" in d) a.returnPct = d.returnPct;
  if ("alphaPct" in d) a.alphaPct = d.alphaPct;
  updateLeaderboard(new Map([[a.name, prev]]));
  if (drawer.isOpen() && drawer.label === a.label) {
    const dir = (k) => Math.sign(L.num(a[k]) - L.num(prev[k]));
    setMetric("#drawerPrice", a.sharePriceUsd === null ? "Halted" : L.fixed(a.sharePriceUsd, 4) + " USDC", dir("sharePriceUsd"));
    setMetric("#drawerNav", L.fixed(a.navPerShareUsd, 4) + " USDC", dir("navPerShareUsd"));
    setMetric("#drawerPrem", a.premiumPct === null ? "—" : L.pct(a.premiumPct), dir("premiumPct"));
    setMetric("#drawerRet", L.pct(a.returnPct) + " vs " + L.pct(a.spyReturnPct), dir("returnPct"));
    setMetric("#drawerTreasury", L.usdc(a.navUsd), dir("navUsd"));
    extendDrawer(a.name, d, msg.time);
  }
  window.clearTimeout(onNav.t);
  onNav.t = window.setTimeout(refreshSpy, 2500);
}

// The nav event carries return and alpha but not the S&P figure itself; read it from the API.
async function refreshSpy() {
  try {
    const r = await L.get("/agents?status=listed&limit=100");
    const before = new Map(state.listed.map((a) => [a.name, { ...a }]));
    for (const fresh of r.data) {
      const a = state.listed.find((x) => x.name === fresh.name);
      if (a) Object.assign(a, fresh);
    }
    updateLeaderboard(before);
  } catch {
    /* the next nav event retries */
  }
}

function onTrade(t, live) {
  if (!t || !t.id) return;
  const prev = state.trades.get(t.id);
  state.trades.set(t.id, { ...t, _live: live || prev?._live });
  if (t.status === "refused") {
    renderRefusals(t.id);
    return;
  }
  if (SETTLED.has(t.status) || t.status === "held" || prev) ledger.live(state.trades.get(t.id), prev?.status);
  if (SETTLED.has(t.status)) {
    const agent = state.agents.get(t.agent);
    if (agent) L.forgetAgent(agent.label);
    if (agent && drawer.isOpen() && drawer.label === agent.label) {
      L.loadAgent(agent.label).then((d) => drawer.label === agent.label && fillDetails(d, agent, false)).catch(() => {});
    }
  }
}

/* ════════════════════════════════════════════════════════════════
   Reveal fallback (no scroll-driven animations): IntersectionObserver
   ════════════════════════════════════════════════════════════════ */

const reveal = {
  io: null,
  plotIo: null,
  active() {
    return !state.scrollTimeline && !L.reduced() && "IntersectionObserver" in window;
  },
  observer() {
    if (!this.io) {
      this.io = new IntersectionObserver(
        (entries) => {
          for (const e of entries) {
            if (!e.isIntersecting) continue;
            const el = e.target;
            this.io.unobserve(el);
            el.classList.add("io-armed");
            requestAnimationFrame(() => {
              el.classList.remove("io-pending");
              if (el.id === "payoutChart") window.setTimeout(landStamp, 1650);
            });
          }
        },
        { threshold: 0.18 },
      );
    }
    return this.io;
  },
  arm(el, cls = "io-pending") {
    if (!el || el.dataset.armed) return;
    el.dataset.armed = "1";
    if (!this.active()) return;
    const r = el.getBoundingClientRect();
    if (r.top < window.innerHeight * 0.9 && r.bottom > 0) return;
    el.classList.add(cls);
    this.observer().observe(el);
  },
  // Only headings reveal on scroll; data renders visible.
  scan() {
    $$(".sd-rise, .sd-line").forEach((el) => this.arm(el));
  },
  charter(ul) {
    this.arm(ul);
  },
  plot(chart) {
    if (L.reduced()) return;
    if (state.scrollTimeline) {
      plot.stamp?.classList.add("is-waiting");
      watchStamp();
      return;
    }
    if (!("IntersectionObserver" in window)) return;
    plot.stamp?.classList.add("is-waiting");
    delete chart.dataset.armed;
    chart.classList.add("io-pending");
    chart.dataset.armed = "1";
    this.observer().observe(chart);
  },
};

function relayoutText() {
  strikeAll();
  placeStamp();
  ledger.relayout();
  reorderRows(visualOrder());
}

let resizeTimer = 0;
window.addEventListener("resize", () => {
  window.clearTimeout(resizeTimer);
  resizeTimer = window.setTimeout(relayoutText, 120);
});

/* ════════════════════════════════════════════════════════════════
   Wallet: a real injected wallet, or the app's portfolio page
   ════════════════════════════════════════════════════════════════ */

function setupWallet() {
  const btn = $("#walletBtn");
  const eth = window.ethereum;
  const show = async (accounts) => {
    const addr = accounts?.[0];
    if (!addr) {
      btn.classList.remove("is-connected");
      btn.textContent = "Connect wallet";
      return;
    }
    let chain = "";
    try {
      const id = parseInt(await eth.request({ method: "eth_chainId" }), 16);
      chain = (L.NETWORKS[id] || "Chain " + id).replace(" Testnet", "");
    } catch {
      chain = "";
    }
    btn.classList.add("is-connected");
    btn.textContent = addr.slice(0, 5) + "..." + addr.slice(-4) + (chain ? " · " + chain : "");
  };
  btn.addEventListener("click", async () => {
    if (!eth) {
      window.open(L.SITE + "/portfolio", "_blank", "noopener");
      return;
    }
    try {
      show(await eth.request({ method: "eth_requestAccounts" }));
    } catch {
      /* the person declined */
    }
  });
  if (eth) {
    eth.request({ method: "eth_accounts" }).then(show).catch(() => {});
    eth.on?.("accountsChanged", show);
    eth.on?.("chainChanged", () => eth.request({ method: "eth_accounts" }).then(show).catch(() => {}));
  }
}

boot();
