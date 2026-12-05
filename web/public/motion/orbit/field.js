// The orbit field: a WebGL spatial market where each agent is a body.
//   Size   = treasury (navUsd): the body's area grows with the USDC it holds.
//   Glow   = premium over NAV (premiumPct): the halo's reach and brightness.
//   Height = return against the S&P 500 (alphaPct): the plane at height 0 is the S&P 500.
// Real events move it: a NAV event springs a body to its new height, size and glow; a filled trade sends
// a ring out from its body; a refused trade strikes the charter shell and falls back; a delisting drains
// the body's mass to its holders. Nothing moves on its own except a slow, optional camera drift.
import * as THREE from "./vendor/three.orbit.min.js";
import { rgb, coreMaterial, shellMaterial, haloMaterial, HALO_REACH, footMaterial, ringMaterial, gridMaterial, pointsMaterial, LineBatch } from "./field-gl.js";
import { solveLabels, fixedFits, BODY_DIRS, CALLOUT_DIRS } from "./labels.js";

const GRID_HALF = 220;
const RING_R = 128;
const R_UNIT = 20; // core radius of a 10,000 USDC treasury; area is proportional to the treasury
const SHELL = 1.32; // Juice's charter ring sits at 1.32x the body
const BASE_H = 42; // world units per 1 % of return over the S&P 500
const MAX_H = 118;
const DRIFT = 0.026; // rad/s of ambient camera drift (off under reduced motion; held while the view is dragged)
const RESUME_MS = 1500; // the drift and the replay resume this long after a drag or an arrow key lets go
const TRAIL_LIFE = 1.6; // s a NAV trail shows where a body's height came from
const TRAIL_LIFE_REDUCED = 1.2;
const WIDE_PITCH = 0.32; // Juice's camera
const NARROW_PITCH = 0.5; // a phone's field looks down a little more steeply, so the ring opens up for labels
const PITCH_MIN = -0.1;
const PITCH_MAX = 1.05;

// The replay's event beats. A refusal's packet strikes the shell at T_IMPACT and the beat holds REFUSE_S; each
// beat of a delisting holds BEAT_S, after a short lead, and the step ends 0.8 s after its last beat settles.
export const T_IMPACT = 0.6;
export const REFUSE_S = 2.6;
export const BEAT_S = 2.6;
const DELIST_LEAD = 0.4;
export const delistSeconds = (beats) => DELIST_LEAD + beats * BEAT_S + 0.8;

export const radiusFor = (nav) => Math.max(5, Math.min(48, R_UNIT * Math.sqrt(Math.max(0, Number(nav) || 0) / 10000)));
export const glowFor = (premium) => (premium === null || premium === undefined ? 0 : Math.max(0, Math.min(1, Number(premium) / 15)));

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const lerp = (a, b, t) => a + (b - a) * t;
const ease = {
  outCubic: (t) => 1 - Math.pow(1 - t, 3),
  outQuint: (t) => 1 - Math.pow(1 - t, 5),
  inOutCubic: (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2),
  inQuad: (t) => t * t,
};
const env = (t, rise, hold, fall) => (t <= 0 ? 0 : t < rise ? t / rise : t < rise + hold ? 1 : t < rise + hold + fall ? 1 - (t - rise - hold) / fall : 0);
const hash = (n) => {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return s - Math.floor(s);
};
const rubber = (over, dim) => (1 - 1 / ((over * 0.55) / dim + 1)) * dim;

// motion.dev's spring, parameterised by visualDuration and bounce.
export class Spring {
  constructor(x, visualDuration = 0.5, bounce = 0, eps = 1e-3) {
    this.x = x;
    this.v = 0;
    this.target = x;
    this.eps = eps;
    this.config(visualDuration, bounce);
  }
  config(visualDuration, bounce = 0) {
    const root = (2 * Math.PI) / (visualDuration * 1.2);
    this.k = root * root;
    this.c = 2 * clamp(1 - bounce, 0.05, 1) * root;
    return this;
  }
  to(t) {
    this.target = t;
    return this;
  }
  snap(x = this.target) {
    this.x = this.target = x;
    this.v = 0;
    return this;
  }
  step(dt) {
    if (this.v === 0 && this.x === this.target) return false;
    const n = Math.max(1, Math.ceil(dt * 240));
    const h = dt / n;
    for (let i = 0; i < n; i++) {
      const a = -this.k * (this.x - this.target) - this.c * this.v;
      this.v += a * h;
      this.x += this.v * h;
    }
    if (Math.abs(this.v) < this.eps && Math.abs(this.x - this.target) < this.eps) this.snap();
    return true;
  }
  get idle() {
    return this.v === 0 && this.x === this.target;
  }
}

export function createField({ field, canvas, labelLayer, palette, getObstacles, onPick, onHold }) {
  const mq = matchMedia("(prefers-reduced-motion: reduce)");
  let reduced = mq.matches;
  const P = { ink: rgb(palette.ink), muted: rgb(palette.muted), lime: rgb(palette.lime), red: rgb(palette.red), husk: rgb(palette.husk) };

  let gl = null;
  try {
    gl = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, premultipliedAlpha: true, powerPreference: "high-performance" });
    if (!gl.getContext()) gl = null;
  } catch {
    gl = null;
  }
  const ctx = gl ? null : canvas.getContext("2d");
  // A phone's GPU draws at most 1.5 device pixels per CSS pixel; wider screens keep up to 2.
  const dpr = () => Math.min(window.devicePixelRatio || 1, window.innerWidth <= 600 ? 1.5 : 2);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(30, 1, 10, 9000);
  const target = new THREE.Vector3(0, 30, 0);
  const view = { yaw: -0.35, pitch: WIDE_PITCH, dist: 900, yawVel: 0, drift: new Spring(0, 1.2, 0, 1e-4), pitchBack: null };
  let userPitched = false;
  const camRight = new THREE.Vector3();
  const camUp = new THREE.Vector3();
  const toCam = new THREE.Vector3();
  const tmp = new THREE.Vector3();
  const tmp2 = new THREE.Vector3();
  const res = new THREE.Vector2(1, 1);

  let W = 1;
  let H = 1;
  let hud = { top: 0, bottom: 0, rects: [] };
  let hPerPct = BASE_H;

  // Shared geometry.
  const sphereGeo = new THREE.SphereGeometry(1, 64, 32);
  const quadGeo = new THREE.PlaneGeometry(2, 2);

  // The S&P 500 plane.
  let lines = null;
  let pointsGeo = null;
  let pointsMesh = null;
  const MAX_PARTS = 240;
  const partPos = new Float32Array(MAX_PARTS * 3);
  const partAlpha = new Float32Array(MAX_PARTS);
  const holderMeshes = [];
  if (gl) {
    gl.setClearColor(0x000000, 0);
    const grid = new THREE.Mesh(new THREE.PlaneGeometry(GRID_HALF * 2 + 8, GRID_HALF * 2 + 8), gridMaterial(P.muted, 0.16));
    grid.rotation.x = -Math.PI / 2;
    grid.renderOrder = 2;
    scene.add(grid);
    lines = new LineBatch(320, res, dpr());
    lines.mesh.renderOrder = 6;
    scene.add(lines.mesh);
    pointsGeo = new THREE.BufferGeometry();
    pointsGeo.setAttribute("position", new THREE.BufferAttribute(partPos, 3).setUsage(35048));
    pointsGeo.setAttribute("aAlpha", new THREE.BufferAttribute(partAlpha, 1).setUsage(35048));
    pointsGeo.setDrawRange(0, 0);
    pointsMesh = new THREE.Points(pointsGeo, pointsMaterial(P.red, dpr()));
    pointsMesh.frustumCulled = false;
    pointsMesh.renderOrder = 7;
    scene.add(pointsMesh);
    for (let k = 0; k < 8; k++) {
      const m = new THREE.Mesh(sphereGeo, coreMaterial(P.red, P.husk));
      const h = new THREE.Mesh(quadGeo, haloMaterial(P.red));
      m.visible = h.visible = false;
      m.renderOrder = 1;
      h.renderOrder = 3;
      scene.add(m, h);
      holderMeshes.push({ m, h });
    }
  }

  // Bodies.
  const bodies = [];
  const byName = new Map();
  const effects = new Set();
  let flow = null;
  const trails = [];

  // DOM labels, callouts and fixed tags all live in labelLayer, positioned by transform only.
  const ro = new ResizeObserver((entries) => {
    for (const en of entries) {
      const o = en.target.__orbit;
      if (!o) continue;
      const box = en.borderBoxSize?.[0];
      o.w = box ? box.inlineSize : en.target.offsetWidth;
      o.h = box ? box.blockSize : en.target.offsetHeight;
    }
    wake();
  });
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", "field-leaders");
  svg.setAttribute("aria-hidden", "true");
  labelLayer.appendChild(svg);

  const makeTag = (cls, text) => {
    const el = document.createElement("div");
    el.className = "field-tag " + cls;
    el.setAttribute("aria-hidden", "true");
    el.textContent = text;
    labelLayer.appendChild(el);
    const o = { el, w: 0, h: 0, x: -1e4, y: -1e4, shown: false };
    el.__orbit = o;
    ro.observe(el);
    return o;
  };
  const horizonTag = makeTag("is-horizon", "S&P 500 HORIZON (0.00%)");
  // Spots for it along the plane's front edge, as angles from straight ahead (negative is to the left).
  const HORIZON_SPOTS = [-0.8, -1.05, -0.55, -1.3, -0.3, 0.55, 0.8];
  let horizonSpot = 0;

  const makeLine = () => {
    const l = document.createElementNS("http://www.w3.org/2000/svg", "line");
    svg.appendChild(l);
    return l;
  };

  function makeLabel(b) {
    const el = document.createElement("button");
    el.type = "button";
    el.className = "body-label";
    el.dataset.agent = b.name;
    el.innerHTML = '<span class="bl-name"></span><span class="bl-sub"></span>';
    el.addEventListener("click", (e) => {
      if (performance.now() < suppressClick) return e.preventDefault();
      onPick?.(b.name, { source: "label", el });
    });
    el.addEventListener("pointerenter", () => setHover(b));
    el.addEventListener("pointerleave", () => hovered === b && setHover(null));
    el.addEventListener("focus", () => setHover(b));
    el.addEventListener("blur", () => hovered === b && setHover(null));
    labelLayer.appendChild(el);
    const tag = { el, w: 0, h: 0, prev: -1, ox: new Spring(0, 0.38, 0, 0.05), oy: new Spring(0, 0.38, 0, 0.05), lx: -1e4, ly: -1e4, placed: false, line: makeLine(), far: false, d: null };
    el.__orbit = tag;
    ro.observe(el);
    return tag;
  }

  function makeBody(a) {
    const color = rgb(a.color);
    const b = {
      name: a.name,
      color,
      colorHex: a.color,
      closed: false,
      angle: 0,
      x: 0,
      z: 0,
      ax: new Spring(0, 0.9, 0, 0.01),
      az: new Spring(0, 0.9, 0, 0.01),
      h: new Spring(0, 0.6, 0.15, 0.01),
      r: new Spring(radiusFor(a.navUsd), 0.6, 0.12, 0.002),
      glow: new Spring(0, 0.6, 0, 1e-4),
      appear: new Spring(0, 0.45, 0, 1e-3),
      mass: new Spring(0, 0.3, 0, 1e-3),
      massFade: 1,
      hover: new Spring(0, 0.16, 0, 1e-3),
      pulse: 0,
      pulseColor: color,
      tick: 0,
      hit: 0,
      hitT: 0,
      hitDir: new THREE.Vector3(0, 0, 1),
      halt: 0,
      flash: 0,
      flashColor: P.red,
      footRing: 0,
      rings: [],
      bead: null,
      recoil: new THREE.Vector3(),
      screen: { x: 0, y: 0, r: 0, rs: 0, z: 0, ok: false },
      data: a,
    };
    b.tag = makeLabel(b);
    if (gl) {
      b.core = new THREE.Mesh(sphereGeo, coreMaterial(color, P.husk));
      b.core.renderOrder = 1;
      b.massMesh = new THREE.Mesh(sphereGeo, coreMaterial(color, P.husk));
      b.massMesh.renderOrder = 1;
      b.massMesh.visible = false;
      b.shell = new THREE.Mesh(sphereGeo, shellMaterial(color));
      b.shell.renderOrder = 4;
      b.halo = new THREE.Mesh(quadGeo, haloMaterial(color));
      b.halo.renderOrder = 3;
      b.foot = new THREE.Mesh(quadGeo, footMaterial(color));
      b.foot.rotation.x = -Math.PI / 2;
      b.foot.material.side = THREE.DoubleSide;
      b.foot.renderOrder = 2;
      b.ringMeshes = [0, 1].map(() => {
        const m = new THREE.Mesh(quadGeo, ringMaterial(color));
        m.rotation.x = -Math.PI / 2;
        m.renderOrder = 5;
        m.visible = false;
        scene.add(m);
        return m;
      });
      b.beadMesh = new THREE.Mesh(sphereGeo, coreMaterial(color, P.husk));
      b.beadMesh.renderOrder = 1;
      b.beadMesh.visible = false;
      b.beadHalo = new THREE.Mesh(quadGeo, haloMaterial(color));
      b.beadHalo.renderOrder = 3;
      b.beadHalo.visible = false;
      scene.add(b.core, b.massMesh, b.shell, b.halo, b.foot, b.beadMesh, b.beadHalo);
    }
    return b;
  }

  function removeBody(b) {
    bodies.splice(bodies.indexOf(b), 1);
    byName.delete(b.name);
    ro.unobserve(b.tag.el);
    b.tag.el.remove();
    b.tag.line.remove();
    if (gl) {
      for (const m of [b.core, b.massMesh, b.shell, b.halo, b.foot, b.beadMesh, b.beadHalo, ...b.ringMeshes]) {
        scene.remove(m);
        m.material.dispose();
      }
    }
  }

  function rescale(alphas) {
    const max = Math.max(0.5, ...alphas.map((a) => Math.abs(Number(a) || 0)));
    const step = max > 5 ? 2 : max > 1.6 ? 1 : 0.5;
    const top = Math.ceil(max / step) * step;
    const next = top * BASE_H > MAX_H ? MAX_H / top : BASE_H;
    const changed = Math.abs(next - hPerPct) > 1e-6;
    hPerPct = next;
    return changed;
  }

  function apply(b, a, { instant = false } = {}) {
    b.data = { ...b.data, ...a };
    const d = b.data;
    const wasClosed = b.closed;
    b.closed = d.status === "closed" || !!d.delisting;
    b.tag.el.classList.toggle("is-closed", b.closed);
    const h = (Number(d.alphaPct) || 0) * hPerPct;
    const r = radiusFor(d.navUsd);
    const g = b.closed ? 0 : glowFor(d.premiumPct);
    // A read that changes nothing the body shows moves nothing: no trail, no pulse, no frame.
    if (!instant && b.h.target === h && b.r.target === r && b.glow.target === g && wasClosed === b.closed) return;
    clearDirty = true;
    if (instant || reduced) {
      if (!instant && Math.abs(b.h.x - h) > 0.15) trails.push({ x: b.ax.x, z: b.az.x, y0: b.h.x, y1: h, t: 0, color: b.color });
      b.h.snap(h);
      b.r.snap(r);
      b.glow.snap(g);
    } else {
      if (Math.abs(b.h.target - h) > 0.15) trails.push({ x: b.ax.x, z: b.az.x, y0: b.h.x, y1: h, t: 0, color: b.color });
      b.h.to(h);
      b.r.to(r);
      b.glow.to(g);
      b.tick = 1;
    }
    wake();
  }

  function setAgents(list) {
    const sorted = list.slice().sort((a, b) => Date.parse(a.listedAt || 0) - Date.parse(b.listedAt || 0));
    const changedScale = rescale(sorted.map((a) => a.alphaPct));
    const n = sorted.length;
    sorted.forEach((a, i) => {
      let b = byName.get(a.name);
      const angle = (3 * Math.PI) / 4 - (i * 2 * Math.PI) / Math.max(n, 1);
      const fresh = !b;
      if (fresh) {
        b = makeBody(a);
        bodies.push(b);
        byName.set(a.name, b);
      }
      b.angle = angle;
      const tx = Math.cos(angle) * RING_R;
      const tz = Math.sin(angle) * RING_R;
      if (fresh || reduced) {
        b.ax.snap(tx);
        b.az.snap(tz);
      } else {
        b.ax.to(tx);
        b.az.to(tz);
      }
      apply(b, a, { instant: fresh || changedScale });
      if (fresh) {
        if (reduced) b.appear.snap(1);
        else b.appear.to(1);
      }
    });
    for (const b of bodies.slice()) if (!sorted.find((a) => a.name === b.name)) removeBody(b);
    clearDirty = true;
    fit();
    // The first view opens on a clear angle, so no two bodies start out overlapping.
    if (!placed && bodies.length > 1) {
      placed = true;
      computeClear();
      const k = clear ? nearestClear(yawIdx(view.yaw)) : 0;
      if (k) view.yaw += (k * 2 * Math.PI) / ARC_N;
    }
    wake();
  }

  function update(name, values, opts = {}) {
    const b = byName.get(name);
    if (!b) return;
    const alphas = bodies.map((x) => (x === b ? values.alphaPct ?? x.data.alphaPct : x.data.alphaPct));
    if (rescale(alphas)) {
      for (const x of bodies) if (x !== b) apply(x, {}, { instant: false });
      fit();
    }
    apply(b, values, opts);
  }

  // Camera.
  function placeCamera() {
    const cp = Math.cos(view.pitch);
    camera.position.set(target.x + Math.sin(view.yaw) * cp * view.dist, target.y + Math.sin(view.pitch) * view.dist, target.z + Math.cos(view.yaw) * cp * view.dist);
    camera.lookAt(target);
    camera.updateMatrixWorld();
    camRight.set(1, 0, 0).applyQuaternion(camera.quaternion);
    camUp.set(0, 1, 0).applyQuaternion(camera.quaternion);
    toCam.set(0, 0, 1).applyQuaternion(camera.quaternion);
  }

  function extent() {
    let lo = 0;
    let hi = 40;
    for (const b of bodies) {
      const r = b.r.target * SHELL;
      hi = Math.max(hi, b.h.target + r);
      lo = Math.min(lo, b.h.target - r);
    }
    return { lo, hi };
  }

  function bbox(pts) {
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    for (let i = 0; i < pts.length; i += 3) {
      tmp.set(pts[i], pts[i + 1], pts[i + 2]).project(camera);
      const x = (tmp.x + 1) * 0.5 * W;
      const y = (1 - tmp.y) * 0.5 * H;
      x0 = Math.min(x0, x);
      x1 = Math.max(x1, x);
      y0 = Math.min(y0, y);
      y1 = Math.max(y1, y);
    }
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  }

  let fitKey = "";
  function fit() {
    hud = getObstacles?.() || hud;
    const free = { x: 0, y: hud.top, w: W, h: Math.max(90, H - hud.top - hud.bottom) };
    const { lo, hi } = extent();
    target.set(0, (hi + lo) * 0.36, 0);
    const pts = [];
    for (let i = 0; i < 32; i++) {
      const a = (i / 32) * Math.PI * 2;
      const c = Math.cos(a);
      const s = Math.sin(a);
      pts.push(c * 232, 0, s * 232);
      const rr = RING_R + R_UNIT * SHELL;
      pts.push(c * rr, hi, s * rr, c * rr, lo, s * rr);
    }
    camera.aspect = W / H;
    camera.clearViewOffset();
    let d = 900;
    const fillW = W < 560 ? 0.84 : 0.8;
    const fillH = W < 560 ? 0.8 : 0.9;
    for (let k = 0; k < 4; k++) {
      view.dist = d;
      placeCamera();
      const bb = bbox(pts);
      d *= Math.max(bb.w / (free.w * fillW), bb.h / (free.h * fillH));
    }
    view.dist = d;
    placeCamera();
    const bb = bbox(pts);
    // Centred in the free area; a narrow field sits a little high, leaving room below for a docked callout.
    const cy = free.y + free.h * (W < 560 ? 0.46 : 0.5);
    camera.setViewOffset(W, H, bb.x + bb.w / 2 - (free.x + free.w / 2), bb.y + bb.h / 2 - cy, W, H);
    fitKey = W + "x" + H + ":" + hud.top + ":" + hud.bottom;
    clearDirty = true;
    wake();
  }

  // The idle drift keeps every two bodies apart on screen by their two shells plus GAP_PX. clear[i] says whether
  // the camera at angle i (ARC_N steps a turn) does that; the drift sweeps back and forth inside the clear arc
  // it is in, turning before the arc's edge, and from a view a drag left crowded it heads for the nearest clear
  // angle. Where no angle keeps the gap, the least crowded angles count as clear.
  const ARC_N = 360;
  const GAP_PX = 16;
  const TURN = 4;
  let clear = null;
  let clearDirty = true;
  let clearPitch = 0;
  let driftDir = 1;
  let placed = false;
  const wrapIdx = (i) => ((i % ARC_N) + ARC_N) % ARC_N;
  const yawIdx = (yaw) => wrapIdx(Math.round((yaw / (2 * Math.PI)) * ARC_N));
  function computeClear() {
    clearDirty = false;
    clearPitch = view.pitch;
    const list = bodies.filter((b) => b.appear.target > 0);
    if (list.length < 2) {
      clear = null;
      return;
    }
    const keep = view.yaw;
    const raw = new Float32Array(ARC_N);
    const pts = list.map(() => ({ x: 0, y: 0, r: 0 }));
    for (let i = 0; i < ARC_N; i++) {
      view.yaw = (i / ARC_N) * 2 * Math.PI;
      placeCamera();
      list.forEach((b, k) => {
        tmp.set(b.ax.target, b.h.target, b.az.target).project(camera);
        const x = (tmp.x + 1) * 0.5 * W;
        const y = (1 - tmp.y) * 0.5 * H;
        tmp2.set(b.ax.target, b.h.target, b.az.target).addScaledVector(camRight, b.r.target * SHELL).project(camera);
        pts[k].x = x;
        pts[k].y = y;
        pts[k].r = Math.hypot((tmp2.x + 1) * 0.5 * W - x, (1 - tmp2.y) * 0.5 * H - y);
      });
      let m = Infinity;
      for (let a = 0; a < pts.length; a++) for (let c = a + 1; c < pts.length; c++) m = Math.min(m, Math.hypot(pts[a].x - pts[c].x, pts[a].y - pts[c].y) - pts[a].r - pts[c].r - GAP_PX);
      raw[i] = m;
    }
    view.yaw = keep;
    placeCamera();
    let best = -Infinity;
    for (const m of raw) best = Math.max(best, m);
    const floor = Math.min(0, best - 4);
    // An angle counts only when its neighbours do too, so the sweep never grazes the edge between samples.
    clear = new Uint8Array(ARC_N);
    for (let i = 0; i < ARC_N; i++) clear[i] = raw[wrapIdx(i - 1)] >= floor && raw[i] >= floor && raw[wrapIdx(i + 1)] >= floor ? 1 : 0;
  }
  // Signed steps from angle i to the nearest clear angle (0 when i is clear, null when none is).
  function nearestClear(i) {
    if (clear[i]) return 0;
    for (let k = 1; k <= ARC_N / 2; k++) {
      if (clear[wrapIdx(i + k)]) return k;
      if (clear[wrapIdx(i - k)]) return -k;
    }
    return null;
  }
  // The drift's speed and direction for this frame, in units of DRIFT (positive lowers the yaw).
  function driftTarget() {
    if (clearDirty || Math.abs(view.pitch - clearPitch) > 0.01) computeClear();
    if (!clear) return driftDir;
    const i = yawIdx(view.yaw);
    if (!clear[i]) {
      const k = nearestClear(i);
      if (!k) return 0;
      driftDir = k > 0 ? -1 : 1;
      return driftDir * 2;
    }
    const step = driftDir > 0 ? -1 : 1;
    let ahead = 0;
    while (ahead < ARC_N && clear[wrapIdx(i + step * (ahead + 1))]) ahead++;
    if (ahead >= ARC_N) return driftDir;
    let behind = 0;
    while (behind < ARC_N && clear[wrapIdx(i - step * (behind + 1))]) behind++;
    if (ahead + behind < TURN * 2) return 0;
    if (ahead <= TURN) driftDir = -driftDir;
    return driftDir;
  }

  function resize() {
    const r = field.getBoundingClientRect();
    W = Math.max(1, r.width);
    H = Math.max(1, r.height);
    if (!userPitched) view.pitch = W < 560 ? NARROW_PITCH : WIDE_PITCH;
    const d = dpr();
    if (gl) {
      gl.setPixelRatio(d);
      gl.setSize(W, H, false);
      res.set(W * d, H * d);
      lines.material.uniforms.uDpr.value = d;
      pointsMesh.material.uniforms.uSize.value = 7 * d;
    } else if (ctx) {
      canvas.width = Math.round(W * d);
      canvas.height = Math.round(H * d);
    }
    fit();
  }

  // Interaction: drag to orbit with spring inertia; tap or click a body to open it.
  let drag = null;
  let suppressClick = 0;
  let hovered = null;
  let paused = false;

  // A drag (or an arrow key) holds the drift and the replay; they resume RESUME_MS after it lets go. Hovering
  // holds nothing, so the field keeps playing under a resting pointer.
  let interacting = false;
  let resumeTimer = 0;
  function interact(on) {
    clearTimeout(resumeTimer);
    if (on) {
      if (!interacting) {
        interacting = true;
        onHold?.(true);
      }
      return;
    }
    resumeTimer = setTimeout(() => {
      interacting = false;
      onHold?.(false);
      wake();
    }, RESUME_MS);
  }

  function pickAt(clientX, clientY) {
    const rect = field.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    let best = null;
    for (const b of bodies) {
      const s = b.screen;
      if (!s.ok) continue;
      const hit = Math.max(s.rs + 4, 22);
      if (Math.hypot(x - s.x, y - s.y) <= hit && (!best || s.z < best.screen.z)) best = b;
    }
    return best;
  }

  function setHover(b) {
    if (hovered === b) return;
    if (hovered) {
      hovered.hover.to(0);
      hovered.tag.el.classList.remove("is-hover");
    }
    hovered = b;
    if (b) {
      b.hover.to(1);
      b.tag.el.classList.add("is-hover");
    }
    canvas.style.cursor = b ? "pointer" : "";
    wake();
  }

  canvas.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || drag) return;
    drag = { id: e.pointerId, type: e.pointerType, sx: e.clientX, sy: e.clientY, lx: e.clientX, ly: e.clientY, active: false, samples: [{ t: e.timeStamp, x: e.clientX }], rawPitch: view.pitch };
    view.yawVel = 0;
    view.pitchBack = null;
  });
  canvas.addEventListener("pointermove", (e) => {
    if (!drag || e.pointerId !== drag.id) {
      if (e.pointerType === "mouse" && !drag) setHover(pickAt(e.clientX, e.clientY));
      return;
    }
    if (!drag.active) {
      const dx = e.clientX - drag.sx;
      const dy = e.clientY - drag.sy;
      if (Math.hypot(dx, dy) < (drag.type === "mouse" ? 3 : 10)) return;
      if (drag.type !== "mouse" && Math.abs(dy) > Math.abs(dx)) {
        drag = null;
        return;
      }
      drag.active = true;
      drag.lx = e.clientX;
      drag.ly = e.clientY;
      try {
        canvas.setPointerCapture(e.pointerId);
      } catch {}
      field.classList.add("is-dragging");
      interact(true);
      setHover(null);
      getSelection()?.removeAllRanges();
    }
    const dx = e.clientX - drag.lx;
    const dy = e.clientY - drag.ly;
    drag.lx = e.clientX;
    drag.ly = e.clientY;
    const k = (Math.PI * 1.15) / Math.max(360, W);
    view.yaw -= dx * k;
    if (drag.type !== "touch") {
      userPitched = true;
      drag.rawPitch += dy * k * 0.75;
      const p = drag.rawPitch;
      view.pitch = p > PITCH_MAX ? PITCH_MAX + rubber(p - PITCH_MAX, 0.5) : p < PITCH_MIN ? PITCH_MIN - rubber(PITCH_MIN - p, 0.5) : p;
    }
    drag.samples.push({ t: e.timeStamp, x: e.clientX });
    while (drag.samples.length > 2 && e.timeStamp - drag.samples[0].t > 120) drag.samples.shift();
    wake();
  });
  const endDrag = (e, cancelled) => {
    if (!drag || e.pointerId !== drag.id) return;
    const d = drag;
    drag = null;
    field.classList.remove("is-dragging");
    if (d.active) {
      interact(false);
      suppressClick = performance.now() + 300;
      if (!cancelled && !reduced) {
        const s = d.samples;
        const last = s[s.length - 1];
        const first = s.find((q) => last.t - q.t <= 100) || s[0];
        const still = e.timeStamp - last.t > 90;
        const dt = (last.t - first.t) / 1000;
        const vx = dt > 0.008 && !still ? (last.x - first.x) / dt : 0;
        const k = (Math.PI * 1.15) / Math.max(360, W);
        view.yawVel = clamp(-vx * k, -4.5, 4.5);
      }
      if (view.pitch < PITCH_MIN || view.pitch > PITCH_MAX) {
        if (reduced) view.pitch = clamp(view.pitch, PITCH_MIN, PITCH_MAX);
        else view.pitchBack = new Spring(view.pitch, 0.32, 0, 1e-4).to(clamp(view.pitch, PITCH_MIN, PITCH_MAX));
      }
    } else if (!cancelled) {
      const b = pickAt(e.clientX, e.clientY);
      if (b) onPick?.(b.name, { source: "body" });
    }
    wake();
  };
  canvas.addEventListener("pointerup", (e) => endDrag(e, false));
  canvas.addEventListener("pointercancel", (e) => endDrag(e, true));
  canvas.addEventListener("lostpointercapture", (e) => endDrag(e, true));
  canvas.addEventListener("pointerleave", (e) => e.pointerType === "mouse" && !drag && setHover(null));
  canvas.addEventListener("dragstart", (e) => e.preventDefault());

  // The keyboard turns the view as a drag does: left and right orbit, up and down tilt, and the drift and the
  // replay resume RESUME_MS after the last key.
  const KEYS = { ArrowLeft: [1, 0], ArrowRight: [-1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] };
  canvas.addEventListener("keydown", (e) => {
    const k = KEYS[e.key];
    if (!k || e.altKey || e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    interact(true);
    view.yawVel = 0;
    view.yaw += k[0] * 0.12;
    if (k[1]) {
      userPitched = true;
      view.pitchBack = null;
      view.pitch = clamp(view.pitch + k[1] * 0.08, PITCH_MIN, PITCH_MAX);
    }
    interact(false);
    wake();
  });

  // Effects: each writes plain numbers into a body; the renderer reads them.
  function addFx(fx) {
    fx.t = 0;
    effects.add(fx);
    wake();
    return fx;
  }
  function stopFx(owner) {
    for (const fx of effects) if (fx.owner === owner) {
      fx.end?.();
      effects.delete(fx);
    }
  }

  function fill(name, { notionalUsd, autoLimitUsd } = {}) {
    const b = byName.get(name);
    if (!b) return;
    stopFx(b.name + ":fill");
    const lim = Number(autoLimitUsd) || Number(notionalUsd) || 1;
    const reach = clamp((Number(notionalUsd) || lim) / lim, 0.1, 1.6);
    const maxR = b.r.target * SHELL * (1.7 + 2.4 * reach);
    const main = { r: 0, a: 0, max: maxR, color: P.lime, w: 0.022 };
    const echo = { r: 0, a: 0, max: maxR, color: P.lime, w: 0.014 };
    b.rings.push(main, echo);
    addFx({
      owner: b.name + ":fill",
      until: 1.5,
      windows: [[0, 0.15], [1.3, 1.5]],
      update(t) {
        b.pulseColor = P.lime;
        if (reduced) {
          main.r = 0.78;
          main.a = env(t, 0.15, 1.15, 0.2) * 0.85;
          b.pulse = env(t, 0.15, 1.15, 0.2) * 0.6;
          return t < 1.5;
        }
        const s = (b.r.x * SHELL) / maxR;
        const p1 = clamp(t / 1.7, 0, 1);
        const p2 = clamp((t - 0.24) / 1.7, 0, 1);
        main.r = lerp(s, 1, ease.outCubic(p1));
        main.a = p1 >= 1 ? 0 : Math.pow(1 - p1, 1.25) * Math.min(1, t / 0.06);
        echo.r = lerp(s, 1, ease.outCubic(p2));
        echo.a = p2 <= 0 || p2 >= 1 ? 0 : Math.pow(1 - p2, 1.6) * 0.45;
        b.pulse = (t < 0.07 ? t / 0.07 : Math.max(0, 1 - (t - 0.07) / 0.6)) * 0.85;
        return t < 1.95;
      },
      end() {
        b.rings = b.rings.filter((r) => r !== main && r !== echo);
        b.pulse = 0;
      },
    });
  }

  // A refused trade: the packet runs out from the body to its charter shell (T_IMPACT), strikes it, lights
  // the shell red from the impact point, throws a red ring off it and falls back. The beat holds REFUSE_S in
  // all, with the treasury's reason and revert code shown beside the body from the impact on (onImpact).
  function refuse(name, { notionalUsd, autoLimitUsd, onImpact } = {}) {
    const b = byName.get(name);
    if (!b) return;
    stopFx(b.name + ":refuse");
    placeCamera();
    const dir = new THREE.Vector3().copy(camRight).multiplyScalar(0.62).addScaledVector(camUp, 0.5).addScaledVector(toCam, 0.6).normalize();
    b.hitDir.copy(dir);
    const ratio = (Number(notionalUsd) || 1) / (Number(autoLimitUsd) || Number(notionalUsd) || 1);
    const beadR = b.r.target * clamp(0.16 + 0.08 * Math.sqrt(Math.min(ratio, 2.5)), 0.16, 0.3);
    const bead = { pos: new THREE.Vector3(), a: 0, red: 0, r: beadR };
    const horiz = new THREE.Vector3(dir.x, 0, dir.z).normalize();
    const shock = { r: 0, a: 0, max: b.r.target * SHELL * 2.4, color: P.red, w: 0.03 };
    const T = T_IMPACT;
    let struck = false;
    if (!reduced) {
      b.bead = bead;
      b.rings.push(shock);
    }
    addFx({
      owner: b.name + ":refuse",
      until: REFUSE_S,
      windows: [[T, T + 0.15], [REFUSE_S - 0.2, REFUSE_S]],
      update(t) {
        if (!struck && t >= T) {
          struck = true;
          onImpact?.();
        }
        b.flashColor = P.red;
        if (reduced) {
          b.hit = t < T ? 0 : env(t - T, 0.15, REFUSE_S - T - 0.35, 0.2);
          b.hitT = 0.2;
          b.flash = b.hit * 0.5;
          return t < REFUSE_S;
        }
        const R = b.r.x * SHELL - beadR * 0.6;
        let dist;
        if (t < T) {
          const p = t / T;
          dist = lerp(b.r.x * 0.35, R, p * p);
          bead.a = Math.min(1, t / 0.12);
          bead.red = 0;
        } else {
          const p = clamp((t - T) / 1.1, 0, 1);
          dist = R * Math.pow(1 - p, 2) * (1 + 0.18 * Math.sin(p * Math.PI));
          bead.red = Math.min(1, (t - T) / 0.06);
          bead.a = p < 0.62 ? 1 : Math.max(0, 1 - (p - 0.62) / 0.3);
        }
        bead.pos.set(b.x, b.h.x, b.z).addScaledVector(dir, dist);
        if (t >= T) {
          const k = t - T;
          const q = k / (REFUSE_S - T);
          b.hit = q < 0.04 ? q / 0.04 : q < 0.45 ? 1 : Math.max(0, 1 - (q - 0.45) / 0.55);
          b.hitT = clamp(k / 1.6, 0, 1);
          b.flash = env(k, 0.08, 0.35, 0.7) * 0.7;
          b.recoil.copy(horiz).multiplyScalar(-Math.exp(-k * 7.5) * Math.sin(k * 24) * 3.4);
          const sp = clamp(k / 1.2, 0, 1);
          shock.r = lerp((b.r.x * SHELL) / shock.max, 1, ease.outCubic(sp));
          shock.a = sp >= 1 ? 0 : Math.pow(1 - sp, 1.4) * Math.min(1, k / 0.05) * 0.9;
        }
        return t < REFUSE_S;
      },
      end() {
        b.bead = null;
        b.hit = 0;
        b.hitT = 0;
        b.flash = 0;
        b.recoil.set(0, 0, 0);
        b.rings = b.rings.filter((r) => r !== shock);
      },
    });
  }

  // A delisting, as a run of beats in the order they happened on chain, each BEAT_S long:
  //   halt       the pool halts: the shell turns red and stays red;
  //   liquidate  the guardian sells the treasury: a ring closes in on the body;
  //   pay        holders redeem: streams run from the body to their holder nodes, sized by what they were paid,
  //              and the body's remaining mass drains by the same share;
  //   replace    the name is removed: an arc runs to the replacement.
  // beats: [{ kind, from, to, share }], where a pay beat's holders are from..to-1 and share is its part of the pot.
  function delist(name, { beats = [], replacement, holders = 0, onPhase } = {}) {
    const b = byName.get(name);
    if (!b) return;
    stopFx("delist");
    const rb = replacement ? byName.get(replacement) : null;
    const at = beats.map((_, i) => DELIST_LEAD + i * BEAT_S);
    const settle = DELIST_LEAD + beats.length * BEAT_S;
    const end = settle + 0.8;
    const n = clamp(Number(holders) || 0, 0, holderMeshes.length);
    const out = Math.atan2(b.az.target, b.ax.target);
    const hs = [];
    for (let k = 0; k < n; k++) {
      const a = out + (k - (n - 1) / 2) * (n > 1 ? 1.6 / (n - 1) : 0);
      hs.push({ pos: new THREE.Vector3(b.ax.target + Math.cos(a) * 96, 4, b.az.target + Math.sin(a) * 84), a: 0, s: 0, line: 0, at: Infinity });
    }
    // Each pay beat sends particles to its holders, in proportion to its share of the pot.
    const pays = beats.map((x, i) => ({ ...x, i })).filter((x) => x.kind === "pay" && x.to > x.from);
    const parts = [];
    let massAfter = 1;
    const drains = [];
    for (const pay of pays) {
      const share = clamp(Number(pay.share) || 0, 0, 1);
      const before = massAfter;
      massAfter = Math.max(0, massAfter - share);
      drains.push({ at: at[pay.i], from: before, to: massAfter });
      const count = Math.max(12, Math.round(share * MAX_PARTS));
      for (let j = 0; j < count; j++) {
        const k = Math.min(n - 1, pay.from + (j % (pay.to - pay.from)));
        if (k < 0) break;
        const seed = pay.i * 977 + j;
        parts.push({ k, delay: at[pay.i] + (j / count) * 1.1 + hash(seed) * 0.12, travel: 0.95 + hash(seed + 7) * 0.3, jitter: new THREE.Vector3(hash(seed * 3) - 0.5, hash(seed * 5) - 0.5, hash(seed * 7) - 0.5).multiplyScalar(1.4), pos: new THREE.Vector3(), a: 0 });
      }
      for (let k = pay.from; k < Math.min(pay.to, n); k++) hs[k].at = at[pay.i];
    }
    const arrive = hs.map((h, k) => {
      const mine = parts.filter((p) => p.k === k);
      return mine.length ? Math.min(...mine.map((p) => p.delay + p.travel)) : h.at;
    });
    const atOf = (kind) => {
      const i = beats.findIndex((x) => x.kind === kind);
      return i < 0 ? Infinity : at[i];
    };
    const T = { halt: atOf("halt"), liquidate: atOf("liquidate"), replace: atOf("replace") };
    const implode = { r: 1, a: 0, max: b.r.target * SHELL * 2.6, color: P.ink, w: 0.02 };
    b.rings.push(implode);
    flow = { body: b, holders: hs, parts, arc: rb && T.replace < Infinity ? { from: b, to: rb, p: 0, a: 0 } : null, fade: 1 };
    let beat = 0;
    const windows = [[0, 0.2], [settle, settle + 0.2]];
    for (const t of at) windows.push([t, t + 0.2]);
    if (T.halt < Infinity) windows.push([T.halt + 0.45, T.halt + 0.65]);
    const fx = {
      owner: "delist",
      until: end,
      windows,
      update(t) {
        while (beat < beats.length && t >= at[beat]) {
          onPhase?.(beats[beat].kind, beat);
          beat++;
        }
        if (beat === beats.length && t >= settle) {
          beat++;
          onPhase?.("settle", beats.length);
        }
        const fade = 1 - clamp((t - settle) / (reduced ? 0.2 : 0.7), 0, 1);
        flow.fade = fade;
        // The remaining mass: whole until the first payout, then down by each payout's share.
        let mass = 1;
        for (const d of drains) {
          const p = (t - d.at) / (reduced ? 1e-6 : 1.8);
          if (p <= 0) break;
          mass = p >= 1 ? d.to : lerp(d.from, d.to, ease.inOutCubic(p));
        }
        b.mass.snap(mass);
        b.massFade = reduced ? 1 : clamp(t / 0.2, 0, 1);
        const th = t - T.halt;
        if (!(th > 0)) b.halt = 0;
        else if (reduced) b.halt = (th < 0.15 ? th / 0.15 : th < 0.45 ? 1 : 1 - 0.7 * clamp((th - 0.45) / 0.2, 0, 1)) * fade;
        else b.halt = (th < 0.15 ? th / 0.15 : Math.max(0.3, 1 - ((th - 0.15) / 1.6) * 0.7)) * fade;
        b.flash = th > 0 ? (reduced ? env(th, 0.08, 0.37, 0.2) : env(th, 0.08, 0.3, 0.9)) * 0.8 : 0;
        b.flashColor = P.red;
        b.footRing = th > 0 ? (reduced ? env(th, 0.1, 0.35, 0.2) : env(th, 0.1, 0.6, 1.2)) : 0;
        const tl = t - T.liquidate;
        if (tl > 0 && tl < 1.8 && !reduced) {
          const p = tl / 1.8;
          implode.r = lerp(1, (b.r.x * SHELL) / implode.max, ease.inOutCubic(p));
          implode.a = Math.sin(p * Math.PI) * 0.8;
          b.pulse = env(tl - 1.5, 0.08, 0.1, 0.5) * 0.6;
          b.pulseColor = P.ink;
        } else if (reduced && tl > 0) {
          implode.r = 0.55;
          implode.a = env(tl, 0.15, BEAT_S - 0.15, 0.2) * 0.6;
        } else implode.a = 0;
        for (const p of parts) {
          const q = (t - p.delay) / p.travel;
          if (reduced || q <= 0 || q >= 1) {
            p.a = 0;
            continue;
          }
          const h = hs[p.k];
          const start = tmp.set(b.x, b.h.x, b.z).addScaledVector(p.jitter, b.r.x * 0.5);
          const e = ease.inOutCubic(q);
          const cx = (start.x + h.pos.x) / 2;
          const cz = (start.z + h.pos.z) / 2;
          const cy = Math.max(start.y, h.pos.y) + 34;
          const u = 1 - e;
          p.pos.set(u * u * start.x + 2 * u * e * cx + e * e * h.pos.x, u * u * start.y + 2 * u * e * cy + e * e * h.pos.y, u * u * start.z + 2 * u * e * cz + e * e * h.pos.z);
          p.a = Math.min(1, q / 0.12) * (q > 0.86 ? (1 - q) / 0.14 : 1);
        }
        // A holder's node lights as its first particles land; its stream stays drawn, fainter, once paid.
        hs.forEach((h, k) => {
          if (reduced) {
            h.a = t > h.at ? clamp((t - h.at) / 0.2, 0, 1) * fade : 0;
            h.line = h.a * 0.8;
            h.s = 1;
            return;
          }
          h.a = clamp((t - arrive[k] + 0.15) / 0.25, 0, 1) * fade;
          h.s = 0.55 + 0.45 * ease.outCubic(clamp((t - arrive[k] + 0.15) / 0.45, 0, 1));
          const tf = t - h.at;
          h.line = tf <= 0 ? 0 : (tf < 0.3 ? tf / 0.3 : tf < 1.6 ? 1 : Math.max(0.45, 1 - (tf - 1.6) / 0.6)) * fade;
        });
        if (flow.arc) {
          const tr = t - T.replace;
          flow.arc.p = reduced ? (tr > 0 ? 1 : 0) : ease.outCubic(clamp(tr / 1.2, 0, 1));
          flow.arc.a = (reduced ? clamp(tr / 0.2, 0, 1) : clamp(tr / 0.15, 0, 1)) * fade;
          if (reduced ? tr > 0 && tr < 1 : tr > 1.0 && tr < 2.2) {
            rb.pulse = (reduced ? env(tr, 0.08, 0.1, 0.2) : env(tr - 1.0, 0.08, 0.15, 0.6)) * 0.75;
            rb.pulseColor = rb.color;
          }
        }
        return t < end;
      },
      end() {
        flow = null;
        b.halt = 0;
        b.flash = 0;
        b.footRing = 0;
        b.pulse = 0;
        b.mass.snap(0);
        b.massFade = 1;
        b.rings = b.rings.filter((r) => r !== implode);
        if (rb) rb.pulse = 0;
      },
    };
    addFx(fx);
  }

  function clearEffects() {
    for (const fx of effects) fx.end?.();
    effects.clear();
    wake();
  }

  // Callouts: reasons, revert codes and payouts anchored next to the body they belong to.
  const callouts = new Map();
  function callout(id, { anchor, html, tone = "red" }) {
    let c = callouts.get(id);
    if (!c) {
      const el = document.createElement("div");
      el.className = "field-callout";
      el.innerHTML = '<div class="fc-inner"></div>';
      labelLayer.appendChild(el);
      c = { id, el, inner: el.firstChild, w: 0, h: 0, prev: -1, ox: new Spring(0, 0.38, 0, 0.05), oy: new Spring(0, 0.38, 0, 0.05), lx: -1e4, ly: -1e4, placed: false, line: makeLine() };
      el.__orbit = c;
      ro.observe(el);
      callouts.set(id, c);
    }
    c.el.className = "field-callout tone-" + tone + (c.placed ? " is-in" : "");
    c.inner.innerHTML = html;
    c.anchor = anchor;
    wake();
    return c.el;
  }
  const calloutEl = (id) => callouts.get(id)?.el || null;
  function uncallout(id) {
    const c = callouts.get(id);
    if (!c) return;
    callouts.delete(id);
    c.el.classList.remove("is-in");
    c.line.style.opacity = "0";
    setTimeout(() => {
      ro.unobserve(c.el);
      c.el.remove();
      c.line.remove();
    }, 220);
  }
  function anchorOf(c) {
    const a = c.anchor || {};
    if (a.body) {
      const b = byName.get(a.body);
      return b && b.screen.ok ? { x: b.screen.x, y: b.screen.y, rs: b.screen.rs } : null;
    }
    if (a.holders && flow) {
      let x = 0;
      let y = 0;
      let k = 0;
      for (const h of flow.holders) {
        tmp.copy(h.pos).project(camera);
        x += (tmp.x + 1) * 0.5 * W;
        y += (1 - tmp.y) * 0.5 * H;
        k++;
      }
      return k ? { x: x / k, y: y / k, rs: 14 } : null;
    }
    return null;
  }

  // Per-frame simulation. Motion advances by the frame's time, capped so a stalled frame never jumps; under
  // reduced motion the replay's beats keep wall-clock time instead, since nothing moves between them.
  function step(dt, elapsed = dt) {
    const beatDt = reduced ? elapsed : dt;
    let busy = false;
    if (view.pitchBack) {
      view.pitchBack.step(dt);
      view.pitch = view.pitchBack.x;
      if (view.pitchBack.idle) view.pitchBack = null;
      busy = true;
    }
    if (!drag && view.yawVel !== 0) {
      view.yaw += view.yawVel * dt;
      view.yawVel *= Math.exp(-dt / 0.45);
      if (Math.abs(view.yawVel) < 0.003) view.yawVel = 0;
      busy = true;
    }
    const wantDrift = !reduced && !drag && !interacting && !paused && Math.abs(view.yawVel) < 0.05;
    view.drift.to(wantDrift ? driftTarget() : 0);
    if (view.drift.step(dt)) busy = true;
    view.yaw -= DRIFT * view.drift.x * dt;
    if (view.drift.x !== 0) busy = true;
    placeCamera();

    for (const b of bodies) {
      for (const s of [b.ax, b.az, b.h, b.r, b.glow, b.appear, b.mass, b.hover]) if (s.step(dt)) busy = true;
      if (b.tick > 0) {
        b.tick = Math.max(0, b.tick - dt / (reduced ? 0.35 : 0.8));
        busy = true;
      }
      b.x = b.ax.x + b.recoil.x;
      b.z = b.az.x + b.recoil.z;
    }
    let hold = Infinity;
    const holdTill = (t, until) => {
      if (until > t) hold = Math.min(hold, until - t);
      else busy = true;
    };
    for (const fx of effects) {
      fx.t += beatDt;
      if (fx.update(fx.t, dt) === false) {
        fx.end?.();
        effects.delete(fx);
        busy = true;
      } else holdTill(fx.t, quietUntil(fx));
    }
    const life = reduced ? TRAIL_LIFE_REDUCED : TRAIL_LIFE;
    for (let i = trails.length - 1; i >= 0; i--) {
      const tr = trails[i];
      tr.t += beatDt;
      if (tr.t > life) {
        trails.splice(i, 1);
        busy = true;
      } else holdTill(tr.t, reduced ? life - 0.2 : tr.t);
    }
    holdFor = hold === Infinity ? 0 : hold;
    for (const b of bodies) project(b);
    return busy;
  }

  // Under reduced motion an effect changes only inside its short windows (fades of 200 ms or less) and
  // holds still between them, so the loop can sleep until the next window instead of redrawing a still frame.
  function quietUntil(fx) {
    if (!reduced || !fx.windows) return fx.t;
    let next = fx.until ?? fx.t;
    for (const [s, e] of fx.windows) {
      if (fx.t >= s && fx.t < e) return fx.t;
      if (s > fx.t && s < next) next = s;
    }
    return next;
  }

  function project(b) {
    tmp.set(b.x, b.h.x, b.z).project(camera);
    const s = b.screen;
    s.ok = tmp.z > -1 && tmp.z < 1;
    s.x = (tmp.x + 1) * 0.5 * W;
    s.y = (1 - tmp.y) * 0.5 * H;
    s.z = tmp.z;
    tmp2.set(b.x, b.h.x, b.z).addScaledVector(camRight, b.r.x).project(camera);
    s.r = Math.hypot((tmp2.x + 1) * 0.5 * W - s.x, (1 - tmp2.y) * 0.5 * H - s.y);
    s.rs = s.r * SHELL;
  }

  // Labels: solve, then move by transform. Returns true while anything is still gliding.
  function layout(dt) {
    let moving = false;
    const items = [];
    const owners = [];
    const anchors = [];
    for (const c of callouts.values()) {
      const an = anchorOf(c);
      if (!an || !c.w) continue;
      // On a narrow field a callout may also dock along the field's bottom or top edge, on a leader.
      const docks = W < 560 ? [8, (W - c.w) / 2, W - 8 - c.w].flatMap((x) => [{ x, y: H - 8 - c.h, pref: 14 }, { x, y: hud.top + 2, pref: 16 }]) : null;
      items.push({ id: c.id, cx: an.x, cy: an.y, rs: an.rs, w: c.w, h: c.h, prev: c.prev, dirs: CALLOUT_DIRS, gap: 10, farGap: 40, docks });
      owners.push(c);
      anchors.push(an);
    }
    for (const b of bodies) {
      const t = b.tag;
      if (!b.screen.ok || !t.w) continue;
      items.push({ id: b.name, cx: b.screen.x, cy: b.screen.y, rs: b.screen.rs, w: t.w, h: t.h, prev: t.prev, dirs: BODY_DIRS });
      owners.push(t);
      anchors.push({ x: b.screen.x, y: b.screen.y, rs: b.screen.rs });
    }
    const obstacles = hud.rects.map((r) => ({ kind: "rect", x: r.x - 4, y: r.y - 4, w: r.w + 8, h: r.h + 8 }));
    for (const b of bodies) if (b.screen.ok) obstacles.push({ kind: "disc", x: b.screen.x, y: b.screen.y, r: b.screen.rs + 2 });
    // Drop lines from each body to the plane: nothing is laid over them.
    for (const b of bodies) {
      const y = b.h.x;
      const rs = b.r.x * SHELL;
      if (!b.screen.ok || Math.abs(y) <= rs) continue;
      tmp.set(b.x, y - Math.sign(y) * rs, b.z).project(camera);
      const ax = (tmp.x + 1) * 0.5 * W;
      const ay = (1 - tmp.y) * 0.5 * H;
      tmp.set(b.x, 0, b.z).project(camera);
      const bx = (tmp.x + 1) * 0.5 * W;
      const by = (1 - tmp.y) * 0.5 * H;
      obstacles.push({ kind: "rect", x: Math.min(ax, bx) - 3, y: Math.min(ay, by), w: Math.abs(ax - bx) + 6, h: Math.abs(ay - by) });
    }
    if (flow) {
      for (const h of flow.holders) {
        if (h.a <= 0) continue;
        tmp.copy(h.pos).project(camera);
        obstacles.push({ kind: "disc", x: (tmp.x + 1) * 0.5 * W, y: (1 - tmp.y) * 0.5 * H, r: 8 });
      }
    }
    const bounds = { x: 4, y: 4, w: W - 8, h: H - 8 };
    const picks = solveLabels(items, obstacles, bounds);
    const placed = [];
    const snapAll = reduced;
    picks.forEach((p, i) => {
      const o = owners[i];
      const an = anchors[i];
      const same = o.prev === p.k;
      o.prev = p.k;
      // Springs run in field space. A spot kept from the last frame is carried rigidly as its anchor moves; a
      // new spot glides in; a dock, or a spot slid inside the edge, holds still in the field as its anchor drifts.
      const tx = p.rect.x;
      const ty = p.rect.y;
      if (!o.placed || snapAll) {
        o.ox.snap(tx);
        o.oy.snap(ty);
      } else {
        if (same) {
          for (const [s, t] of [[o.ox, tx], [o.oy, ty]]) {
            if (s.idle) s.snap(t);
            else s.x += t - s.target;
          }
        }
        o.ox.to(tx);
        o.oy.to(ty);
        if (o.ox.step(dt) | o.oy.step(dt)) moving = true;
      }
      const x = Math.round(o.ox.x * 2) / 2;
      const y = Math.round(o.oy.x * 2) / 2;
      if (x !== o.lx || y !== o.ly) {
        o.el.style.transform = "translate3d(" + x + "px," + y + "px,0)";
        o.lx = x;
        o.ly = y;
      }
      placed.push({ x: p.rect.x, y: p.rect.y, w: p.rect.w, h: p.rect.h });
      // A far label hangs on a leader from the anchor's ring to the nearest point of its box.
      const ex = clamp(an.x, x, x + o.w);
      const ey = clamp(an.y, y, y + o.h);
      const len = Math.hypot(ex - an.x, ey - an.y);
      const far = p.far && len > an.rs + 6;
      if (far) {
        const sx = an.x + ((ex - an.x) / len) * (an.rs + 2);
        const sy = an.y + ((ey - an.y) / len) * (an.rs + 2);
        o.line.setAttribute("x1", sx.toFixed(1));
        o.line.setAttribute("y1", sy.toFixed(1));
        o.line.setAttribute("x2", ex.toFixed(1));
        o.line.setAttribute("y2", ey.toFixed(1));
      }
      if (far !== o.far) {
        o.far = far;
        o.line.style.opacity = far ? "1" : "0";
      }
      if (!o.placed) {
        o.placed = true;
        requestAnimationFrame(() => o.el.classList.add(o.inner ? "is-in" : "is-placed"));
      }
    });

    placeHorizon(placed, obstacles, bounds);
    return moving;
  }

  // The horizon tag lies on the plane's front edge as seen now, as Juice's does: front-left first, then
  // the next free spot along the edge. It keeps its spot while that stays clear, and hides if none is.
  function placeHorizon(placed, obstacles, bounds) {
    const t = horizonTag;
    let rect = null;
    if (t.w > 0) {
      const fl = Math.hypot(toCam.x, toCam.z) || 1;
      const rl = Math.hypot(camRight.x, camRight.z) || 1;
      const order = [horizonSpot, ...HORIZON_SPOTS.keys()].filter((v, i, list) => list.indexOf(v) === i);
      for (const k of order) {
        const a = HORIZON_SPOTS[k];
        const c = Math.cos(a);
        const s = Math.sin(a);
        tmp.set(((toCam.x / fl) * c + (camRight.x / rl) * s) * 200, 0, ((toCam.z / fl) * c + (camRight.z / rl) * s) * 200).project(camera);
        const sx = (tmp.x + 1) * 0.5 * W;
        const sy = (1 - tmp.y) * 0.5 * H;
        const r = { x: a < 0 ? sx : sx - t.w, y: sy - 6 - t.h, w: t.w, h: t.h };
        if (fixedFits(r, placed, obstacles, bounds)) {
          horizonSpot = k;
          rect = r;
          break;
        }
      }
    }
    const show = !!rect;
    if (show) {
      placed.push(rect);
      const rx = Math.round(rect.x * 2) / 2;
      const ry = Math.round(rect.y * 2) / 2;
      if (rx !== t.x || ry !== t.y) {
        t.el.style.transform = "translate3d(" + rx + "px," + ry + "px,0)";
        t.x = rx;
        t.y = ry;
      }
    }
    if (show !== t.shown) {
      t.shown = show;
      t.el.classList.toggle("is-shown", show);
    }
  }

  // Renderers.
  function syncGL() {
    for (const b of bodies) {
      const x = b.x;
      const y = b.h.x;
      const z = b.z;
      const ap = b.appear.x;
      const r = b.r.x * (0.94 + 0.06 * ap);
      b.core.position.set(x, y, z);
      b.core.scale.setScalar(r);
      const cu = b.core.material.uniforms;
      cu.uDim.value = b.closed ? 1 : 0;
      cu.uFlash.value = b.closed ? 0 : b.flash;
      cu.uOpacity.value = ap;
      const m = b.mass.x;
      b.massMesh.visible = b.closed && m > 0.002 && b.massFade > 0.002;
      if (b.massMesh.visible) {
        b.massMesh.position.set(x, y, z);
        b.massMesh.scale.setScalar(r * 1.015 * Math.sqrt(m));
        const mu = b.massMesh.material.uniforms;
        mu.uOpacity.value = b.massFade * ap;
        mu.uFlash.value = b.flash;
        mu.uFlashColor.value = b.flashColor;
      }
      b.shell.position.set(x, y, z);
      b.shell.scale.setScalar(r * SHELL);
      const su = b.shell.material.uniforms;
      su.uAlpha.value = ap * (0.9 + 0.1 * b.hover.x);
      su.uHit.value = b.hit;
      su.uHitT.value = b.hitT;
      su.uHitDir.value.copy(b.hitDir);
      su.uHalt.value = b.halt;
      su.uPulse.value = Math.max(b.pulse, b.tick * 0.4, b.hover.x * 0.28);
      su.uPulseColor.value = b.pulse > 0.001 ? b.pulseColor : b.color;
      // Juice's glow: globalAlpha 0.28 + 0.35 x glow. A delisted body keeps only the faint glow of its remaining mass.
      const glow = b.closed ? 0.06 + 0.3 * m * b.massFade : 0.28 + 0.35 * b.glow.x;
      b.halo.position.set(x, y, z);
      b.halo.quaternion.copy(camera.quaternion);
      b.halo.scale.setScalar(r * HALO_REACH);
      b.halo.material.uniforms.uIntensity.value = ap * glow + b.flash * 0.3 + b.pulse * 0.18 + b.hover.x * 0.06;
      b.foot.position.set(x, 0.5, z);
      b.foot.scale.setScalar(r * 1.95);
      const fu = b.foot.material.uniforms;
      fu.uIntensity.value = ap * 0.2 * (1 - Math.min(1, Math.abs(y) / 280)) * (b.closed ? 0.45 + 0.55 * m : 1);
      fu.uRing.value = b.footRing;
      b.ringMeshes.forEach((mesh, i) => {
        const ring = b.rings[i];
        mesh.visible = !!ring && ring.a > 0.002;
        if (!mesh.visible) return;
        mesh.position.set(x, y, z);
        mesh.scale.setScalar(ring.max);
        const u = mesh.material.uniforms;
        u.uR.value = ring.r;
        u.uAlpha.value = ring.a;
        u.uWidth.value = ring.w;
        u.uColor.value = ring.color;
        u.uTrail.value = ring.color === P.ink ? 0 : 0.22;
      });
      const bead = b.bead;
      b.beadMesh.visible = b.beadHalo.visible = !!bead && bead.a > 0.01;
      if (bead && bead.a > 0.01) {
        b.beadMesh.position.copy(bead.pos);
        b.beadMesh.scale.setScalar(bead.r);
        const bu = b.beadMesh.material.uniforms;
        bu.uFlash.value = bead.red;
        bu.uFlashColor.value = P.red;
        bu.uOpacity.value = bead.a;
        b.beadHalo.position.copy(bead.pos);
        b.beadHalo.quaternion.copy(camera.quaternion);
        b.beadHalo.scale.setScalar(bead.r * 3);
        const hu = b.beadHalo.material.uniforms;
        hu.uColor.value = bead.red > 0.5 ? P.red : b.color;
        hu.uIntensity.value = 0.32 * bead.a;
      }
    }

    let np = 0;
    holderMeshes.forEach((hm, k) => {
      const h = flow?.holders[k];
      hm.m.visible = hm.h.visible = !!h && h.a > 0.01;
      if (!hm.m.visible) return;
      hm.m.position.copy(h.pos);
      hm.m.scale.setScalar(7 * h.s);
      hm.m.material.uniforms.uOpacity.value = h.a;
      hm.h.position.copy(h.pos);
      hm.h.quaternion.copy(camera.quaternion);
      hm.h.scale.setScalar(24 * h.s);
      hm.h.material.uniforms.uIntensity.value = 0.4 * h.a;
    });
    if (flow) {
      for (const p of flow.parts) {
        if (p.a <= 0.01 || np >= MAX_PARTS) continue;
        partPos[np * 3] = p.pos.x;
        partPos[np * 3 + 1] = p.pos.y;
        partPos[np * 3 + 2] = p.pos.z;
        partAlpha[np] = p.a;
        np++;
      }
    }
    pointsGeo.setDrawRange(0, np);
    if (np) {
      pointsGeo.attributes.position.needsUpdate = true;
      pointsGeo.attributes.aAlpha.needsUpdate = true;
    }

    lines.reset();
    pushLines((ax, ay, az, bx, by, bz, c, a, w, dash) => lines.push(ax, ay, az, bx, by, bz, c.x, c.y, c.z, a, w, dash));
    lines.commit();
  }

  // Lines shared by both renderers: drop lines, the height scale, NAV trails, the lineage arc.
  function pushLines(seg) {
    for (const b of bodies) {
      const y = b.h.x;
      const rs = b.r.x * SHELL;
      if (Math.abs(y) > rs) seg(b.x, y - Math.sign(y) * rs, b.z, b.x, 0, b.z, P.ink, 0.2 * b.appear.x, 1, 3);
    }
    for (const t of trails) {
      const a = (reduced ? clamp((TRAIL_LIFE_REDUCED - t.t) / 0.2, 0, 1) : 1 - t.t / TRAIL_LIFE) * 0.65;
      seg(t.x, t.y0, t.z, t.x, t.y1, t.z, t.color, a, 1.5, 0);
    }
    if (flow?.arc && flow.arc.a > 0.01) {
      const { from, to, p, a } = flow.arc;
      const ax = from.x;
      const ay = from.h.x;
      const az = from.z;
      const bx = to.x;
      const by = to.h.x;
      const bz = to.z;
      const cy = Math.max(ay, by) + 70;
      const N = 28;
      const upto = Math.max(1, Math.round(N * p));
      let px = ax;
      let py = ay;
      let pz = az;
      for (let i = 1; i <= upto; i++) {
        const e = i / N;
        const u = 1 - e;
        const x = u * u * ax + 2 * u * e * ((ax + bx) / 2) + e * e * bx;
        const y = u * u * ay + 2 * u * e * cy + e * e * by;
        const z = u * u * az + 2 * u * e * ((az + bz) / 2) + e * e * bz;
        seg(px, py, pz, x, y, z, P.muted, 0.75 * a, 1, 4);
        px = x;
        py = y;
        pz = z;
      }
    }
    if (flow) {
      const b = flow.body;
      for (const h of flow.holders) if (h.line > 0.01) seg(b.x, b.h.x, b.z, h.pos.x, h.pos.y, h.pos.z, P.red, 0.7 * h.line, 1.5, 3);
    }
  }

  // Canvas 2D fallback for browsers without WebGL 2: the same state, drawn flat, as Juice drew it.
  const css = (v, a = 1) => "rgba(" + Math.round(v.x * 255) + "," + Math.round(v.y * 255) + "," + Math.round(v.z * 255) + "," + a + ")";
  function scr(x, y, z) {
    tmp.set(x, y, z).project(camera);
    return [(tmp.x + 1) * 0.5 * W, (1 - tmp.y) * 0.5 * H];
  }
  function draw2d() {
    const d = dpr();
    ctx.setTransform(d, 0, 0, d, 0, 0);
    ctx.clearRect(0, 0, W, H);
    ctx.lineWidth = 1;
    ctx.strokeStyle = "rgba(146,134,145,0.16)";
    for (let g = -GRID_HALF; g <= GRID_HALF; g += 55) {
      const a = scr(g, 0, -GRID_HALF);
      const b = scr(g, 0, GRID_HALF);
      const c = scr(-GRID_HALF, 0, g);
      const e = scr(GRID_HALF, 0, g);
      ctx.beginPath();
      ctx.moveTo(a[0], a[1]);
      ctx.lineTo(b[0], b[1]);
      ctx.moveTo(c[0], c[1]);
      ctx.lineTo(e[0], e[1]);
      ctx.stroke();
    }
    pushLines((ax, ay, az, bx, by, bz, c, a, w, dash) => {
      const p = scr(ax, ay, az);
      const q = scr(bx, by, bz);
      ctx.strokeStyle = css(c, a);
      ctx.lineWidth = w;
      ctx.setLineDash(dash ? [dash, dash] : []);
      ctx.beginPath();
      ctx.moveTo(p[0], p[1]);
      ctx.lineTo(q[0], q[1]);
      ctx.stroke();
    });
    ctx.setLineDash([]);
    const order = bodies.filter((b) => b.screen.ok).sort((a, b) => b.screen.z - a.screen.z);
    for (const b of order) {
      const s = b.screen;
      const glow = b.closed ? 0.05 : 0.28 + 0.35 * b.glow.x;
      const g = ctx.createRadialGradient(s.x, s.y, s.r * 0.2, s.x, s.y, s.r * 2.1);
      g.addColorStop(0, css(b.color, 1));
      g.addColorStop(1, "rgba(3,0,3,0)");
      ctx.globalAlpha = glow * b.appear.x;
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(s.x, s.y, s.r * 2.1, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = b.appear.x;
      ctx.strokeStyle = b.hit > 0.01 || b.halt > 0.01 ? css(P.red, 1) : css(b.color, 1);
      ctx.lineWidth = 1.2 + 1.3 * Math.max(b.hit, b.halt, b.pulse);
      ctx.beginPath();
      ctx.arc(s.x, s.y, s.rs, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = b.closed ? css(P.husk, 1) : css(b.color, 1);
      ctx.beginPath();
      ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
      ctx.fill();
      if (b.closed && b.mass.x > 0.002) {
        ctx.globalAlpha = b.massFade;
        ctx.fillStyle = css(b.color, 1);
        ctx.beginPath();
        ctx.arc(s.x, s.y, s.r * Math.sqrt(b.mass.x), 0, Math.PI * 2);
        ctx.fill();
      }
      for (const ring of b.rings) {
        if (ring.a <= 0.01) continue;
        ctx.globalAlpha = ring.a;
        ctx.strokeStyle = css(ring.color, 1);
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(s.x, s.y, (s.r / b.r.x) * ring.max * ring.r, 0, Math.PI * 2);
        ctx.stroke();
      }
      if (b.bead && b.bead.a > 0.01) {
        const p = scr(b.bead.pos.x, b.bead.pos.y, b.bead.pos.z);
        ctx.globalAlpha = b.bead.a;
        ctx.fillStyle = b.bead.red > 0.5 ? css(P.red, 1) : css(b.color, 1);
        ctx.beginPath();
        ctx.arc(p[0], p[1], Math.max(2.5, (s.r / b.r.x) * b.bead.r), 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
    }
    if (flow) {
      ctx.fillStyle = css(P.red, 1);
      for (const p of flow.parts) {
        if (p.a <= 0.01) continue;
        const q = scr(p.pos.x, p.pos.y, p.pos.z);
        ctx.globalAlpha = p.a;
        ctx.beginPath();
        ctx.arc(q[0], q[1], 3, 0, Math.PI * 2);
        ctx.fill();
      }
      for (const h of flow.holders) {
        if (h.a <= 0.01) continue;
        const q = scr(h.pos.x, h.pos.y, h.pos.z);
        ctx.globalAlpha = h.a;
        ctx.beginPath();
        ctx.arc(q[0], q[1], 5 * h.s, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
    }
  }

  // The loop runs only while there is something to show: on screen, tab visible, and motion pending.
  let raf = 0;
  let last = 0;
  let onScreen = true;
  let tabVisible = document.visibilityState !== "hidden";
  let holdFor = 0;
  let holdTimer = 0;
  let holdAt = 0;
  let holding = [];
  // A wake from inside a frame (an effect's beat adding a callout, say) asks this frame to schedule the next
  // one, rather than starting a second loop that would run every effect twice per frame.
  let inFrame = false;
  let again = false;
  function frame(now) {
    raf = 0;
    inFrame = true;
    again = false;
    let busy = false;
    let moving = false;
    try {
      const elapsed = Math.max((now - last) / 1000, 0) || 1 / 60;
      const dt = Math.min(elapsed, 0.25);
      last = now;
      const key = W + "x" + H + ":" + hud.top + ":" + hud.bottom;
      if (key !== fitKey) fit();
      busy = step(dt, elapsed);
      moving = layout(dt);
      if (gl) {
        syncGL();
        gl.render(scene, camera);
      } else if (ctx) draw2d();
    } finally {
      inFrame = false;
    }
    if (!onScreen || !tabVisible) return;
    if (busy || moving || drag || again) raf = requestAnimationFrame(frame);
    else if (holdFor > 0) {
      holdAt = performance.now();
      holding = [...effects, ...trails];
      holdTimer = setTimeout(wake, holdFor * 1000);
    }
  }
  // Ends a hold (its time is up, something else woke the field, or it went off screen), crediting what was
  // holding with the time that passed, so the replay's beats keep their real spacing.
  function endHold() {
    if (!holdTimer) return;
    clearTimeout(holdTimer);
    holdTimer = 0;
    const slept = (performance.now() - holdAt) / 1000;
    for (const x of holding) x.t += slept;
    holding = [];
  }
  function wake() {
    endHold();
    if (inFrame) {
      again = true;
      return;
    }
    if (!raf && onScreen && tabVisible) {
      last = performance.now();
      raf = requestAnimationFrame(frame);
    }
  }
  const io = new IntersectionObserver(
    (entries) => {
      onScreen = entries[entries.length - 1].isIntersecting;
      if (onScreen) wake();
      else endHold();
      if (!onScreen && raf) {
        cancelAnimationFrame(raf);
        raf = 0;
      }
    },
    { rootMargin: "64px" },
  );
  io.observe(field);
  document.addEventListener("visibilitychange", () => {
    tabVisible = document.visibilityState !== "hidden";
    if (tabVisible) wake();
    else endHold();
    if (!tabVisible && raf) {
      cancelAnimationFrame(raf);
      raf = 0;
    }
  });
  new ResizeObserver(() => resize()).observe(field);
  mq.addEventListener("change", (e) => {
    reduced = e.matches;
    if (reduced) {
      view.yawVel = 0;
      for (const b of bodies) {
        for (const s of [b.ax, b.az, b.h, b.r, b.glow, b.appear]) s.snap();
      }
    }
    wake();
  });
  canvas.addEventListener("webglcontextlost", (e) => e.preventDefault());
  canvas.addEventListener("webglcontextrestored", () => wake());

  resize();

  return {
    setAgents,
    update,
    fill,
    refuse,
    delist,
    clearEffects,
    callout,
    calloutEl,
    uncallout,
    labelOf: (name) => byName.get(name)?.tag.el || null,
    has: (name) => byName.has(name),
    // Where a body is on screen, for the drawer's shared-element transition.
    screenOf(name) {
      const b = byName.get(name);
      if (!b || !b.screen.ok) return null;
      const r = field.getBoundingClientRect();
      return { x: r.left + b.screen.x, y: r.top + b.screen.y, r: b.screen.r, color: b.colorHex };
    },
    setPaused(v) {
      paused = !!v;
      wake();
    },
    refresh() {
      fit();
    },
    get webgl() {
      return !!gl;
    },
    get onScreen() {
      return onScreen && tabVisible;
    },
    get reduced() {
      return reduced;
    },
  };
}
