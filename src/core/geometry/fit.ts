import type { Vec2 } from './vec';
import type { Cubic } from './bezier';
import { cubicPoint } from './bezier';
import type { PathPoint, SubPath } from './path';
import { corner } from './path';

/**
 * Philip J. Schneider's least-squares Bézier curve fitting ("An Algorithm for
 * Automatically Fitting Digitized Curves", Graphics Gems 1990).
 * Used by Simplify, pencil smoothing and polygon → curve reconstruction.
 */
export function fitCubics(points: Vec2[], maxError: number): Cubic[] {
  const pts = dedupe(points);
  if (pts.length < 2) return [];
  if (pts.length === 2) {
    const d = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y) / 3;
    const t = norm(sub(pts[1], pts[0]));
    return [{ p0: pts[0], p1: add(pts[0], mul(t, d)), p2: sub(pts[1], mul(t, d)), p3: pts[1] }];
  }
  const tHat1 = norm(sub(pts[1], pts[0]));
  const tHat2 = norm(sub(pts[pts.length - 2], pts[pts.length - 1]));
  const out: Cubic[] = [];
  fitCubic(pts, 0, pts.length - 1, tHat1, tHat2, maxError, out, 0);
  return out;
}

const add = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x + b.x, y: a.y + b.y });
const sub = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x - b.x, y: a.y - b.y });
const mul = (a: Vec2, s: number): Vec2 => ({ x: a.x * s, y: a.y * s });
const dotp = (a: Vec2, b: Vec2): number => a.x * b.x + a.y * b.y;
const norm = (a: Vec2): Vec2 => {
  const l = Math.hypot(a.x, a.y);
  return l > 1e-12 ? { x: a.x / l, y: a.y / l } : { x: 0, y: 0 };
};

function dedupe(points: Vec2[]): Vec2[] {
  const out: Vec2[] = [];
  for (const p of points) {
    const l = out[out.length - 1];
    if (!l || Math.hypot(l.x - p.x, l.y - p.y) > 1e-9) out.push(p);
  }
  return out;
}

function fitCubic(d: Vec2[], first: number, last: number, tHat1: Vec2, tHat2: Vec2, error: number, out: Cubic[], depth: number): void {
  const nPts = last - first + 1;
  if (nPts === 2 || depth > 32) {
    const dist = Math.hypot(d[last].x - d[first].x, d[last].y - d[first].y) / 3;
    out.push({ p0: d[first], p1: add(d[first], mul(tHat1, dist)), p2: add(d[last], mul(tHat2, dist)), p3: d[last] });
    return;
  }
  let u = chordLengthParameterize(d, first, last);
  let bez = generateBezier(d, first, last, u, tHat1, tHat2);
  let { maxError, splitPoint } = computeMaxError(d, first, last, bez, u);
  if (maxError < error) {
    out.push(bez);
    return;
  }
  const iterationError = error * 4;
  if (maxError < iterationError) {
    for (let i = 0; i < 20; i++) {
      const uPrime = reparameterize(d, first, last, u, bez);
      bez = generateBezier(d, first, last, uPrime, tHat1, tHat2);
      ({ maxError, splitPoint } = computeMaxError(d, first, last, bez, uPrime));
      if (maxError < error) {
        out.push(bez);
        return;
      }
      u = uPrime;
    }
  }
  splitPoint = Math.max(first + 1, Math.min(last - 1, splitPoint));
  const tHatCenter = norm(sub(d[splitPoint - 1], d[splitPoint + 1]));
  fitCubic(d, first, splitPoint, tHat1, tHatCenter, error, out, depth + 1);
  fitCubic(d, splitPoint, last, mul(tHatCenter, -1), tHat2, error, out, depth + 1);
}

function generateBezier(d: Vec2[], first: number, last: number, u: number[], tHat1: Vec2, tHat2: Vec2): Cubic {
  const n = last - first + 1;
  const C = [
    [0, 0],
    [0, 0],
  ];
  const X = [0, 0];
  const p0 = d[first];
  const p3 = d[last];
  for (let i = 0; i < n; i++) {
    const t = u[i];
    const mt = 1 - t;
    const b0 = mt * mt * mt;
    const b1 = 3 * t * mt * mt;
    const b2 = 3 * t * t * mt;
    const b3 = t * t * t;
    const a1 = mul(tHat1, b1);
    const a2 = mul(tHat2, b2);
    C[0][0] += dotp(a1, a1);
    C[0][1] += dotp(a1, a2);
    C[1][1] += dotp(a2, a2);
    const tmp = sub(d[first + i], add(add(mul(p0, b0), mul(p0, b1)), add(mul(p3, b2), mul(p3, b3))));
    X[0] += dotp(a1, tmp);
    X[1] += dotp(a2, tmp);
  }
  C[1][0] = C[0][1];
  const detC0C1 = C[0][0] * C[1][1] - C[1][0] * C[0][1];
  const detC0X = C[0][0] * X[1] - C[1][0] * X[0];
  const detXC1 = X[0] * C[1][1] - X[1] * C[0][1];
  let alphaL = detC0C1 === 0 ? 0 : detXC1 / detC0C1;
  let alphaR = detC0C1 === 0 ? 0 : detC0X / detC0C1;
  const segLength = Math.hypot(p3.x - p0.x, p3.y - p0.y);
  const epsilon = 1e-6 * segLength;
  if (alphaL < epsilon || alphaR < epsilon) {
    alphaL = alphaR = segLength / 3;
  }
  return { p0, p1: add(p0, mul(tHat1, alphaL)), p2: add(p3, mul(tHat2, alphaR)), p3 };
}

function reparameterize(d: Vec2[], first: number, last: number, u: number[], bez: Cubic): number[] {
  const out: number[] = [];
  for (let i = first; i <= last; i++) out.push(newtonRoot(bez, d[i], u[i - first]));
  return out;
}

function newtonRoot(q: Cubic, p: Vec2, u: number): number {
  const q1 = [mul(sub(q.p1, q.p0), 3), mul(sub(q.p2, q.p1), 3), mul(sub(q.p3, q.p2), 3)];
  const q2 = [mul(sub(q1[1], q1[0]), 2), mul(sub(q1[2], q1[1]), 2)];
  const qu = cubicPoint(q, u);
  const mt = 1 - u;
  const q1u = add(add(mul(q1[0], mt * mt), mul(q1[1], 2 * mt * u)), mul(q1[2], u * u));
  const q2u = add(mul(q2[0], mt), mul(q2[1], u));
  const num = (qu.x - p.x) * q1u.x + (qu.y - p.y) * q1u.y;
  const den = q1u.x * q1u.x + q1u.y * q1u.y + (qu.x - p.x) * q2u.x + (qu.y - p.y) * q2u.y;
  if (den === 0) return u;
  const r = u - num / den;
  return Math.min(1, Math.max(0, r));
}

function chordLengthParameterize(d: Vec2[], first: number, last: number): number[] {
  const u = [0];
  for (let i = first + 1; i <= last; i++) u.push(u[u.length - 1] + Math.hypot(d[i].x - d[i - 1].x, d[i].y - d[i - 1].y));
  const total = u[u.length - 1] || 1;
  return u.map((v) => v / total);
}

function computeMaxError(d: Vec2[], first: number, last: number, bez: Cubic, u: number[]): { maxError: number; splitPoint: number } {
  let maxDist = 0;
  let splitPoint = Math.floor((last - first + 1) / 2) + first;
  for (let i = first + 1; i < last; i++) {
    const p = cubicPoint(bez, u[i - first]);
    const dist = (p.x - d[i].x) ** 2 + (p.y - d[i].y) ** 2;
    if (dist >= maxDist) {
      maxDist = dist;
      splitPoint = i;
    }
  }
  return { maxError: Math.sqrt(maxDist), splitPoint };
}

/** Indices of polyline vertices whose turning angle exceeds the threshold (corners). */
export function findCorners(points: Vec2[], closed: boolean, angleDeg = 35): number[] {
  const cos = Math.cos((angleDeg * Math.PI) / 180);
  const n = points.length;
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    if (!closed && (i === 0 || i === n - 1)) {
      out.push(i);
      continue;
    }
    const a = points[(i - 1 + n) % n];
    const b = points[i];
    const c = points[(i + 1) % n];
    const u = norm(sub(b, a));
    const v = norm(sub(c, b));
    if (dotp(u, v) < cos) out.push(i);
  }
  return out;
}

/** Fit a polyline (optionally closed) into a SubPath of cubic Béziers, honoring corners. */
export function fitPolylineToSubPath(points: Vec2[], closed: boolean, maxError: number, cornerAngleDeg = 35): SubPath {
  const pts = dedupe(points);
  if (closed && pts.length > 1) {
    const f = pts[0];
    const l = pts[pts.length - 1];
    if (Math.hypot(f.x - l.x, f.y - l.y) < 1e-9) pts.pop();
  }
  if (pts.length < 2) return { closed: false, points: pts.map((p) => corner(p.x, p.y)) };
  let corners = findCorners(pts, closed, cornerAngleDeg);
  // A polygon edge much longer than its neighbours is a straight edge of the
  // original shape (flattening subdivides curves into short pieces). Keep it as
  // an exact line by anchoring both ends; fitting across it would bulge.
  const n = pts.length;
  const segLen = (i: number) => Math.hypot(pts[(i + 1) % n].x - pts[i].x, pts[(i + 1) % n].y - pts[i].y);
  const extra: number[] = [];
  const last = closed ? n : n - 1;
  for (let i = 0; i < last; i++) {
    const L = segLen(i);
    const prev = closed || i > 0 ? segLen((i - 1 + n) % n) : 0;
    const next = closed || i + 1 < n - 1 ? segLen((i + 1) % n) : 0;
    if (L > Math.max(1, 20 * maxError) && L > 3 * prev && L > 3 * next) extra.push(i, (i + 1) % n);
  }
  if (extra.length) corners = [...new Set([...corners, ...extra.filter((i) => closed || (i > 0 && i < n - 1))])].sort((a, b) => a - b);
  let ring = pts;
  if (closed) {
    if (corners.length === 0) {
      // smooth closed curve: start anywhere, fit as one run with wrap-around
      corners = [0];
    }
    // rotate so that the ring starts at a corner
    const s = corners[0];
    ring = [...pts.slice(s), ...pts.slice(0, s)];
    corners = corners.map((c) => (c - s + pts.length) % pts.length).sort((a, b) => a - b);
  }
  const runs: Vec2[][] = [];
  const cs = closed ? [...corners, ring.length] : corners;
  for (let k = 0; k < cs.length - 1; k++) {
    const a = cs[k];
    const b = cs[k + 1];
    const run = [];
    for (let i = a; i <= b; i++) run.push(ring[i % ring.length]);
    runs.push(run);
  }
  const cubics: Cubic[] = [];
  for (const run of runs) {
    if (run.length === 2) {
      cubics.push({ p0: run[0], p1: { ...run[0] }, p2: { ...run[1] }, p3: run[1] });
    } else if (isStraight(run, maxError)) {
      const a = run[0];
      const b = run[run.length - 1];
      cubics.push({ p0: a, p1: { ...a }, p2: { ...b }, p3: b });
    } else cubics.push(...fitCubics(densify(run, Math.max(0.5, 20 * maxError)), maxError));
  }
  return cubicsToSubPath(cubics, closed);
}

/** Insert points so no segment is longer than `maxSeg`: the fitter measures its error at the data points only. */
function densify(run: Vec2[], maxSeg: number): Vec2[] {
  const out: Vec2[] = [run[0]];
  for (let i = 1; i < run.length; i++) {
    const a = run[i - 1], b = run[i];
    const k = Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / maxSeg);
    for (let j = 1; j < k; j++) out.push({ x: a.x + ((b.x - a.x) * j) / k, y: a.y + ((b.y - a.y) * j) / k });
    out.push(b);
  }
  return out;
}

function isStraight(run: Vec2[], tol: number): boolean {
  const a = run[0];
  const b = run[run.length - 1];
  const l = Math.hypot(b.x - a.x, b.y - a.y);
  if (l < 1e-9) return false;
  for (const p of run) {
    const dd = Math.abs((b.x - a.x) * (a.y - p.y) - (a.x - p.x) * (b.y - a.y)) / l;
    if (dd > tol) return false;
  }
  return true;
}

/** Chain cubics into a SubPath; anchors with collinear handles become 'smooth'. */
export function cubicsToSubPath(cubics: Cubic[], closed: boolean): SubPath {
  const pts: PathPoint[] = [];
  cubics.forEach((c, i) => {
    if (i === 0) pts.push({ x: c.p0.x, y: c.p0.y, inX: c.p0.x, inY: c.p0.y, outX: c.p1.x, outY: c.p1.y, kind: 'corner' });
    else {
      const lp = pts[pts.length - 1];
      lp.outX = c.p1.x;
      lp.outY = c.p1.y;
    }
    pts.push({ x: c.p3.x, y: c.p3.y, inX: c.p2.x, inY: c.p2.y, outX: c.p3.x, outY: c.p3.y, kind: 'corner' });
  });
  if (closed && pts.length > 1) {
    const f = pts[0];
    const l = pts[pts.length - 1];
    if (Math.hypot(f.x - l.x, f.y - l.y) < 1e-6) {
      f.inX = l.inX;
      f.inY = l.inY;
      pts.pop();
    }
  }
  for (const p of pts) {
    const ax = p.x - p.inX;
    const ay = p.y - p.inY;
    const bx = p.outX - p.x;
    const by = p.outY - p.y;
    const la = Math.hypot(ax, ay);
    const lb = Math.hypot(bx, by);
    if (la > 1e-9 && lb > 1e-9 && Math.abs(ax * by - ay * bx) / (la * lb) < 0.02 && ax * bx + ay * by > 0) p.kind = 'smooth';
  }
  return { closed, points: pts };
}
