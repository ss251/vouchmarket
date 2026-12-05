// Collision-free placement for the field's labels. Juice draws every label to the right of its body, so
// ai-bull's and fedwatch's collide. Here each label picks one of sixteen spots around its anchor (eight
// directions, near or far with a leader line, each also slid back inside the stage when it crosses the
// edge); a branch-and-bound search finds the cheapest set with no
// overlap between labels, bodies, drop lines, the HUD and the stage edge. A fixed tag (the S&P 500
// horizon) yields: it moves along its edge or hides rather than collide.

export const BIG = 1000;
const PAD = 3;

const dir = (dx, dy, pref) => ({ dx, dy, pref });
const D = Math.SQRT1_2;
export const BODY_DIRS = [dir(1, 0, 0), dir(-1, 0, 4), dir(D, -D, 6), dir(D, D, 7), dir(-D, -D, 8), dir(-D, D, 9), dir(0, -1, 10), dir(0, 1, 11)];
export const CALLOUT_DIRS = [dir(0, -1, 0), dir(D, -D, 1), dir(-D, -D, 2), dir(1, 0, 4), dir(-1, 0, 5), dir(0, 1, 7), dir(D, D, 8), dir(-D, D, 9)];

export function overlap(a, b) {
  const x = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  if (x <= 0) return 0;
  const y = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return y <= 0 ? 0 : x * y;
}

// How far a rectangle cuts into a disc, as an area-like penalty.
export function discCut(r, c) {
  const nx = Math.max(r.x, Math.min(c.x, r.x + r.w));
  const ny = Math.max(r.y, Math.min(c.y, r.y + r.h));
  const d = Math.hypot(c.x - nx, c.y - ny);
  const inside = c.x > r.x && c.x < r.x + r.w && c.y > r.y && c.y < r.y + r.h;
  const depth = inside ? c.r + d : c.r - d;
  return depth > 0 ? depth * depth * 3 : 0;
}

export function outside(r, b) {
  const inner = overlap(r, b);
  return Math.max(0, r.w * r.h - inner);
}

const inflate = (r, p) => ({ x: r.x - p, y: r.y - p, w: r.w + p * 2, h: r.h + p * 2 });
const SLIDE = 3;
const NUDGES = [4, 8, 12, 16].flatMap((s) => [[0, -s], [0, s], [-s, 0], [s, 0]]);

// r moved the least distance that puts it inside bounds, or null when it is already inside (or cannot fit).
export function slideInside(r, b) {
  if (r.w > b.w || r.h > b.h) return null;
  const x = Math.min(Math.max(r.x, b.x), b.x + b.w - r.w);
  const y = Math.min(Math.max(r.y, b.y), b.y + b.h - r.h);
  return x === r.x && y === r.y ? null : { x, y, w: r.w, h: r.h };
}

export function rectFor(item, d, far) {
  const gap = far ? item.farGap ?? 34 : item.gap ?? 7;
  const px = item.cx + d.dx * (item.rs + gap);
  const py = item.cy + d.dy * (item.rs + gap);
  const x = d.dx > 0.3 ? px : d.dx < -0.3 ? px - item.w : px - item.w / 2;
  const y = d.dy > 0.3 ? py : d.dy < -0.3 ? py - item.h : py - item.h / 2;
  return { x, y, w: item.w, h: item.h };
}

// items: [{ id, cx, cy, rs, w, h, prev, dirs, gap?, farGap?, noFar?, docks? }]
// docks: extra spots [{ x, y, pref }] for the item's top-left corner, joined to its anchor by a leader.
// obstacles: [{ kind: "rect", x, y, w, h } | { kind: "disc", x, y, r, owner? }]
// bounds: { x, y, w, h } the area labels must stay inside.
export function solveLabels(items, obstacles, bounds, budget = 40000) {
  const n = items.length;
  if (!n) return [];
  const cands = items.map((it) => {
    const list = [];
    const dirs = it.dirs || BODY_DIRS;
    const total = it.noFar ? dirs.length : dirs.length * 2;
    const add = (k, far, d, r, pref) => {
      const padded = inflate(r, PAD);
      let base = pref + (it.prev >= 0 && k !== it.prev ? 12 : 0) + outside(r, bounds) * BIG;
      for (const o of obstacles) base += (o.kind === "disc" ? discCut(padded, o) : overlap(padded, o)) * BIG;
      list.push({ k, far, d, r, padded, base });
    };
    for (let k = 0; k < total; k++) {
      const far = k >= dirs.length;
      const d = dirs[k % dirs.length];
      const r = rectFor(it, d, far);
      const pref = d.pref + (far ? 18 : 0);
      add(k, far, d, r, pref);
      // A spot that crosses the stage edge also comes slid back inside, still on its side of the anchor.
      const s = slideInside(r, bounds);
      if (s) add(total + k, true, d, s, pref + SLIDE);
    }
    (it.docks || []).forEach((s, i) => add(total * 2 + i, true, null, { x: s.x, y: s.y, w: it.w, h: it.h }, s.pref));
    list.sort((a, b) => a.base - b.base);
    return list;
  });

  let best = Infinity;
  let bestPick = null;
  let nodes = 0;
  const pick = new Array(n);
  const dfs = (i, cost) => {
    if (i === n) {
      best = cost;
      bestPick = pick.slice();
      return;
    }
    for (const c of cands[i]) {
      if (++nodes > budget && bestPick) return;
      let cc = cost + c.base;
      if (cc >= best) break;
      for (let j = 0; j < i; j++) cc += overlap(c.padded, pick[j].r) * BIG;
      if (cc >= best) continue;
      pick[i] = c;
      dfs(i + 1, cc);
    }
  };
  dfs(0, 0);
  // When no set was clean, a pick still touching another may slide a few pixels to a spot that is clear of
  // every label, body, line, the HUD and the edge.
  const rects = bestPick.map((c) => c.r);
  const clearOf = (r, i) => {
    const p = inflate(r, PAD);
    if (outside(r, bounds) > 0 || rects.some((o, j) => j !== i && overlap(p, o) > 0)) return false;
    return obstacles.every((o) => (o.kind === "disc" ? discCut(p, o) : overlap(p, o)) === 0);
  };
  rects.forEach((r, i) => {
    if (!rects.some((o, j) => j !== i && overlap(inflate(r, PAD), o) > 0)) return;
    for (const [dx, dy] of NUDGES) {
      const s = { x: r.x + dx, y: r.y + dy, w: r.w, h: r.h };
      if (clearOf(s, i)) {
        rects[i] = s;
        break;
      }
    }
  });
  return bestPick.map((c, i) => ({ k: c.k, far: c.far, d: c.d, rect: rects[i], clean: c.base < BIG && rects[i] === c.r }));
}

// A fixed tag shows only where it touches nothing already placed.
export function fixedFits(rect, placed, obstacles, bounds) {
  const p = inflate(rect, 2);
  if (outside(rect, bounds) > 0) return false;
  for (const r of placed) if (overlap(p, r) > 0) return false;
  for (const o of obstacles) {
    if (o.kind === "disc" ? discCut(p, o) > 0 : overlap(p, o) > 0) return false;
  }
  return true;
}

// For tests: does a placement leave any two labels overlapping?
export function anyOverlap(rects) {
  for (let i = 0; i < rects.length; i++) for (let j = i + 1; j < rects.length; j++) if (overlap(rects[i], rects[j]) > 0) return true;
  return false;
}
