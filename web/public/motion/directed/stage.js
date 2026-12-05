// The Directed stage: Juice's 2D field (glowing spheres, charter shells, the S&P 500 horizon grid, holder
// nodes) under a directed camera. Each real event plays as a shot: the camera springs to the acting agent, a
// trade packet travels into its charter shell, and the shell either lets it through or refuses it.
// Rendering stops when the stage is offscreen or the tab is hidden.

const TAU = Math.PI * 2;
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const lerp = (a, b, k) => a + (b - a) * k;
const easeOut = (x) => 1 - Math.pow(1 - clamp(x, 0, 1), 3);
const easeIn = (x) => Math.pow(clamp(x, 0, 1), 2);
const easeInOut = (x) => { x = clamp(x, 0, 1); return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2; };
const seg = (t, a, b) => clamp((t - a) / (b - a), 0, 1);

// motion.dev's spring, parameterised by visualDuration and bounce.
export class Spring {
  constructor(x, visualDuration = 0.6, bounce = 0.1) { this.x = x; this.v = 0; this.target = x; this.config(visualDuration, bounce); }
  config(visualDuration, bounce = 0) {
    const w = TAU / (visualDuration * 1.2);
    this.k = w * w;
    this.c = 2 * clamp(1 - bounce, 0.05, 1) * w;
    return this;
  }
  to(x) { this.target = x; return this; }
  snap(x = this.target) { this.x = this.target = x; this.v = 0; return this; }
  step(dt) {
    if (this.v === 0 && this.x === this.target) return false;
    const n = Math.max(1, Math.ceil(dt * 240)), h = dt / n;
    for (let i = 0; i < n; i++) { const a = -this.k * (this.x - this.target) - this.c * this.v; this.v += a * h; this.x += this.v * h; }
    if (Math.abs(this.v) < 1e-4 && Math.abs(this.x - this.target) < 1e-4) this.snap();
    return true;
  }
}

// Juice's field: where each strategy's body sits (world units; y < 0 is above the S&P 500 horizon).
const SLOTS = {
  "ai-bull": { x: -165, z: 35, color: "#b7ff50", side: -1 },
  momentum: { x: 15, z: -55, color: "#ff8038", side: 1 },
  fedwatch: { x: 190, z: 45, color: "#4b9eef", side: 1 },
};
const SPARE = [{ x: -40, z: 150 }, { x: 120, z: -170 }, { x: -230, z: -150 }, { x: 260, z: -60 }];
const HUSKS = [{ x: -55, y: 105, z: -110 }, { x: 140, y: 110, z: -190 }];
const HOLDER_AT = [{ dx: -115, dy: 42, dz: 55 }, { dx: 110, dy: 52, dz: 35 }, { dx: 10, dy: 82, dz: -95 }];
const RED = "#ff5c6c";
const LIME = "#b7ff50";

// Encodings (Juice's legend): size = treasury, glow = premium, height = return against the S&P 500.
export const radiusFor = (navUsd) => clamp(68 * Math.sqrt(Math.max(0, Number(navUsd) || 0) / 9000), 0, 96);
export const glowFor = (premiumPct) => (premiumPct == null ? 0.1 : clamp(0.1 + Number(premiumPct) / 16, 0.1, 1));
export const heightFor = (alphaPct) => (alphaPct == null ? 0 : clamp(-Number(alphaPct) * 34, -150, 120));
const HUSK_R = 44;

const hexRgb = (hex) => { const n = parseInt(hex.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; };
const rgba = (c, a) => "rgba(" + c[0] + "," + c[1] + "," + c[2] + "," + a.toFixed(3) + ")";
const mix = (a, b, k) => [Math.round(lerp(a[0], b[0], k)), Math.round(lerp(a[1], b[1], k)), Math.round(lerp(a[2], b[2], k))];

// Shot lengths in ms. The camera springs in, the event plays, the camera eases back to the overview.
export const SHOT = { settled: 2900, refusal: 4500, beat: 2400, payout: 4800, gap: 450 };

export function createStage({ wrap, canvas, labelLayer, flash, bottom, top, hud, onPick }) {
  const ctx = canvas.getContext("2d", { alpha: true });
  const mq = matchMedia("(prefers-reduced-motion: reduce)");
  let reduced = mq.matches;
  mq.addEventListener?.("change", () => { reduced = mq.matches; settleCamera(); wake(); });

  let W = 1, H = 1, dpr = 1, narrow = false;
  let visible = true, hidden = document.hidden, raf = 0, last = 0;
  let clock = 0, paused = false;
  const bodies = new Map();
  let shot = null; // { def, start, fired:Set, hooks, cam }
  let user = null; // a drag owns the camera until Reset view

  const cam = { yaw: new Spring(0), pitch: new Spring(0.26), fx: new Spring(0), fy: new Spring(0), fz: new Spring(0), zoom: new Spring(1), ox: new Spring(0) };
  const camSprings = Object.values(cam);
  const springConfig = (vd, b) => camSprings.forEach((s) => s.config(vd, b));

  // Juice's camera looks at a focus point scaled by (0.45, 0.35, 0.45); the overview sits between its shots.
  const juiceCam = (yaw, pitch, x, y, z, zoom, ox = 0) => ({ yaw, pitch, fx: x * 0.45, fy: y * 0.35, fz: z * 0.45, zoom, ox });
  const overview = () => (narrow ? juiceCam(-0.1, 0.24, -40, 20, -10, 1.16) : juiceCam(0.04, 0.27, -20, 60, -40, 1.0));

  function setCam(c, { snap = false } = {}) {
    for (const k of Object.keys(cam)) { cam[k].to(c[k]); if (snap) cam[k].snap(); }
  }
  function settleCamera() { if (!user) setCam(shot && !reduced ? shot.cam : overview(), { snap: reduced }); }

  /* ───── Projection (Juice's camera, with focus, dolly and a screen offset) ───── */
  let cy = 1, sy = 0, cp = 1, sp = 0, fov = 1, Z = 1;
  function frameCam() {
    cy = Math.cos(cam.yaw.x); sy = Math.sin(cam.yaw.x); cp = Math.cos(cam.pitch.x); sp = Math.sin(cam.pitch.x);
    fov = Math.min(W, H) * 0.92; Z = cam.zoom.x;
  }
  const P = { sx: 0, sy: 0, scale: 1, z: 0 };
  function project(wx, wy, wz, out = P) {
    const x = wx - cam.fx.x, y = wy - cam.fy.x, z = wz - cam.fz.x;
    const x1 = x * cy - z * sy, z1 = z * cy + x * sy;
    const y2 = y * cp - z1 * sp, z2 = z1 * cp + y * sp;
    const s = (Z * fov) / (fov + z2 + 340);
    out.sx = W * (0.5 + cam.ox.x) + x1 * s; out.sy = H * 0.47 + y2 * s; out.scale = s; out.z = z2;
    return out;
  }

  /* ───── Bodies ───── */
  function body(key) { return bodies.get(key); }
  function ensure(key, opts) {
    let b = bodies.get(key);
    if (!b) {
      b = {
        key, label: opts.label, delisted: opts.delisted, x: opts.x, z: opts.z,
        y: new Spring(opts.y ?? 0, 0.9, 0.08), r: new Spring(opts.r ?? 0, 0.9, 0.08), glow: new Spring(opts.glow ?? 0.1, 0.9, 0),
        vis: new Spring(0, 0.5, 0), focus: new Spring(1, 0.5, 0), side: new Spring(opts.side ?? 1, 0.6, 0),
        color: opts.color, rgb: hexRgb(opts.color), halt: new Spring(opts.delisted ? 1 : 0, 0.5, 0),
        holders: [], callout: null, p: { sx: 0, sy: 0, scale: 1, z: 0 }, g: { sx: 0, sy: 0, scale: 1, z: 0 },
      };
      bodies.set(key, b);
      b.vis.to(1);
      if (reduced) b.vis.snap();
    }
    return b;
  }

  // listed: AgentSummary[]; husks: [{ name, label, holders, navUsd }]
  function setAgents(listed, husks) {
    const keep = new Set();
    let spare = 0;
    for (const a of listed) {
      const slot = SLOTS[a.strategy?.id] && ![...bodies.values()].some((b) => b.key !== a.name && b.slotId === a.strategy?.id && !b.delisted)
        ? SLOTS[a.strategy.id] : { ...SPARE[spare++ % SPARE.length], color: "#928691", side: 1 };
      const b = ensure(a.name, { label: a.label, delisted: false, x: slot.x, z: slot.z, color: slot.color, side: slot.side, y: heightFor(a.alphaPct), r: radiusFor(a.navUsd), glow: glowFor(a.premiumPct) });
      b.slotId = a.strategy?.id;
      b.baseSide = slot.side;
      setNumbers(a.name, a);
      keep.add(a.name);
    }
    husks.forEach((h, i) => {
      const at = HUSKS[i % HUSKS.length];
      const b = ensure(h.name, { label: h.label, delisted: true, x: at.x, z: at.z, y: at.y, r: HUSK_R, glow: 0, color: RED, side: 1 });
      b.baseSide = 1;
      b.y.to(at.y);
      b.husk = h;
      while (b.holders.length < Math.min(8, h.holders)) {
        const k = b.holders.length;
        const o = HOLDER_AT[k] ?? { dx: Math.cos(k * 2.4) * 120, dy: 60 + (k % 3) * 18, dz: Math.sin(k * 2.4) * 90 };
        b.holders.push({ ...o, lit: new Spring(1, 0.4, 0), pop: -1, p: { sx: 0, sy: 0, scale: 1, z: 0 } });
      }
      keep.add(h.name);
    });
    for (const [k, b] of bodies) if (!keep.has(k)) { b.vis.to(0); b.gone = true; } else b.gone = false;
    wake();
  }

  // A NAV event (or the first read) moves a body to its real size, glow and height.
  function setNumbers(key, a) {
    const b = bodies.get(key);
    if (!b || b.delisted) return;
    if (a.navUsd != null) b.r.to(radiusFor(a.navUsd));
    if (a.premiumPct != null) b.glow.to(glowFor(a.premiumPct));
    if (a.alphaPct != null) b.y.to(heightFor(a.alphaPct));
    if (reduced) { b.r.snap(); b.glow.snap(); b.y.snap(); }
    wake();
  }
  // The husk's mass during a delisting replay: the treasury left after each payout (size = treasury).
  function setHuskMass(key, navUsd) {
    const b = bodies.get(key);
    if (!b) return;
    b.r.to(navUsd == null ? HUSK_R : Math.max(HUSK_R, radiusFor(navUsd)));
    if (reduced) b.r.snap();
    wake();
  }

  /* ───── Callouts (Juice's HTML cards, placed on transforms only) ───── */
  const ro = new ResizeObserver((entries) => {
    for (const e of entries) { const c = e.target.__c; if (!c) continue; const box = e.borderBoxSize?.[0]; c.w = box ? box.inlineSize : e.target.offsetWidth; c.h = box ? box.blockSize : e.target.offsetHeight; }
    wake();
  });
  function attachCallout(key, el) {
    const b = bodies.get(key);
    if (!b || !el) return;
    if (b.callout?.el === el) return;
    el.style.left = "0px"; el.style.top = "0px";
    el.style.willChange = "transform";
    const c = { el, w: el.offsetWidth || 220, h: el.offsetHeight || 80, x: -9999, y: -9999, z: "", o: "" };
    el.__c = c;
    ro.observe(el);
    b.callout = c;
  }
  flash.style.left = "0px"; flash.style.top = "0px";
  let flashState = { on: false, x: -9999, y: -9999, w: 300, h: 90 };
  const flashRO = new ResizeObserver(() => { flashState.w = flash.offsetWidth; flashState.h = flash.offsetHeight; });
  flashRO.observe(flash);

  let bandTop = 60, bandBottom = 0;
  let fixed = []; // the pitch and the playback buttons, which the rule flash keeps clear of
  function measureBands() {
    const wr = wrap.getBoundingClientRect();
    const b = bottom?.getBoundingClientRect();
    const tp = top?.getBoundingClientRect();
    bandBottom = b ? b.top - wr.top - 10 : H - 175;
    bandTop = tp ? Math.max(48, tp.bottom - wr.top + 6) : 60;
    fixed = [tp, hud?.getBoundingClientRect()].filter(Boolean).map((r) => ({ x: r.left - wr.left + r.width / 2, y: r.top - wr.top + r.height / 2, w: r.width + 16, h: r.height + 16 }));
  }

  /* ───── Shots ───── */
  // def: { kind, agent, beats?, scale, ... } built by data.js; hooks: { onBeat(i, beat), onImpact(), onPass(), onStep(i, payout), onEnd() }
  function play(def, hooks = {}) {
    const b = bodies.get(def.agent);
    const o = overview();
    let cam0 = { ...o };
    if (b) {
      // Juice's shot cameras: yaw and pitch by where the actor stands, focus on the actor, then a push-in.
      const left = b.x < -60, right = b.x > 60;
      const asset = def.kind === "refusal" && def.chapter === 2;
      const yaw = b.delisted ? 0.28 : left ? (asset ? -0.48 : -0.32) : right ? (asset ? 0.42 : 0.3) : 0.08;
      const pitch = b.delisted ? 0.34 : def.kind === "settled" ? 0.24 : asset ? 0.16 : 0.22;
      const y = b.delisted ? b.y.target + 10 : b.y.target + 10;
      cam0 = juiceCam(yaw, pitch, b.x, y, b.z, narrow ? 1.7 : b.delisted ? 1.45 : 1.8);
    }
    const beats = def.kind === "delist" ? def.beats : [def];
    let t = 0;
    const timeline = beats.map((beat) => {
      const len = beat.kind === "payout" ? SHOT.payout : def.kind === "delist" ? SHOT.beat : SHOT[def.kind] ?? SHOT.beat;
      const seg = { beat, at: t, len };
      t += len;
      return seg;
    });
    const tail = def.kind === "delist" ? 700 : 0;
    shot = { def, beats: timeline, start: clock, len: t + tail, fired: new Set(), hooks, cam: cam0, body: b, back: false };
    for (const bb of bodies.values()) bb.focus.to(bb === b || !b ? 1 : 0.42);
    if (!user && !reduced) { springConfig(0.6, 0.1); setCam(cam0); }
    if (b?.delisted) b.side.to(2);
    wake();
  }
  function stop() {
    shot = null;
    for (const b of bodies.values()) {
      b.focus.to(1); b.side.to(b.baseSide ?? 1);
      b.hit = 0; b.pulse = 0; b.packet = null; b.ripple = null; b.streams = null; b.anchor = null;
      for (const h of b.holders) { h.lit.to(1); if (reduced) h.lit.snap(); }
    }
    if (!user) { springConfig(0.9, 0); setCam(overview(), { snap: reduced }); }
    flashOff();
    wake();
  }

  function flashOn() { if (!flashState.on) { flashState.on = true; flash.classList.add("visible"); } }
  function flashOff() { if (flashState.on) { flashState.on = false; flashState.at = null; flash.classList.remove("visible"); } }

  const fire = (key, fn) => { if (!shot.fired.has(key)) { shot.fired.add(key); fn?.(); } };

  // Waits measured on the stage's own clock: they hold while the replay is paused, offscreen or hidden.
  const timers = [];
  function after(ms, fn) { timers.push({ at: clock + ms, fn }); wake(); }
  function clearTimers() { timers.length = 0; }
  function runTimers() {
    for (let i = timers.length - 1; i >= 0; i--) if (clock >= timers[i].at) timers.splice(i, 1)[0].fn();
  }

  // Packet path in screen space: from the core out along angle a; pass goes through the shell, bounce
  // strikes it and falls back inside. Returns null when the packet is not on screen.
  const PACKET_ANGLE = Math.atan2(-0.38, 0.92);
  // The packet heads away from the body's card, so the rule flash never covers the agent's numbers.
  const angleFor = (b) => (b.baseSide < 0 ? PACKET_ANGLE : Math.PI - PACKET_ANGLE);
  // A settled packet leaves through the clearest side of the shell: the direction whose path stays farthest
  // from the other bodies and from every card, so the pass is never hidden. Juice's up-right wins ties.
  function passAngleFor(b, p, radius, shellR) {
    if (shot && shot.body === b && shot.passAngle != null) return shot.passAngle;
    const reach = radius * 0.4 + shellR * 1.45;
    const obstacles = [];
    for (const o of bodies.values()) {
      if (o !== b && o.vis.x > 0.1) obstacles.push({ round: true, x: o.p.sx, y: o.p.sy, r: Math.max(8, o.r.x * o.p.scale * 1.42) });
      const c = o.callout;
      if (c && c.cx != null && c.o !== "0") obstacles.push({ round: false, x: c.cx, y: c.cy, w: c.w, h: c.h });
    }
    let best = PACKET_ANGLE, bestScore = -Infinity;
    for (let k = 0; k < 16; k++) {
      const a = PACKET_ANGLE + (k * TAU) / 16;
      let score = Infinity;
      for (const f of [0.55, 0.8, 1]) {
        const x = p.sx + Math.cos(a) * reach * f, y = p.sy + Math.sin(a) * reach * f;
        if (x < 8 || x > W - 8 || y < 8 || y > bandBottom) { score = -1e4; break; }
        for (const o of obstacles) score = Math.min(score, o.round ? Math.hypot(x - o.x, y - o.y) - o.r : Math.max(Math.abs(x - o.x) - o.w / 2, Math.abs(y - o.y) - o.h / 2));
      }
      if (score > bestScore + 1) { bestScore = score; best = a; }
    }
    if (shot && shot.body === b) shot.passAngle = best;
    return best;
  }
  function packetAt(kind, u, cx, cy0, r, shellR, a = PACKET_ANGLE) {
    const ca = Math.cos(a), sa = Math.sin(a);
    if (kind === "pass") {
      const d = lerp(r * 0.4, r * 0.4 + shellR * 1.45, easeInOut(u));
      return { x: cx + ca * d, y: cy0 + sa * d, alpha: u < 0.85 ? 1 : 1 - (u - 0.85) / 0.15 };
    }
    // bounce: out to the shell over the first 55%, then back inside with a damped return
    if (u < 0.55) { const d = lerp(r * 0.35, shellR, easeIn(u / 0.55)); return { x: cx + ca * d, y: cy0 + sa * d, alpha: 1 }; }
    const k = (u - 0.55) / 0.45;
    const d = shellR - (shellR - r * 1.05) * easeOut(k);
    const drop = Math.sin(k * Math.PI) * shellR * 0.18;
    return { x: cx + ca * d, y: cy0 + sa * d + drop, alpha: 1 - k * 0.85 };
  }

  /* ───── Frame ───── */
  function wake() { if (!raf && visible && !hidden) { last = performance.now(); raf = requestAnimationFrame(frame); } }

  function frame(now) {
    raf = 0;
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    if (!paused) clock += dt * 1000;
    let moving = false;
    for (const s of camSprings) if (s.step(dt)) moving = true;
    for (const b of bodies.values()) {
      for (const s of [b.y, b.r, b.glow, b.vis, b.focus, b.side, b.halt]) if (s.step(dt)) moving = true;
      for (const h of b.holders) if (h.lit.step(dt)) moving = true;
      if (b.gone && b.vis.x < 0.01 && b.vis.target === 0) { if (b.callout) b.callout.el.style.opacity = "0"; bodies.delete(b.key); }
    }
    const active = runShot();
    runTimers();
    draw();
    if (moving || active || (timers.length && !paused) || user?.dragging) wake();
  }

  // Advances the current shot; fires its hooks at their real beats. Returns true while it runs.
  function runShot() {
    if (!shot) return false;
    const t = clock - shot.start;
    const { def, hooks } = shot;
    const b = shot.body;
    hooks.onFrame?.(Math.min(1, t / shot.len));
    if (!b) { if (t >= shot.len) { const h = hooks; stop(); h.onEnd?.(); } return true; }
    b.hit = 0; b.pulse = 0; b.packet = null; b.ripple = null; b.streams = null;
    let flashWanted = false;
    for (let i = 0; i < shot.beats.length; i++) {
      const s = shot.beats[i];
      const u = t - s.at;
      if (u < 0) break;
      fire("beat" + i, () => hooks.onBeat?.(i, s.beat));
      if (u > s.len && i < shot.beats.length - 1) continue;
      const beat = s.beat;
      const kind = beat.kind;
      if (kind === "settled" || kind === "guardian") {
        const pu = seg(u, 260, 1500);
        if (shot.passBeat !== i) { shot.passBeat = i; shot.passAngle = null; }
        if (pu > 0 && pu < 1) b.packet = { kind: "pass", u: pu, color: LIME, size: beat.scale ?? def.scale ?? 1 };
        const cross = seg(u, 700, 1500);
        if (u >= 700) fire("pass" + i, () => hooks.onPass?.(i, beat));
        b.pulse = cross > 0 ? Math.sin(Math.min(1, cross) * Math.PI) : 0;
      } else if (kind === "refusal" || kind === "haltRefusal") {
        const pu = seg(u, 260, 1700);
        const hitAt = 260 + 0.55 * 1440;
        if (pu > 0 && pu < 1) b.packet = { kind: "bounce", u: pu, color: u >= hitAt ? RED : LIME, size: beat.scale ?? def.scale ?? 1 };
        if (u >= hitAt) {
          fire("impact" + i, () => hooks.onImpact?.(i, beat));
          const k = (u - hitAt) / 900;
          b.ripple = k < 1 ? k : null;
          const hold = Math.max(600, s.len - hitAt - 1700);
          b.hit = Math.max(0, 1 - Math.max(0, u - hitAt - hold) / 900);
          flashWanted = u < Math.max(hitAt + 1500, s.len - 900);
        }
      } else if (kind === "halt") {
        const k = seg(u, 300, 1300);
        b.hit = Math.sin(k * Math.PI) * 0.9;
        b.ripple = k > 0 && k < 1 ? k : null;
        if (u >= 300) fire("halt" + i, () => hooks.onHalt?.(i, beat));
      } else if (kind === "payout") {
        const pays = beat.payouts;
        const n = Math.max(1, b.holders.length);
        const step = (SHOT.payout - 900) / Math.max(1, pays.length);
        b.streams = [];
        pays.forEach((p, j) => {
          const t0 = 350 + j * step, land = t0 + Math.min(700, step * 0.8);
          const hi = clamp((p.holdersPaid ?? j + 1) - 1, 0, n - 1);
          const k = seg(u, t0, land);
          b.streams.push({ holder: hi, k, landed: u >= land });
          if (u >= land) fire("step" + i + ":" + j, () => {
            const h = b.holders[hi];
            if (h) { h.pop = clock; h.lit.to(1); if (reduced) h.lit.snap(); }
            hooks.onStep?.(j, p);
          });
        });
      }
    }
    // The holders stay dark until their payout lands in this replay.
    if (def.kind === "delist" && !shot.fired.has("dark")) {
      shot.fired.add("dark");
      for (const h of b.holders) { h.lit.to(0); if (reduced) h.lit.snap(); }
    }
    if (flashWanted && !narrow && !reduced) flashOn();
    else if (flashWanted && reduced && !narrow) flashOn();
    else flashOff();
    // The camera eases back for the last part of the shot.
    const backAt = shot.len - (def.kind === "delist" ? 900 : 650);
    if (t >= backAt && !shot.back) {
      shot.back = true;
      if (!user && !reduced) { springConfig(0.6, 0); setCam(overview()); }
      for (const bb of bodies.values()) bb.focus.to(1);
      if (b) b.side.to(b.baseSide ?? 1);
    }
    if (t >= shot.len) {
      const h = hooks;
      b.hit = 0; b.pulse = 0; b.packet = null; b.ripple = null; b.streams = null;
      shot = null;
      flashOff();
      for (const hh of b.holders) { hh.lit.to(1); if (reduced) hh.lit.snap(); }
      h.onEnd?.();
      return true;
    }
    return true;
  }

  /* ───── Draw (Juice's drawing, frame for frame) ───── */
  const ground = { sx: 0, sy: 0, scale: 1, z: 0 };
  const tmp = { sx: 0, sy: 0, scale: 1, z: 0 };
  function line(x1, y1, z1, x2, y2, z2) {
    project(x1, y1, z1, tmp); const ax = tmp.sx, ay = tmp.sy;
    project(x2, y2, z2, tmp);
    ctx.moveTo(ax, ay); ctx.lineTo(tmp.sx, tmp.sy);
  }

  function drawShell(cx, cy0, r, color, hit, pulse, halt) {
    const red = hexRgb(RED);
    const base = hexRgb(color);
    const broken = Math.max(hit, halt * 0.55);
    const c = pulse > 0 ? mix(base, hexRgb(LIME), pulse * 0.6) : broken > 0 ? mix(base, red, Math.min(1, broken * 1.4)) : base;
    ctx.save();
    ctx.strokeStyle = rgba(c, 1);
    ctx.globalAlpha = Math.min(1, 0.28 + broken * 0.57 + pulse * 0.4);
    ctx.lineWidth = 1.1 + broken * 0.7 + pulse * 0.6;
    const spin = (cam.yaw.x - 0.06) * 0.6;
    ctx.beginPath(); ctx.arc(cx, cy0, r, 0, TAU); ctx.stroke();
    ctx.beginPath(); ctx.ellipse(cx, cy0, r, r * 0.34, 0.2 + spin * 0.3, 0, TAU); ctx.stroke();
    ctx.beginPath(); ctx.ellipse(cx, cy0, r * Math.abs(0.38 + spin * 0.25), r, -0.18 + spin * 0.2, 0, TAU); ctx.stroke();
    ctx.restore();
  }

  function draw() {
    frameCam();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);

    // 1. The S&P 500 horizon plane (y = 0)
    ctx.save();
    ctx.strokeStyle = "rgba(146, 134, 145, 0.16)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let g = -320; g <= 320; g += 64) { line(g, 0, -280, g, 0, 280); line(-320, 0, g, 320, 0, g); }
    ctx.stroke();
    const hl = project(-290, 0, 220, tmp);
    ctx.fillStyle = "rgba(146, 134, 145, 0.6)";
    ctx.font = "11px JetBrains Mono, monospace";
    ctx.fillText("S&P 500 HORIZON (0.00%)", hl.sx, hl.sy - 8);
    ctx.restore();

    // 2. Bodies back to front
    const list = [];
    for (const b of bodies.values()) { project(b.x, b.y.x, b.z, b.p); list.push(b); }
    list.sort((a, c) => c.p.z - a.p.z);
    for (const b of list) drawBody(b);

    placeCallouts(list);
  }

  function drawBody(b) {
    const p = b.p;
    const vis = b.vis.x;
    if (vis < 0.003) return;
    const fo = b.focus.x;
    const radius = Math.max(0.5, b.r.x * p.scale);
    const shellR = radius * 1.42;
    project(b.x, 0, b.z, ground);
    ctx.save();
    ctx.globalAlpha = vis * (0.35 + 0.65 * fo);

    // Stem to the S&P 500 horizon
    ctx.save();
    ctx.strokeStyle = b.delisted ? "rgba(255, 92, 108, 0.25)" : "rgba(233, 231, 233, 0.18)";
    ctx.setLineDash([3, 4]);
    ctx.beginPath(); ctx.moveTo(p.sx, p.sy); ctx.lineTo(ground.sx, ground.sy); ctx.stroke();
    ctx.restore();

    // Premium glow halo
    const glow = b.glow.x;
    const grad = ctx.createRadialGradient(p.sx, p.sy, radius * 0.25, p.sx, p.sy, radius * 2.3);
    grad.addColorStop(0, b.color);
    grad.addColorStop(1, "rgba(3, 0, 3, 0)");
    ctx.save();
    ctx.globalAlpha *= b.delisted ? 0.14 + (b.hit || 0) * 0.2 : 0.2 + glow * 0.38 + (b.pulse || 0) * 0.15;
    ctx.fillStyle = grad;
    ctx.beginPath(); ctx.arc(p.sx, p.sy, radius * 2.3, 0, TAU); ctx.fill();
    ctx.restore();

    // Core sphere with Juice's shading
    const core = ctx.createRadialGradient(p.sx - radius * 0.3, p.sy - radius * 0.3, radius * 0.1, p.sx, p.sy, radius);
    if (b.delisted) { core.addColorStop(0, "#4a1b24"); core.addColorStop(1, "#120508"); }
    else { core.addColorStop(0, "#ffffff"); core.addColorStop(0.28, b.color); core.addColorStop(1, "#090609"); }
    ctx.fillStyle = core;
    ctx.beginPath(); ctx.arc(p.sx, p.sy, radius, 0, TAU); ctx.fill();

    // Charter shell
    drawShell(p.sx, p.sy, shellR, b.color, b.hit || 0, b.pulse || 0, b.delisted ? 0 : b.halt.x);

    // The broken rule lights where the packet struck, and the shell rings out from there
    if (b.ripple != null || (b.hit || 0) > 0.02) {
      const pa = angleFor(b);
      const ax = p.sx + Math.cos(pa) * shellR, ay = p.sy + Math.sin(pa) * shellR;
      ctx.save();
      ctx.strokeStyle = RED;
      ctx.lineCap = "round";
      ctx.globalAlpha *= clamp(b.hit || 0, 0, 1);
      ctx.lineWidth = 3;
      ctx.shadowColor = RED; ctx.shadowBlur = 12;
      ctx.beginPath(); ctx.arc(p.sx, p.sy, shellR, pa - 0.42, pa + 0.42); ctx.stroke();
      ctx.restore();
      if (b.ripple != null) {
        const k = b.ripple;
        ctx.save();
        ctx.strokeStyle = "rgba(255, 92, 108, " + (1 - k * 0.7).toFixed(3) + ")";
        ctx.lineWidth = 2.5;
        ctx.beginPath(); ctx.arc(b.packet || !b.delisted ? ax : p.sx, b.packet || !b.delisted ? ay : p.sy, (b.packet || !b.delisted ? 10 + k * 34 : shellR + k * 26), 0, TAU); ctx.stroke();
        ctx.restore();
      }
      b.anchor = { x: ax, y: ay, dir: Math.cos(pa) >= 0 ? 1 : -1 };
    }

    // The trade packet, with a short trail
    if (b.packet && !reduced) {
      const pk = b.packet;
      const pa = pk.kind === "pass" ? passAngleFor(b, p, radius, shellR) : angleFor(b);
      const head = packetAt(pk.kind, pk.u, p.sx, p.sy, radius, shellR, pa);
      const tail = packetAt(pk.kind, Math.max(0, pk.u - 0.16), p.sx, p.sy, radius, shellR, pa);
      const size = clamp(6.5 * Math.sqrt(pk.size) * Math.max(0.8, Math.min(1.4, p.scale / 0.75)), 7, 9);
      ctx.save();
      ctx.globalAlpha *= head.alpha;
      const tg = ctx.createLinearGradient(tail.x, tail.y, head.x, head.y);
      tg.addColorStop(0, "rgba(0,0,0,0)");
      tg.addColorStop(1, pk.color);
      ctx.strokeStyle = tg; ctx.lineWidth = size * 1.1; ctx.lineCap = "round";
      ctx.shadowColor = pk.color; ctx.shadowBlur = 10;
      ctx.beginPath(); ctx.moveTo(tail.x, tail.y); ctx.lineTo(head.x, head.y); ctx.stroke();
      ctx.fillStyle = pk.color; ctx.shadowBlur = 18;
      ctx.beginPath(); ctx.arc(head.x, head.y, size, 0, TAU); ctx.fill();
      ctx.restore();
    }

    // Holder nodes and the payout streams
    if (b.holders.length) drawHolders(b, p, radius);
    ctx.restore();
  }

  function drawHolders(b, p, radius) {
    const active = Boolean(b.streams);
    const streams = new Map((b.streams ?? []).map((s) => [s.holder, s]));
    b.holders.forEach((h, idx) => {
      const hp = project(b.x + h.dx, b.y.x + h.dy, b.z + h.dz, h.p);
      const s = streams.get(idx);
      const lit = h.lit.x;
      ctx.save();
      ctx.strokeStyle = active ? (s?.landed ? "rgba(255, 92, 108, 0.65)" : "rgba(255, 92, 108, 0.32)") : "rgba(255, 92, 108, 0.25)";
      ctx.lineWidth = active && s ? 3 : 1.2;
      ctx.beginPath(); ctx.moveTo(p.sx, p.sy); ctx.lineTo(hp.sx, hp.sy); ctx.stroke();
      if (s && s.k > 0 && s.k < 1 && !reduced) {
        const k = easeInOut(s.k);
        const x = lerp(p.sx, hp.sx, k), y = lerp(p.sy, hp.sy, k);
        const k0 = easeInOut(Math.max(0, s.k - 0.16));
        const x0 = lerp(p.sx, hp.sx, k0), y0 = lerp(p.sy, hp.sy, k0);
        const tg = ctx.createLinearGradient(x0, y0, x, y);
        tg.addColorStop(0, "rgba(183, 255, 80, 0)"); tg.addColorStop(1, LIME);
        ctx.strokeStyle = tg; ctx.lineWidth = 4.5; ctx.lineCap = "round";
        ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x, y); ctx.stroke();
        ctx.fillStyle = LIME; ctx.shadowColor = LIME; ctx.shadowBlur = 10;
        ctx.beginPath(); ctx.arc(x, y, 6, 0, TAU); ctx.fill();
        ctx.shadowBlur = 0;
      }
      const nodeR = 4 * hp.scale + 3.5;
      const dark = hexRgb("#7a2e36"), ink = hexRgb("#e9e7e9");
      ctx.fillStyle = rgba(active ? mix(dark, ink, lit) : dark, 1);
      ctx.beginPath(); ctx.arc(hp.sx, hp.sy, nodeR, 0, TAU); ctx.fill();
      const since = clock - h.pop;
      if (h.pop >= 0 && since < 700 && active && !reduced) {
        const k = since / 700;
        ctx.strokeStyle = "rgba(233, 231, 233, " + (0.9 * (1 - k)).toFixed(3) + ")";
        ctx.lineWidth = 1.5;
        ctx.beginPath(); ctx.arc(hp.sx, hp.sy, nodeR + 4 + k * 16, 0, TAU); ctx.stroke();
      }
      ctx.fillStyle = "rgba(233, 231, 233, 0.72)";
      ctx.font = "12px JetBrains Mono, monospace";
      ctx.fillText("Holder " + (idx + 1), hp.sx + nodeR + 5, hp.sy + 4);
      ctx.restore();
    });
  }

  // Juice's callout placement: beside each body (ai-bull's to the left, the others to the right, the
  // delisted card below), kept inside the stage and apart from each other; the farther card yields.
  function placeCallouts(list) {
    if (narrow) { if (flashState.on) flashOff(); return; }
    const rects = [];
    for (const b of list) {
      const c = b.callout;
      if (!c) continue;
      const p = b.p;
      const radius = b.r.x * p.scale;
      let lx, ly;
      if (b.delisted) {
        const k = clamp(b.side.x - 1, 0, 1);
        lx = p.sx + lerp(0, radius * 1.3 + c.w * 0.5, k);
        ly = p.sy + lerp(radius * 0.75, -radius * 0.9, k);
      } else {
        lx = p.sx + (b.baseSide < 0 ? -1.15 : 1.25) * radius;
        ly = p.sy - radius * 0.65;
      }
      const off = p.sx < -radius * 2 || p.sx > W + radius * 2;
      rects.push({ b, c, x: lx, y: ly, off, z: p.z });
    }
    for (const r of rects) { r.x = clamp(r.x, r.c.w / 2 + 12, W - r.c.w / 2 - 12); r.y = clamp(r.y, bandTop + r.c.h / 2, Math.max(bandTop + r.c.h / 2, bandBottom - r.c.h / 2)); }
    for (let it = 0; it < 4; it++) {
      for (let i = 0; i < rects.length; i++) for (let j = i + 1; j < rects.length; j++) {
        const a = rects[i], d = rects[j];
        if (a.off || d.off) continue;
        const ox = (a.c.w + d.c.w) / 2 + 6 - Math.abs(a.x - d.x);
        const oy = (a.c.h + d.c.h) / 2 + 6 - Math.abs(a.y - d.y);
        if (ox > 0 && oy > 0) {
          const far = a.z > d.z ? a : d, near = far === a ? d : a;
          if (oy <= ox) far.y += far.y < near.y ? -oy : oy;
          else far.x += far.x < near.x ? -ox : ox;
        }
      }
    }
    const order = rects.slice().sort((a, d) => d.z - a.z);
    for (const r of rects) {
      const { c, b } = r;
      const x = clamp(r.x, c.w / 2 + 12, W - c.w / 2 - 12);
      const y = clamp(r.y, bandTop + c.h / 2, Math.max(bandTop + c.h / 2, bandBottom - c.h / 2));
      const tf = "translate3d(" + x.toFixed(1) + "px," + y.toFixed(1) + "px,0) translate(-50%,-50%)";
      if (tf !== c.t) { c.t = tf; c.el.style.transform = tf; }
      c.cx = x; c.cy = y;
      const op = r.off ? "0" : String(Math.round(b.vis.x * (0.45 + 0.55 * b.focus.x) * 100) / 100);
      if (op !== c.o) { c.o = op; c.el.style.opacity = op; }
      const z = String(2 + order.indexOf(r));
      if (z !== c.z) { c.z = z; c.el.style.zIndex = z; }
    }
    // The rule flash beside the point where the packet struck (Juice's placement), moved to whichever
    // nearby spot covers the fewest numbers on the other cards.
    if (flashState.on && shot?.body?.anchor) {
      const a = shot.body.anchor;
      const fw = flashState.w, fh = flashState.h;
      const cards = rects.filter((r) => !r.off).map((r) => ({ x: clamp(r.x, r.c.w / 2 + 12, W - r.c.w / 2 - 12), y: clamp(r.y, bandTop + r.c.h / 2, Math.max(bandTop + r.c.h / 2, bandBottom - r.c.h / 2)), w: r.c.w, h: r.c.h, own: r.b === shot.body }));
      const own = cards.find((c) => c.own);
      const j0 = [a.x + a.dir * 28, a.y - 18];
      const lift = own ? Math.min(j0[1], own.y - own.h / 2 - 10) : j0[1];
      const spots = [j0, [j0[0], lift], [a.x + a.dir * (fw * 0.5 + 24), lift], [a.x - a.dir * 28, a.y - 18], [a.x + a.dir * (fw * 0.5 + 24), a.y + fh * 0.5], [a.x + a.dir * 28, a.y + fh + 40]];
      let best = null;
      for (const [sx0, sy0] of spots) {
        const x = clamp(sx0, fw / 2 + 12, W - fw / 2 - 12);
        const y = clamp(sy0, 12 + fh, bandBottom);
        let cost = Math.hypot(x - j0[0], y - j0[1]) * 0.02;
        for (const c of fixed) {
          const ox = Math.min(x + fw / 2, c.x + c.w / 2) - Math.max(x - fw / 2, c.x - c.w / 2);
          const oy = Math.min(y, c.y + c.h / 2) - Math.max(y - fh, c.y - c.h / 2);
          if (ox > 0 && oy > 0) cost += ox * oy * 4;
        }
        for (const c of cards) {
          const ox = Math.min(x + fw / 2, c.x + c.w / 2) - Math.max(x - fw / 2, c.x - c.w / 2);
          const oy = Math.min(y, c.y + c.h / 2) - Math.max(y - fh, c.y - c.h / 2);
          if (ox > 0 && oy > 0) cost += ox * oy * (c.own ? 3 : 1);
        }
        if (!best || cost < best.cost) best = { x, y, cost };
      }
      if (!flashState.at) flashState.at = { x: best.x, y: best.y };
      else { flashState.at.x = lerp(flashState.at.x, best.x, 0.25); flashState.at.y = lerp(flashState.at.y, best.y, 0.25); }
      const tf = "translate3d(" + flashState.at.x.toFixed(1) + "px," + flashState.at.y.toFixed(1) + "px,0) translate(-50%,-100%)";
      if (tf !== flashState.t) { flashState.t = tf; flash.style.transform = tf; }
    }
  }

  /* ───── Input: drag to orbit (mouse and pen), tap a body to open it ───── */
  let down = null;
  canvas.addEventListener("pointerdown", (e) => {
    if (e.pointerType === "touch") { down = { x: e.clientX, y: e.clientY, touch: true }; return; }
    down = { x: e.clientX, y: e.clientY, moved: false };
    canvas.setPointerCapture?.(e.pointerId);
  });
  canvas.addEventListener("pointermove", (e) => {
    if (!down || down.touch) return;
    const dx = e.clientX - down.x, dy = e.clientY - down.y;
    if (!down.moved && Math.hypot(dx, dy) < 4) return;
    if (!down.moved) { down.moved = true; user = { dragging: true }; }
    cam.yaw.snap(cam.yaw.x + dx * 0.0055);
    cam.pitch.snap(clamp(cam.pitch.x + dy * 0.0045, -0.35, 0.75));
    down.x = e.clientX; down.y = e.clientY;
    wake();
  });
  const up = (e) => {
    if (!down) return;
    const tap = !down.moved && Math.hypot(e.clientX - down.x, e.clientY - down.y) < 8;
    if (user) user.dragging = false;
    down = null;
    if (tap) {
      const r = canvas.getBoundingClientRect();
      const x = e.clientX - r.left, y = e.clientY - r.top;
      let best = null;
      for (const b of bodies.values()) {
        const rad = Math.max(14, b.r.x * b.p.scale);
        const d = Math.hypot(x - b.p.sx, y - b.p.sy);
        if (d <= rad && (!best || b.p.z < best.p.z)) best = b;
      }
      if (best) onPick?.(best.key, best);
    }
  };
  canvas.addEventListener("pointerup", up);
  canvas.addEventListener("pointercancel", () => { down = null; if (user) user.dragging = false; });

  function resetView() {
    user = null;
    springConfig(0.6, 0.1);
    setCam(shot && !shot.back && !reduced ? shot.cam : overview(), { snap: reduced });
    wake();
  }

  /* ───── Size, visibility ───── */
  function resize() {
    const r = canvas.getBoundingClientRect();
    W = Math.max(1, r.width); H = Math.max(1, r.height);
    const wasNarrow = narrow;
    narrow = W <= 640;
    dpr = Math.min(window.devicePixelRatio || 1, narrow ? 1.5 : 2);
    canvas.width = Math.max(1, Math.round(W * dpr));
    canvas.height = Math.max(1, Math.round(H * dpr));
    measureBands();
    if (wasNarrow !== narrow || !resized) settleCamera();
    if (!resized) { for (const s of camSprings) s.snap(); resized = true; }
    draw();
  }
  let resized = false;
  new ResizeObserver(() => resize()).observe(canvas);
  if (bottom) new ResizeObserver(() => measureBands()).observe(bottom);
  new IntersectionObserver((es) => { for (const e of es) visible = e.isIntersecting; if (visible) wake(); }, { threshold: 0 }).observe(wrap);
  document.addEventListener("visibilitychange", () => { hidden = document.hidden; if (!hidden) wake(); });

  return {
    setAgents, setNumbers, setHuskMass, attachCallout, play, stop, resetView, wake, after, clearTimers,
    get camera() { return { yaw: cam.yaw.x, pitch: cam.pitch.x, zoom: cam.zoom.x, fx: cam.fx.x, fy: cam.fy.x, fz: cam.fz.x }; },
    setPaused(v) { paused = v; wake(); },
    get paused() { return paused; },
    get narrow() { return narrow; },
    get reduced() { return reduced; },
    get running() { return Boolean(shot); },
    get userCamera() { return Boolean(user); },
    get clock() { return clock; },
    get rendering() { return Boolean(raf); },
    bodies,
  };
}
