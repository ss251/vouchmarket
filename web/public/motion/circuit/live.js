// VouchMarket circuit: live data and motion helpers. A plain ES module with no build step.
// Everything the page shows comes from the public VouchMarket API; nothing here invents a value.

const apiMeta = document.querySelector('meta[name="vouch-api"]');
export const API = (apiMeta && apiMeta.content) || "https://vouch-api-production-3bd738b5.up.railway.app/v1";
export const SITE = "https://vouchmarket.vercel.app";

const reducedQuery = matchMedia("(prefers-reduced-motion: reduce)");
export const motionPref = { reduced: reducedQuery.matches };
reducedQuery.addEventListener("change", (e) => { motionPref.reduced = e.matches; });

export const EASE_OUT = "cubic-bezier(0.23, 1, 0.32, 1)";
export const EASE_IN_OUT = "cubic-bezier(0.65, 0, 0.35, 1)";
export const EASE_IN = "cubic-bezier(0.55, 0, 1, 0.45)";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// GET a route of the public API (JSON envelope { data, asOf }). Retries rate limits and server errors.
export async function get(path, { tries = 3 } = {}) {
  let lastError;
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(API + path, { headers: { accept: "application/json" } });
      if (res.ok) return await res.json();
      lastError = new Error(res.status + " on " + path);
      if (res.status !== 429 && res.status < 500) break;
      const retry = Number(res.headers.get("retry-after"));
      await sleep(Number.isFinite(retry) && retry > 0 ? retry * 1000 : 600 * (i + 1));
    } catch (err) {
      lastError = err;
      await sleep(600 * (i + 1));
    }
  }
  throw lastError;
}

// Live updates: the server-sent event stream, resuming by itself, with polling of /events as the
// fallback while the stream is down. Events are delivered once each, in sequence order.
export function connectStream({ types, after, onEvent, onStatus }) {
  const query = types.join(",");
  let last = Number(after) || 0;
  let source = null;
  let poll = 0;
  let reopen = 0;
  let stopped = false;

  const deliver = (ev) => {
    if (!ev || typeof ev.seq !== "number") return;
    if (ev.type === "reset") {
      last = ev.seq;
      onEvent(ev);
      return;
    }
    if (ev.seq <= last) return;
    last = ev.seq;
    onEvent(ev);
  };

  async function catchUp() {
    if (!last) return;
    for (let page = 0; page < 5; page++) {
      const res = await get("/events?after=" + last + "&types=" + query + "&limit=200", { tries: 1 });
      const data = res.data || {};
      if (typeof data.last === "number" && data.last < last) {
        deliver({ seq: data.last, type: "reset", time: res.asOf && res.asOf.time, agent: null, data: {} });
        return;
      }
      const events = data.events || [];
      events.forEach(deliver);
      if (events.length < 200) return;
    }
  }

  const startPolling = () => {
    if (poll || stopped) return;
    poll = setInterval(() => { catchUp().catch(() => {}); }, 5000);
  };
  const stopPolling = () => {
    clearInterval(poll);
    poll = 0;
  };

  function open() {
    if (stopped) return;
    if (typeof EventSource === "undefined") {
      startPolling();
      return;
    }
    source = new EventSource(API + "/stream?types=" + query);
    source.onopen = () => {
      stopPolling();
      if (onStatus) onStatus("stream");
      catchUp().catch(() => {});
    };
    const onMessage = (m) => {
      try { deliver(JSON.parse(m.data)); } catch { /* a malformed frame is skipped */ }
    };
    [...types, "reset"].forEach((t) => source.addEventListener(t, onMessage));
    source.onerror = () => {
      if (onStatus) onStatus("polling");
      startPolling();
      if (source && source.readyState === EventSource.CLOSED) {
        source.close();
        source = null;
        clearTimeout(reopen);
        reopen = setTimeout(open, 30000);
      }
    };
  }

  open();
  return {
    close() {
      stopped = true;
      if (source) source.close();
      stopPolling();
      clearTimeout(reopen);
    },
    get last() { return last; },
  };
}

// Digit roll between two real values. Changed characters slide in the direction the value moved
// (up for a rise, down for a fall); unchanged ones stay put. Reduced motion crossfades instead.
export function numberMorph(el, next, { dir = 0, tint = true } = {}) {
  const prev = el.dataset.value !== undefined ? el.dataset.value : el.textContent;
  el.dataset.value = next;
  if (prev === next) {
    if (el.textContent !== next && !el._morph) el.textContent = next;
    return;
  }
  const reduced = motionPref.reduced;
  const offset = next.length - prev.length;
  const frag = document.createDocumentFragment();
  const changed = [];
  // Each word stays one unbreakable unit while its digits roll, so the text wraps where it did before.
  let word = null;
  let run = "";
  const flush = () => {
    if (run) word.append(run);
    run = "";
  };
  for (let i = 0; i < next.length; i++) {
    const c = next[i];
    const o = prev[i - offset];
    if (c === " ") {
      if (word) flush();
      word = null;
      frag.append(" ");
      continue;
    }
    if (!word) {
      word = document.createElement("span");
      word.className = "dg-word";
      frag.append(word);
    }
    if (c === o) {
      run += c;
      continue;
    }
    flush();
    const box = document.createElement("span");
    box.className = "dg";
    const fresh = document.createElement("span");
    fresh.className = "dg-new";
    fresh.textContent = c;
    box.append(fresh);
    if (o !== undefined) {
      const old = document.createElement("span");
      old.className = "dg-old";
      old.setAttribute("aria-hidden", "true");
      old.textContent = o;
      box.append(old);
    }
    word.append(box);
    changed.push(box);
  }
  if (word) flush();
  el.replaceChildren(frag);

  const restColor = getComputedStyle(el).color;
  const tintColor = tint ? (dir > 0 ? "#b7ff50" : dir < 0 ? "#d77b7c" : null) : null;
  const up = dir >= 0;
  const anims = [];
  changed.forEach((box, k) => {
    const fresh = box.firstChild;
    const old = box.children[1];
    const delay = reduced ? 0 : (changed.length - 1 - k) * 18;
    if (reduced) {
      anims.push(fresh.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 150, easing: "ease-out" }));
      if (old) anims.push(old.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 150, easing: "ease-out", fill: "forwards" }));
    } else {
      anims.push(fresh.animate(
        [{ transform: "translateY(" + (up ? 100 : -100) + "%)", opacity: 0.25 }, { transform: "translateY(0)", opacity: 1 }],
        { duration: 300, easing: EASE_OUT, delay, fill: "backwards" },
      ));
      if (old) anims.push(old.animate(
        [{ transform: "translateY(0)", opacity: 1 }, { transform: "translateY(" + (up ? -100 : 100) + "%)", opacity: 0 }],
        { duration: 220, easing: EASE_OUT, delay, fill: "forwards" },
      ));
    }
    if (tintColor) {
      anims.push(fresh.animate(
        reduced
          ? [{ color: tintColor }, { color: restColor }]
          : [{ color: tintColor }, { color: tintColor, offset: 0.35 }, { color: restColor }],
        { duration: reduced ? 200 : 900, easing: "ease-out", delay },
      ));
    }
  });
  const token = {};
  el._morph = token;
  Promise.all(anims.map((a) => a.finished)).then(
    () => {
      if (el._morph !== token) return;
      el._morph = null;
      el.textContent = el.dataset.value;
    },
    () => {},
  );
}

// Crossfade a short piece of text (no movement), for words such as REPLAY and LIVE.
export function swapText(el, next, { duration = 180 } = {}) {
  if (el.textContent === next) return;
  el.textContent = next;
  el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: Math.min(duration, 200), easing: "ease-out" });
}

// Spring maths as in motion.dev (visualDuration and bounce), solved in closed form so an
// interrupted spring keeps its velocity. Played through WAAPI keyframes on transform.
export function springSolver(from, to, v0, { visualDuration = 0.5, bounce = 0 } = {}) {
  const root = (2 * Math.PI) / (visualDuration * 1.2);
  const stiffness = root * root;
  const zeta = Math.min(1, Math.max(0.05, 1 - bounce));
  const w0 = Math.sqrt(stiffness);
  const a = from - to;
  let pos;
  if (zeta < 1) {
    const wd = w0 * Math.sqrt(1 - zeta * zeta);
    const b = (v0 + zeta * w0 * a) / wd;
    pos = (t) => to + Math.exp(-zeta * w0 * t) * (a * Math.cos(wd * t) + b * Math.sin(wd * t));
  } else {
    const b = v0 + w0 * a;
    pos = (t) => to + (a + b * t) * Math.exp(-w0 * t);
  }
  const vel = (t) => (pos(t + 0.0005) - pos(Math.max(0, t - 0.0005))) / (t >= 0.0005 ? 0.001 : 0.0005 + t);
  const span = Math.max(Math.abs(a), 1e-6);
  let duration = 0;
  while (duration < 3) {
    duration += 1 / 60;
    if (Math.abs(pos(duration) - to) < span * 0.002 + 1e-5 && Math.abs(vel(duration)) < span * 0.02 + 1e-4) break;
  }
  return { pos, vel, duration };
}

const readScaleX = (el) => {
  const m = getComputedStyle(el).transform;
  if (!m || m === "none") return 1;
  const v = /matrix\(([^,]+)/.exec(m);
  return v ? parseFloat(v[1]) : 1;
};

export function springScaleX(el, target, opts = {}) {
  const now = performance.now();
  let from;
  let v0 = 0;
  const st = el._spring;
  if (st) {
    const t = Math.min((now - st.t0) / 1000, st.solver.duration);
    from = st.solver.pos(t);
    v0 = t < st.solver.duration ? st.solver.vel(t) : 0;
    st.anim.cancel();
    el._spring = null;
  } else {
    from = opts.from !== undefined ? opts.from : readScaleX(el);
  }
  el.style.transform = "scaleX(" + target + ")";
  if (motionPref.reduced || Math.abs(from - target) < 1e-4) return;
  const solver = springSolver(from, target, v0, opts);
  const n = Math.max(2, Math.round(solver.duration * 60));
  const frames = [];
  for (let i = 0; i <= n; i++) frames.push({ transform: "scaleX(" + solver.pos((i / n) * solver.duration).toFixed(5) + ")" });
  frames[n] = { transform: "scaleX(" + target + ")" };
  const anim = el.animate(frames, { duration: solver.duration * 1000, easing: "linear", delay: opts.delay || 0, fill: opts.delay ? "backwards" : "none" });
  el._spring = { t0: now + (opts.delay || 0), solver, anim };
  anim.finished.then(() => { if (el._spring && el._spring.anim === anim) el._spring = null; }, () => {});
}

// FLIP: measure, change the DOM, then play each moved element from where it was.
export function flip(getElements, mutate, { duration = 320, easing = EASE_IN_OUT } = {}) {
  const first = new Map(getElements().map((el) => [el, el.getBoundingClientRect()]));
  mutate();
  if (motionPref.reduced) return;
  for (const el of getElements()) {
    const a = first.get(el);
    if (!a) continue;
    const b = el.getBoundingClientRect();
    const dx = a.left - b.left;
    const dy = a.top - b.top;
    if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) continue;
    el.animate([{ transform: "translate(" + dx + "px, " + dy + "px)" }, { transform: "none" }], { duration, easing });
  }
}

// A timeout that can be paused and resumed from what was left (hover, keyboard focus, hidden tab).
export class PausableTimer {
  constructor() {
    this.id = 0;
    this.fn = null;
    this.remaining = 0;
    this.started = 0;
    this.paused = false;
  }
  start(ms, fn) {
    this.clear();
    this.fn = fn;
    this.remaining = ms;
    if (!this.paused) this.arm();
  }
  arm() {
    this.started = performance.now();
    this.id = setTimeout(() => {
      this.id = 0;
      const fn = this.fn;
      this.fn = null;
      if (fn) fn();
    }, Math.max(0, this.remaining));
  }
  pause() {
    if (this.paused) return;
    this.paused = true;
    if (this.id) {
      clearTimeout(this.id);
      this.id = 0;
      this.remaining -= performance.now() - this.started;
    }
  }
  resume() {
    if (!this.paused) return;
    this.paused = false;
    if (this.fn) this.arm();
  }
  clear() {
    clearTimeout(this.id);
    this.id = 0;
    this.fn = null;
  }
}
