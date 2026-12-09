import type { Vec2 } from './vec';
import { BoundsBuilder, type Rect } from './rect';

/** A cubic Bézier segment p0 → p3 with control points p1, p2. */
export interface Cubic {
  p0: Vec2;
  p1: Vec2;
  p2: Vec2;
  p3: Vec2;
}

export function cubicPoint(c: Cubic, t: number): Vec2 {
  const mt = 1 - t;
  const a = mt * mt * mt;
  const b = 3 * mt * mt * t;
  const cc = 3 * mt * t * t;
  const d = t * t * t;
  return {
    x: a * c.p0.x + b * c.p1.x + cc * c.p2.x + d * c.p3.x,
    y: a * c.p0.y + b * c.p1.y + cc * c.p2.y + d * c.p3.y,
  };
}

export function cubicDerivative(c: Cubic, t: number): Vec2 {
  const mt = 1 - t;
  const a = 3 * mt * mt;
  const b = 6 * mt * t;
  const d = 3 * t * t;
  return {
    x: a * (c.p1.x - c.p0.x) + b * (c.p2.x - c.p1.x) + d * (c.p3.x - c.p2.x),
    y: a * (c.p1.y - c.p0.y) + b * (c.p2.y - c.p1.y) + d * (c.p3.y - c.p2.y),
  };
}

export function cubicSecondDerivative(c: Cubic, t: number): Vec2 {
  const mt = 1 - t;
  return {
    x: 6 * mt * (c.p2.x - 2 * c.p1.x + c.p0.x) + 6 * t * (c.p3.x - 2 * c.p2.x + c.p1.x),
    y: 6 * mt * (c.p2.y - 2 * c.p1.y + c.p0.y) + 6 * t * (c.p3.y - 2 * c.p2.y + c.p1.y),
  };
}

/** Unit tangent; falls back to chord direction for degenerate handles. */
export function cubicTangent(c: Cubic, t: number): Vec2 {
  let d = cubicDerivative(c, t);
  if (Math.hypot(d.x, d.y) < 1e-9) {
    // degenerate at endpoints when a handle coincides with its anchor
    d = cubicDerivative(c, Math.min(1, Math.max(0, t + (t < 0.5 ? 1e-3 : -1e-3))));
    if (Math.hypot(d.x, d.y) < 1e-9) d = { x: c.p3.x - c.p0.x, y: c.p3.y - c.p0.y };
  }
  const l = Math.hypot(d.x, d.y) || 1;
  return { x: d.x / l, y: d.y / l };
}

/** de Casteljau split at t. */
export function splitCubic(c: Cubic, t: number): [Cubic, Cubic] {
  const l = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
  const p01 = l(c.p0, c.p1);
  const p12 = l(c.p1, c.p2);
  const p23 = l(c.p2, c.p3);
  const p012 = l(p01, p12);
  const p123 = l(p12, p23);
  const m = l(p012, p123);
  return [
    { p0: c.p0, p1: p01, p2: p012, p3: m },
    { p0: m, p1: p123, p2: p23, p3: c.p3 },
  ];
}

/** Sub-curve between t0 and t1 (t0 < t1). */
export function subCubic(c: Cubic, t0: number, t1: number): Cubic {
  if (t0 <= 0 && t1 >= 1) return c;
  if (t0 > t1) {
    const r = subCubic(c, t1, t0);
    return { p0: r.p3, p1: r.p2, p2: r.p1, p3: r.p0 };
  }
  let right = t0 > 0 ? splitCubic(c, t0)[1] : c;
  if (t1 < 1) {
    const tt = (t1 - t0) / (1 - t0);
    right = splitCubic(right, tt)[0];
  }
  return right;
}

function quadRoots(a: number, b: number, c: number): number[] {
  if (Math.abs(a) < 1e-12) {
    if (Math.abs(b) < 1e-12) return [];
    return [-c / b];
  }
  const disc = b * b - 4 * a * c;
  if (disc < 0) return [];
  const sq = Math.sqrt(disc);
  return [(-b + sq) / (2 * a), (-b - sq) / (2 * a)];
}

/** Tight bounding box using derivative roots. */
export function cubicBounds(c: Cubic): Rect {
  const bb = new BoundsBuilder().addPoint(c.p0).addPoint(c.p3);
  const axes: Array<'x' | 'y'> = ['x', 'y'];
  for (const k of axes) {
    const a = -c.p0[k] + 3 * c.p1[k] - 3 * c.p2[k] + c.p3[k];
    const b = 2 * (c.p0[k] - 2 * c.p1[k] + c.p2[k]);
    const cc = c.p1[k] - c.p0[k];
    // B'(t)/3 = a t^2 + b t + cc
    for (const t of quadRoots(a, b, cc)) {
      if (t > 0 && t < 1) bb.addPoint(cubicPoint(c, t));
    }
  }
  return bb.rect()!;
}

export function isLineLike(c: Cubic, eps = 1e-9): boolean {
  return (
    Math.abs(c.p1.x - c.p0.x) < eps && Math.abs(c.p1.y - c.p0.y) < eps &&
    Math.abs(c.p2.x - c.p3.x) < eps && Math.abs(c.p2.y - c.p3.y) < eps
  );
}

/** Max distance of control points from the chord — a flatness bound. */
function flatness(c: Cubic): number {
  const ux = 3 * c.p1.x - 2 * c.p0.x - c.p3.x;
  const uy = 3 * c.p1.y - 2 * c.p0.y - c.p3.y;
  const vx = 3 * c.p2.x - c.p0.x - 2 * c.p3.x;
  const vy = 3 * c.p2.y - c.p0.y - 2 * c.p3.y;
  return Math.sqrt(Math.max(ux * ux, vx * vx) + Math.max(uy * uy, vy * vy)) / 4;
}

export interface FlatPoint {
  x: number;
  y: number;
  t: number;
}

/**
 * Adaptive flattening: the polyline deviates from the curve by at most `tol`.
 * Includes t parameters so callers can map polyline vertices back to the curve.
 * The first point (t=0) is included only if includeStart.
 */
export function flattenCubic(c: Cubic, tol: number, out: FlatPoint[] = [], includeStart = true): FlatPoint[] {
  if (includeStart) out.push({ x: c.p0.x, y: c.p0.y, t: 0 });
  if (isLineLike(c)) {
    out.push({ x: c.p3.x, y: c.p3.y, t: 1 });
    return out;
  }
  const rec = (seg: Cubic, t0: number, t1: number, depth: number) => {
    if (depth > 16 || flatness(seg) <= tol) {
      out.push({ x: seg.p3.x, y: seg.p3.y, t: t1 });
      return;
    }
    const [l, r] = splitCubic(seg, 0.5);
    const tm = (t0 + t1) / 2;
    rec(l, t0, tm, depth + 1);
    rec(r, tm, t1, depth + 1);
  };
  rec(c, 0, 1, 0);
  return out;
}

// 16-point Gauss–Legendre abscissae/weights on [-1,1]
const GL_X = [
  -0.0950125098376374, 0.0950125098376374, -0.2816035507792589, 0.2816035507792589, -0.4580167776572274,
  0.4580167776572274, -0.6178762444026438, 0.6178762444026438, -0.755404408355003, 0.755404408355003,
  -0.8656312023878318, 0.8656312023878318, -0.9445750230732326, 0.9445750230732326, -0.9894009349916499,
  0.9894009349916499,
];
const GL_W = [
  0.1894506104550685, 0.1894506104550685, 0.1826034150449236, 0.1826034150449236, 0.1691565193950025,
  0.1691565193950025, 0.1495959888165767, 0.1495959888165767, 0.1246289712555339, 0.1246289712555339,
  0.0951585116824928, 0.0951585116824928, 0.0622535239386479, 0.0622535239386479, 0.0271524594117541,
  0.0271524594117541,
];

/** Arc length from 0 to t via Gauss–Legendre quadrature (subdivided for accuracy). */
export function cubicLength(c: Cubic, t = 1): number {
  // a straight segment with its handles on its anchors runs p0 + (3t² − 2t³)(p3 − p0): not linear in t
  if (isLineLike(c)) return Math.hypot(c.p3.x - c.p0.x, c.p3.y - c.p0.y) * (t >= 1 ? 1 : t * t * (3 - 2 * t));
  const pieces = 4;
  let sum = 0;
  for (let k = 0; k < pieces; k++) {
    const a = (t * k) / pieces;
    const b = (t * (k + 1)) / pieces;
    const half = (b - a) / 2;
    const mid = (a + b) / 2;
    for (let i = 0; i < GL_X.length; i++) {
      const d = cubicDerivative(c, mid + half * GL_X[i]);
      sum += GL_W[i] * Math.hypot(d.x, d.y) * half;
    }
  }
  return sum;
}

/** Parameter t at which the arc length equals `s` (bisection + Newton). */
export function cubicTAtLength(c: Cubic, s: number, total = cubicLength(c)): number {
  if (s <= 0) return 0;
  if (s >= total) return 1;
  let t = s / total;
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 24; i++) {
    const l = cubicLength(c, t);
    const err = l - s;
    if (Math.abs(err) < 1e-7 * Math.max(1, total)) break;
    if (err > 0) hi = t;
    else lo = t;
    const d = cubicDerivative(c, t);
    const sp = Math.hypot(d.x, d.y);
    let next = sp > 1e-9 ? t - err / sp : (lo + hi) / 2;
    if (!(next > lo && next < hi)) next = (lo + hi) / 2;
    t = next;
  }
  return t;
}

/** Closest point on the cubic to p: coarse sampling then Newton refinement. */
export function cubicNearest(c: Cubic, p: Vec2, samples = 24): { t: number; point: Vec2; distance: number } {
  let bestT = 0;
  let bestD = Infinity;
  for (let i = 0; i <= samples; i++) {
    const t = i / samples;
    const q = cubicPoint(c, t);
    const d = (q.x - p.x) ** 2 + (q.y - p.y) ** 2;
    if (d < bestD) {
      bestD = d;
      bestT = t;
    }
  }
  let t = bestT;
  for (let i = 0; i < 8; i++) {
    const q = cubicPoint(c, t);
    const d1 = cubicDerivative(c, t);
    const d2 = cubicSecondDerivative(c, t);
    const dx = q.x - p.x;
    const dy = q.y - p.y;
    const num = dx * d1.x + dy * d1.y;
    const den = d1.x * d1.x + d1.y * d1.y + dx * d2.x + dy * d2.y;
    if (Math.abs(den) < 1e-12) break;
    const nt = Math.min(1, Math.max(0, t - num / den));
    if (Math.abs(nt - t) < 1e-10) {
      t = nt;
      break;
    }
    t = nt;
  }
  const point = cubicPoint(c, t);
  const distance = Math.hypot(point.x - p.x, point.y - p.y);
  if (distance * distance > bestD) {
    const q = cubicPoint(c, bestT);
    return { t: bestT, point: q, distance: Math.sqrt(bestD) };
  }
  return { t, point, distance };
}

/** Convert a quadratic Bézier to an exact cubic. */
export function quadToCubic(p0: Vec2, q: Vec2, p3: Vec2): Cubic {
  return {
    p0,
    p1: { x: p0.x + (2 / 3) * (q.x - p0.x), y: p0.y + (2 / 3) * (q.y - p0.y) },
    p2: { x: p3.x + (2 / 3) * (q.x - p3.x), y: p3.y + (2 / 3) * (q.y - p3.y) },
    p3,
  };
}

export function lineCubic(a: Vec2, b: Vec2): Cubic {
  return { p0: a, p1: { ...a }, p2: { ...b }, p3: b };
}

/** Kappa constant for approximating a quarter circle with a cubic. */
export const KAPPA = 0.5522847498307936;

/**
 * Approximate an elliptical arc (center parametrization) with cubic segments,
 * each spanning at most 90°.
 */
export function arcToCubics(cx: number, cy: number, rx: number, ry: number, phi: number, theta1: number, dTheta: number): Cubic[] {
  const segs = Math.max(1, Math.ceil(Math.abs(dTheta) / (Math.PI / 2) - 1e-9));
  const delta = dTheta / segs;
  const k = (4 / 3) * Math.tan(delta / 4);
  const cosPhi = Math.cos(phi);
  const sinPhi = Math.sin(phi);
  const map = (x: number, y: number): Vec2 => ({ x: cx + x * cosPhi - y * sinPhi, y: cy + x * sinPhi + y * cosPhi });
  const out: Cubic[] = [];
  let t = theta1;
  for (let i = 0; i < segs; i++) {
    const c1 = Math.cos(t);
    const s1 = Math.sin(t);
    const t2 = t + delta;
    const c2 = Math.cos(t2);
    const s2 = Math.sin(t2);
    out.push({
      p0: map(rx * c1, ry * s1),
      p1: map(rx * (c1 - k * s1), ry * (s1 + k * c1)),
      p2: map(rx * (c2 + k * s2), ry * (s2 - k * c2)),
      p3: map(rx * c2, ry * s2),
    });
    t = t2;
  }
  return out;
}

/** SVG endpoint arc → cubics (per SVG spec F.6.5). */
export function svgArcToCubics(
  x1: number, y1: number, rx: number, ry: number, phiDeg: number, largeArc: boolean, sweep: boolean, x2: number, y2: number,
): Cubic[] {
  if (x1 === x2 && y1 === y2) return [];
  rx = Math.abs(rx);
  ry = Math.abs(ry);
  if (rx === 0 || ry === 0) return [lineCubic({ x: x1, y: y1 }, { x: x2, y: y2 })];
  const phi = (phiDeg * Math.PI) / 180;
  const cosPhi = Math.cos(phi);
  const sinPhi = Math.sin(phi);
  const dx = (x1 - x2) / 2;
  const dy = (y1 - y2) / 2;
  const x1p = cosPhi * dx + sinPhi * dy;
  const y1p = -sinPhi * dx + cosPhi * dy;
  const lambda = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
  if (lambda > 1) {
    const s = Math.sqrt(lambda);
    rx *= s;
    ry *= s;
  }
  const num = rx * rx * ry * ry - rx * rx * y1p * y1p - ry * ry * x1p * x1p;
  const den = rx * rx * y1p * y1p + ry * ry * x1p * x1p;
  let coef = Math.sqrt(Math.max(0, num / den));
  if (largeArc === sweep) coef = -coef;
  const cxp = (coef * rx * y1p) / ry;
  const cyp = (-coef * ry * x1p) / rx;
  const cx = cosPhi * cxp - sinPhi * cyp + (x1 + x2) / 2;
  const cy = sinPhi * cxp + cosPhi * cyp + (y1 + y2) / 2;
  const ang = (ux: number, uy: number, vx: number, vy: number) => {
    const a = Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
    return a;
  };
  const theta1 = ang(1, 0, (x1p - cxp) / rx, (y1p - cyp) / ry);
  let dTheta = ang((x1p - cxp) / rx, (y1p - cyp) / ry, (-x1p - cxp) / rx, (-y1p - cyp) / ry);
  if (!sweep && dTheta > 0) dTheta -= 2 * Math.PI;
  else if (sweep && dTheta < 0) dTheta += 2 * Math.PI;
  const cubics = arcToCubics(cx, cy, rx, ry, phi, theta1, dTheta);
  // snap endpoints exactly
  if (cubics.length) {
    cubics[0].p0 = { x: x1, y: y1 };
    cubics[cubics.length - 1].p3 = { x: x2, y: y2 };
  }
  return cubics;
}
