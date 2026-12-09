import type { Vec2 } from './vec';
import type { Cubic } from './bezier';
import { cubicLength, cubicPoint, cubicTAtLength, cubicTangent, isLineLike, subCubic } from './bezier';
import { geometryBounds, getSegment, reverseSubPath, segmentCount, transformGeometry, type PathGeometry, type PathPoint, type SubPath } from './path';
import { compose, rotation, scaling, translate } from './matrix';

/**
 * Vector effects (format v6): live changes to a path's outline, drawn in
 * place of the path while the anchors stay editable. Sizes are in the units
 * the geometry is given in (the caller decides which space that is).
 *
 * - roundCorners: every corner (where the direction changes) is replaced by a
 *   circular arc of `radius`; the radius shrinks where a segment is too short
 *   for it. The ends of an open path stay.
 * - zigZag: each segment gets `ridges` points spaced evenly along it, pushed
 *   alternately `size` to either side (on a closed path the first one after
 *   each anchor outwards); the anchors stay. `smooth` joins them
 *   with curves (a wave) instead of straight lines; corners of the path stay
 *   sharp.
 * - roughen: points every 100 / `detail` units along the path (plus every
 *   anchor) are moved by up to `size` in x and y, from a seeded random
 *   sequence (the same seed always gives the same outline).
 * - transform: scale (%), reflect, rotate (degrees) about the reference point
 *   (`originX`, `originY`: fractions of the bounds, the centre when absent;
 *   format v9), then move; with `copies` > 0 the original stays and that many
 *   copies are added, each transformed once more than the one before (as
 *   sub-paths of the same outline; reflected copies are reversed so that
 *   overlaps stay filled with the nonzero rule).
 * - warp (format v9): Illustrator's Effect ▸ Warp styles, bending the
 *   outline within its bounds by `bend` % with horizontal / vertical
 *   distortion %; `vertical` turns the style 90°. The formulas are this
 *   product's own (Illustrator does not publish its warp maths), so shapes
 *   are alike in kind, not identical. Every segment is cut into short pieces
 *   whose ends are mapped and whose handles follow the warp's local
 *   stretching, so smooth joins stay smooth. A shape thinner than a
 *   quarter of its length is warped as if it were that thick (a line bends).
 * - puckerBloat: the anchors stay; the curve handles move away from (Bloat,
 *   amount > 0) or towards (Pucker, amount < 0) the centre of the bounds by
 *   `amount` % of their distance from it. Straight segments are treated as
 *   curves with handles at a third of their length.
 */
export type PathEffectBody =
  | { type: 'roundCorners'; radius: number }
  | { type: 'zigZag'; size: number; ridges: number; smooth: boolean }
  | { type: 'roughen'; size: number; detail: number; smooth: boolean; seed: number }
  | { type: 'puckerBloat'; amount: number }
  /** format v8 (`originX` / `originY` from v9) */
  | { type: 'transform'; scaleX: number; scaleY: number; moveX: number; moveY: number; angle: number; reflectX: boolean; reflectY: boolean; copies: number; originX?: number; originY?: number }
  /** format v9 */
  | { type: 'warp'; style: WarpStyle; vertical: boolean; bend: number; distortH: number; distortV: number };

export const PATH_EFFECT_TYPES = ['roundCorners', 'zigZag', 'roughen', 'puckerBloat', 'transform', 'warp'] as const;
/** Effect ▸ Warp styles, in Illustrator's order */
export const WARP_STYLES = ['arc', 'arcLower', 'arcUpper', 'arch', 'bulge', 'shellLower', 'shellUpper', 'flag', 'wave', 'fish', 'rise', 'fisheye', 'inflate', 'squeeze', 'twist'] as const;
export type WarpStyle = (typeof WARP_STYLES)[number];
/** the most copies the Transform effect makes */
export const MAX_TRANSFORM_COPIES = 500;
export type PathEffectType = (typeof PATH_EFFECT_TYPES)[number];

/** upper bound on the points one effect may produce for one sub-path */
export const MAX_EFFECT_POINTS = 20000;

export function applyPathEffects(g: PathGeometry, effects: ReadonlyArray<PathEffectBody & { enabled?: boolean }>): PathGeometry {
  let out = g;
  for (const e of effects) if (e.enabled !== false) out = applyPathEffect(out, e);
  return out;
}

export function applyPathEffect(g: PathGeometry, e: PathEffectBody): PathGeometry {
  switch (e.type) {
    case 'roundCorners':
      return e.radius > 0 ? mapSubpaths(g, (sp) => roundCorners(sp, e.radius)) : g;
    case 'zigZag':
      return e.size !== 0 && e.ridges >= 1 ? mapSubpaths(g, (sp) => zigZag(sp, e.size, Math.round(e.ridges), e.smooth)) : g;
    case 'roughen':
      if (e.size <= 0 || e.detail < 0) return g;
      {
        const rnd = mulberry32(e.seed);
        return mapSubpaths(g, (sp) => roughen(sp, e.size, e.detail, e.smooth, rnd));
      }
    case 'puckerBloat':
      return e.amount !== 0 ? puckerBloat(g, e.amount / 100) : g;
    case 'transform':
      return transformEffect(g, e);
    case 'warp':
      return warpEffect(g, e);
  }
}

function mapSubpaths(g: PathGeometry, f: (sp: SubPath) => SubPath): PathGeometry {
  let changed = false;
  const subpaths = g.subpaths.map((sp) => {
    const r = f(sp);
    if (r !== sp) changed = true;
    return r;
  });
  return changed ? { fillRule: g.fillRule, subpaths } : g;
}

// ── helpers ────────────────────────────────────────────────────────────────

const dot = (a: Vec2, b: Vec2) => a.x * b.x + a.y * b.y;

function anchor(p: Vec2, inn: Vec2, out: Vec2, smooth: boolean): PathPoint {
  return { x: p.x, y: p.y, inX: inn.x, inY: inn.y, outX: out.x, outY: out.y, kind: smooth ? 'smooth' : 'corner' };
}

/** the curve continues in the same direction through the joint */
const joinsSmoothly = (a: Cubic, b: Cubic) => dot(cubicTangent(a, 1), cubicTangent(b, 0)) > 0.9995;

/** consecutive cubics (each starting where the previous ends) → a sub-path; straight pieces get no handles */
export function chainToSubPath(input: Cubic[], closed: boolean): SubPath {
  const cs = input.map((c) => (isLineLike(c) ? { p0: c.p0, p1: c.p0, p2: c.p3, p3: c.p3 } : c));
  const n = cs.length;
  const pts: PathPoint[] = [];
  if (!n) return { points: pts, closed };
  if (closed) {
    for (let i = 0; i < n; i++) {
      const prev = cs[(i - 1 + n) % n];
      pts.push(anchor(cs[i].p0, prev.p2, cs[i].p1, joinsSmoothly(prev, cs[i])));
    }
  } else {
    pts.push(anchor(cs[0].p0, cs[0].p0, cs[0].p1, false));
    for (let i = 0; i < n; i++) pts.push(anchor(cs[i].p3, cs[i].p2, i + 1 < n ? cs[i + 1].p1 : cs[i].p3, i + 1 < n && joinsSmoothly(cs[i], cs[i + 1])));
  }
  return { points: pts, closed };
}

/**
 * The segment with its parameter proportional to length when it is straight
 * (handles a third of the way along): a straight segment with no handles
 * moves unevenly in t, so points at a length would land in the wrong place.
 */
function segmentAt(sp: SubPath, i: number): Cubic {
  const c = getSegment(sp, i);
  if (!isLineLike(c)) return c;
  const d = { x: (c.p3.x - c.p0.x) / 3, y: (c.p3.y - c.p0.y) / 3 };
  return { p0: c.p0, p1: { x: c.p0.x + d.x, y: c.p0.y + d.y }, p2: { x: c.p3.x - d.x, y: c.p3.y - d.y }, p3: c.p3 };
}

/** straight lines or a Catmull–Rom curve through the points; points marked in `corners` stay sharp */
function throughPoints(pts: Vec2[], closed: boolean, smooth: boolean, corners?: boolean[]): SubPath {
  const n = pts.length;
  if (!smooth || n < 3) return { closed, points: pts.map((p) => anchor(p, p, p, false)) };
  const points: PathPoint[] = [];
  for (let i = 0; i < n; i++) {
    const p = pts[i];
    if (corners?.[i]) {
      points.push(anchor(p, p, p, false));
      continue;
    }
    const prev = closed ? pts[(i - 1 + n) % n] : pts[Math.max(0, i - 1)];
    const next = closed ? pts[(i + 1) % n] : pts[Math.min(n - 1, i + 1)];
    const v = { x: (next.x - prev.x) / 6, y: (next.y - prev.y) / 6 };
    const inn = !closed && i === 0 ? p : { x: p.x - v.x, y: p.y - v.y };
    const out = !closed && i === n - 1 ? p : { x: p.x + v.x, y: p.y + v.y };
    points.push({ x: p.x, y: p.y, inX: inn.x, inY: inn.y, outX: out.x, outY: out.y, kind: !closed && (i === 0 || i === n - 1) ? 'corner' : 'smooth' });
  }
  return { closed, points };
}

/**
 * points along every segment, `perSegment(len)` interior points evenly
 * spaced; anchors included, with whether the path has a corner there (the
 * direction changes, or the end of an open path)
 */
function walk(sp: SubPath, perSegment: (len: number) => number, visit: (p: Vec2, normal: Vec2, isAnchor: boolean, k: number, corner: boolean) => void): void {
  const n = segmentCount(sp);
  const np = sp.points.length;
  const isCorner = (i: number) => (!sp.closed && (i === 0 || i === np - 1)) || dot(cubicTangent(getSegment(sp, (i - 1 + n) % n), 1), cubicTangent(getSegment(sp, i % n), 0)) < 0.9995;
  for (let i = 0; i < n; i++) {
    const c = segmentAt(sp, i);
    const L = cubicLength(c);
    if (i === 0) visit(c.p0, normalAt(c, 0), true, 0, isCorner(0));
    const m = L > 1e-9 ? perSegment(L) : 0;
    for (let k = 1; k <= m; k++) {
      const t = cubicTAtLength(c, (L * k) / (m + 1), L);
      visit(cubicPoint(c, t), normalAt(c, t), false, k, false);
    }
    if (!(sp.closed && i === n - 1)) visit(c.p3, normalAt(c, 1), true, 0, isCorner(i + 1));
  }
}

function normalAt(c: Cubic, t: number): Vec2 {
  const d = cubicTangent(c, t);
  return { x: -d.y, y: d.x };
}

/** total interior points a density would give, to keep within MAX_EFFECT_POINTS */
function budget(sp: SubPath, perLength: number): number {
  let total = sp.points.length;
  const n = segmentCount(sp);
  for (let i = 0; i < n; i++) total += cubicLength(getSegment(sp, i)) * perLength;
  return total > MAX_EFFECT_POINTS ? MAX_EFFECT_POINTS / total : 1;
}

// ── Round Corners ──────────────────────────────────────────────────────────

function roundCorners(sp: SubPath, r: number): SubPath {
  const n = segmentCount(sp);
  const np = sp.points.length;
  if (!n || np < 3 || (!sp.closed && np < 3)) return sp;
  const segs = Array.from({ length: n }, (_, i) => segmentAt(sp, i));
  const lens = segs.map((c) => cubicLength(c));
  // which anchors are corners: anchor i ends segment i - 1 and starts segment i
  const turn: number[] = new Array(np).fill(0);
  for (let i = 0; i < np; i++) {
    if (!sp.closed && (i === 0 || i === np - 1)) continue;
    const a = (i - 1 + n) % n, b = i % n;
    if (lens[a] < 1e-9 || lens[b] < 1e-9) continue;
    const phi = Math.acos(Math.max(-1, Math.min(1, dot(cubicTangent(segs[a], 1), cubicTangent(segs[b], 0)))));
    if (phi > 1e-3 && phi < Math.PI - 1e-3) turn[i] = phi;
  }
  if (!turn.some(Boolean)) return sp;
  const t0: number[] = new Array(n).fill(0), t1: number[] = new Array(n).fill(1);
  const fillet: Array<Cubic | null> = new Array(np).fill(null);
  for (let i = 0; i < np; i++) {
    const phi = turn[i];
    if (!phi) continue;
    const a = (i - 1 + n) % n, b = i % n;
    // a segment rounded at both ends gives each end half of its length
    const roomA = turn[a] ? lens[a] / 2 : lens[a];
    const roomB = turn[(i + 1) % np] && (sp.closed || i + 1 < np - 1) ? lens[b] / 2 : lens[b];
    const d = Math.min(r * Math.tan(phi / 2), roomA, roomB);
    if (d < 1e-6) continue;
    t1[a] = cubicTAtLength(segs[a], lens[a] - d, lens[a]);
    t0[b] = cubicTAtLength(segs[b], d, lens[b]);
    const P = cubicPoint(segs[a], t1[a]), Q = cubicPoint(segs[b], t0[b]);
    const ta = cubicTangent(segs[a], t1[a]), tb = cubicTangent(segs[b], t0[b]);
    const phi2 = Math.acos(Math.max(-1, Math.min(1, dot(ta, tb))));
    const chord = Math.hypot(Q.x - P.x, Q.y - P.y);
    const rr = phi2 > 1e-6 ? chord / (2 * Math.sin(phi2 / 2)) : 0;
    const h = (4 / 3) * Math.tan(phi2 / 4) * rr;
    fillet[i] = { p0: P, p1: { x: P.x + ta.x * h, y: P.y + ta.y * h }, p2: { x: Q.x - tb.x * h, y: Q.y - tb.y * h }, p3: Q };
  }
  const out: Cubic[] = [];
  for (let i = 0; i < n; i++) {
    const piece = t0[i] === 0 && t1[i] === 1 ? segs[i] : subCubic(segs[i], t0[i], t1[i]);
    if (cubicLength(piece) > 1e-7) out.push(piece);
    const f = fillet[(i + 1) % np];
    if (f && (sp.closed || i + 1 < np)) out.push(f);
  }
  return chainToSubPath(out, sp.closed);
}

// ── Zig Zag ────────────────────────────────────────────────────────────────

function zigZag(sp: SubPath, size: number, ridges: number, smooth: boolean): SubPath {
  if (!segmentCount(sp)) return sp;
  const per = Math.max(1, Math.floor(Math.min(ridges, MAX_EFFECT_POINTS / Math.max(1, segmentCount(sp)))));
  // on a closed path the first ridge after every anchor points outwards (a tip stays wide instead of
  // thinning to a needle between two ridges pushed in); the normal (−ty, tx) points inwards when the
  // anchors run with positive area in y-down coordinates
  let area = 0;
  for (let i = 0; i < sp.points.length; i++) {
    const a = sp.points[i], b = sp.points[(i + 1) % sp.points.length];
    area += a.x * b.y - b.x * a.y;
  }
  const out = sp.closed && area > 0 ? -size : size;
  const pts: Vec2[] = [];
  const corners: boolean[] = [];
  walk(sp, () => per, (p, nrm, isAnchor, k, corner) => {
    const s = isAnchor ? 0 : k % 2 ? out : -out;
    pts.push({ x: p.x + nrm.x * s, y: p.y + nrm.y * s });
    corners.push(corner);
  });
  // a smooth wave keeps the path's own corners sharp (a curve forced through them overshoots into a spike)
  return throughPoints(pts, sp.closed, smooth, corners);
}

// ── Roughen ────────────────────────────────────────────────────────────────

function roughen(sp: SubPath, size: number, detail: number, smooth: boolean, rnd: () => number): SubPath {
  if (!segmentCount(sp)) return sp;
  const perLength = (detail / 100) * budget(sp, detail / 100);
  const pts: Vec2[] = [];
  walk(sp, (L) => Math.floor(L * perLength), (p) => {
    pts.push({ x: p.x + (rnd() * 2 - 1) * size, y: p.y + (rnd() * 2 - 1) * size });
  });
  return throughPoints(pts, sp.closed, smooth);
}

/** small seeded PRNG (mulberry32): the same seed gives the same sequence on every device */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ── Pucker & Bloat ─────────────────────────────────────────────────────────

function puckerBloat(g: PathGeometry, k: number): PathGeometry {
  const b = geometryBounds(g);
  if (!b) return g;
  const c = { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  const push = (p: Vec2) => ({ x: p.x + (p.x - c.x) * k, y: p.y + (p.y - c.y) * k });
  return mapSubpaths(g, (sp) => {
    const n = segmentCount(sp);
    if (!n) return sp;
    const out: Cubic[] = [];
    for (let i = 0; i < n; i++) {
      const s = segmentAt(sp, i);
      out.push({ p0: s.p0, p1: push(s.p1), p2: push(s.p2), p3: s.p3 });
    }
    return chainToSubPath(out, sp.closed);
  });
}

function transformEffect(g: PathGeometry, e: Extract<PathEffectBody, { type: 'transform' }>): PathGeometry {
  const b = geometryBounds(g);
  if (!b) return g;
  const sx = (e.scaleX / 100) * (e.reflectY ? -1 : 1);
  const sy = (e.scaleY / 100) * (e.reflectX ? -1 : 1);
  const ox = Number.isFinite(e.originX) ? Math.max(0, Math.min(1, e.originX!)) : 0.5;
  const oy = Number.isFinite(e.originY) ? Math.max(0, Math.min(1, e.originY!)) : 0.5;
  const cx = b.x + b.width * ox, cy = b.y + b.height * oy;
  const T = compose(translate(e.moveX, e.moveY), translate(cx, cy), rotation((e.angle * Math.PI) / 180), scaling(sx, sy), translate(-cx, -cy));
  if (!T.every(Number.isFinite)) return g;
  const copies = Math.max(0, Math.min(MAX_TRANSFORM_COPIES, Math.round(e.copies)));
  if (!copies) return transformGeometry(g, T);
  // keep within the point budget
  const pts = g.subpaths.reduce((k, sp) => k + sp.points.length, 0) || 1;
  const n = Math.max(1, Math.min(copies, Math.floor(MAX_EFFECT_POINTS / pts) - 1));
  const flips = sx * sy < 0;
  const out = [...g.subpaths];
  let cur = g;
  for (let k = 1; k <= n; k++) {
    cur = transformGeometry(cur, T);
    out.push(...(flips && k % 2 === 1 ? cur.subpaths.map(reverseSubPath) : cur.subpaths));
  }
  return { ...g, subpaths: out };
}

// ── Warp ───────────────────────────────────────────────────────────────────

const clamp1 = (x: number) => (Number.isFinite(x) ? Math.max(-1, Math.min(1, x)) : 0);

/**
 * One warp style on normalised coordinates: u across (−1 left … 1 right),
 * v down (−1 top … 1 bottom) of the bounds, `b` the bend (−1 … 1), `k` the
 * height / width ratio (for the styles that need true angles and circles).
 */
export function warpPoint(style: WarpStyle, u: number, v: number, b: number, k: number): [number, number] {
  switch (style) {
    case 'arc': {
      // the centre line becomes a circular arc turning through b × 180°; columns point at the centre
      if (Math.abs(b) < 1e-6) return [u, v];
      // a thick shape bends less, so that its inner edge never passes the centre of the circle (no fold)
      const T = Math.sign(b) * Math.min(Math.abs(b) * Math.PI, 1.6 / k);
      const R = 2 / T;
      const r = R - v * k;
      const phi = (u * T) / 2;
      return [r * Math.sin(phi), (R - r * Math.cos(phi)) / k];
    }
    case 'arcLower':
      return [u, v + (b * (1 - u * u) * (1 + v)) / 2];
    case 'arcUpper':
      return [u, v - (b * (1 - u * u) * (1 - v)) / 2];
    case 'arch':
      return [u, v - b * (1 - u * u)];
    case 'bulge':
      return [u, v * (1 + b * (1 - u * u))];
    case 'shellLower':
      return [u * (1 - (b * (1 - v)) / 4), v + (b * (1 - u * u) * (1 + v)) / 2];
    case 'shellUpper':
      return [u * (1 - (b * (1 + v)) / 4), v - (b * (1 - u * u) * (1 - v)) / 2];
    case 'flag':
      return [u, v + 0.5 * b * Math.sin(Math.PI * u)];
    case 'wave':
      return [u, v + 0.5 * b * Math.sin(Math.PI * (u + 0.5 * v))];
    case 'fish':
      // wide body on the left, a narrow waist, a flared tail at the right end
      return [u, v * (1 + 0.6 * b * Math.sin(1.25 * Math.PI * (u + 1)))];
    case 'rise':
      return [u, v - b * ((u + 1) / 2) ** 2];
    case 'fisheye': {
      // the middle magnified (× 3.5 at the centre for bend 100 %), the sides bulging, the corners fixed;
      // a negative bend shrinks the middle instead (× 0.1 at most), never folding
      const s = Math.hypot(u, v) / Math.SQRT2;
      if (s >= 1) return [u, v];
      const f = 1 + (b >= 0 ? 2.5 : 0.9) * b * (1 - s) ** 2;
      return [u * f, v * f];
    }
    case 'inflate':
      return [u * (1 + 0.5 * b * (1 - v * v)), v * (1 + 0.5 * b * (1 - u * u))];
    case 'squeeze':
      return [u * (1 - 0.5 * b * (1 - v * v)), v * (1 + 0.5 * b * (1 - u * u))];
    case 'twist': {
      // turned by up to b × 90° at the centre, less towards the corners (unchanged there)
      const x = u, y = v * k;
      const r = Math.hypot(x, y) / Math.hypot(1, k);
      const a = ((b * Math.PI) / 2) * Math.max(0, 1 - r);
      const c = Math.cos(a), s = Math.sin(a);
      return [x * c - y * s, (x * s + y * c) / k];
    }
  }
}

function warpEffect(g: PathGeometry, e: Extract<PathEffectBody, { type: 'warp' }>): PathGeometry {
  const bend = clamp1(e.bend / 100), dh = clamp1(e.distortH / 100), dv = clamp1(e.distortV / 100);
  if (!bend && !dh && !dv) return g;
  const bb = geometryBounds(g);
  if (!bb) return g;
  const diag = Math.hypot(bb.width, bb.height);
  if (!(diag > 1e-9)) return g;
  const cx = bb.x + bb.width / 2, cy = bb.y + bb.height / 2;
  // a very thin shape (a line, one line of outlined text) warps as if it were a quarter as tall as it is
  // wide, so it still bends visibly; the styles measure their bending in the height of the box
  const hw = Math.max(bb.width / 2, bb.height / 8), hh = Math.max(bb.height / 2, bb.width / 8);
  const map = (p: Vec2): Vec2 => {
    let u = (p.x - cx) / hw, v = (p.y - cy) / hh;
    // distortion in the object's own axes: horizontal makes one side taller, vertical one end wider
    [u, v] = [u * (1 + 0.5 * dv * v), v * (1 + 0.5 * dh * u)];
    let r: [number, number];
    if (e.vertical) {
      const [a, c] = warpPoint(e.style, v, u, bend, hw / hh);
      r = [c, a];
    } else r = warpPoint(e.style, u, v, bend, hh / hw);
    return { x: cx + r[0] * hw, y: cy + r[1] * hh };
  };
  const eps = diag * 1e-5;
  /** where a handle from p goes: along the warp's local stretching at p (central differences) */
  const handle = (p: Vec2, to: Vec2, at: Vec2): Vec2 => {
    const dx = to.x - p.x, dy = to.y - p.y;
    if (!dx && !dy) return at;
    const ax = map({ x: p.x + eps, y: p.y }), bx = map({ x: p.x - eps, y: p.y });
    const ay = map({ x: p.x, y: p.y + eps }), by = map({ x: p.x, y: p.y - eps });
    const jxx = (ax.x - bx.x) / (2 * eps), jyx = (ax.y - bx.y) / (2 * eps);
    const jxy = (ay.x - by.x) / (2 * eps), jyy = (ay.y - by.y) / (2 * eps);
    return { x: at.x + jxx * dx + jxy * dy, y: at.y + jyx * dx + jyy * dy };
  };
  // pieces short enough to follow the warp (about 1/24 of the diagonal), within the point budget
  let step = diag / 24;
  const total = g.subpaths.reduce((k, sp) => {
    const n = segmentCount(sp);
    for (let i = 0; i < n; i++) k += Math.min(64, Math.ceil(cubicLength(getSegment(sp, i)) / step));
    return k;
  }, 0);
  if (total > MAX_EFFECT_POINTS) step *= total / MAX_EFFECT_POINTS;
  return {
    fillRule: g.fillRule,
    subpaths: g.subpaths.map((sp) => {
      const n = segmentCount(sp);
      if (!n)
        return {
          ...sp,
          points: sp.points.map((p) => {
            const q = map(p);
            return { ...p, x: q.x, y: q.y, inX: q.x, inY: q.y, outX: q.x, outY: q.y };
          }),
        };
      const out: Cubic[] = [];
      for (let i = 0; i < n; i++) {
        const c = segmentAt(sp, i);
        const m = Math.max(1, Math.min(64, Math.ceil(cubicLength(c) / step)));
        for (let k = 0; k < m; k++) {
          const piece = m === 1 ? c : subCubic(c, k / m, (k + 1) / m);
          const a0 = map(piece.p0), a3 = map(piece.p3);
          out.push({ p0: a0, p1: handle(piece.p0, piece.p1, a0), p2: handle(piece.p3, piece.p2, a3), p3: a3 });
        }
      }
      return chainToSubPath(out, sp.closed);
    }),
  };
}
