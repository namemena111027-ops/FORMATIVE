import type { Vec2 } from './vec';
import { distToSegment } from './vec';
import { type Cubic, cubicDerivative, cubicPoint, flattenCubic, isLineLike, subCubic } from './bezier';
import { getSegment, joinOpenSubpaths, reverseSubPath, segmentCount, type PathPoint, type SubPath } from './path';

/**
 * Join tool geometry (takeover §5.9): the user scrubs a stroke over open
 * paths, and on release —
 *
 * - **overhangs**: where two open paths (or the two ends of one) cross and
 *   the stroke crosses the parts beyond the crossing, those parts are cut
 *   off and the paths are joined at the crossing (a corner there); the rest
 *   of both paths is kept exactly (pieces of the original curves);
 * - **gaps**: otherwise, two open ends are joined when the stroke crosses
 *   the gap between them (a gap of at most six times the reach), or passes
 *   within the reach of both; the shortest such gap wins. When the
 *   lines the paths leave the ends along meet a little way ahead of both ends
 *   (no further than three times the gap), the ends are extended along those
 *   lines to that point and joined there (a corner, as when fixing a corner
 *   that was drawn short); otherwise a straight segment bridges the gap.
 *   The two ends of one path close it.
 *
 * Everything here is in one coordinate space (the caller uses world space).
 * A position on an open sub-path is u = segment index + t (0 … segments).
 */

/** a gap the stroke crosses is joined when it is at most this many reaches long */
export const MAX_GAP_REACHES = 6;

export interface JoinInput {
  key: string;
  /** an open sub-path */
  sp: SubPath;
}

export interface JoinResult {
  kind: 'trim' | 'gap';
  /** the sub-paths joined (the same key twice: the result is closed) */
  a: string;
  b: string;
  /** the joined sub-path: open, or closed when `a` = `b` */
  sub: SubPath;
  /** gap: whether the ends were extended to where they meet */
  extended?: boolean;
}

interface FlatU {
  x: number;
  y: number;
  u: number;
}

function flatten(sp: SubPath, tol: number): FlatU[] {
  const out: FlatU[] = [];
  const n = segmentCount(sp);
  for (let i = 0; i < n; i++) for (const p of flattenCubic(getSegment(sp, i), tol, [], i === 0)) out.push({ x: p.x, y: p.y, u: i + p.t });
  return out;
}

/** where segments p→q and r→s cross: fractions along each, or null */
function segX(p: Vec2, q: Vec2, r: Vec2, s: Vec2): { t: number; v: number } | null {
  const dx1 = q.x - p.x, dy1 = q.y - p.y, dx2 = s.x - r.x, dy2 = s.y - r.y;
  const den = dx1 * dy2 - dy1 * dx2;
  if (Math.abs(den) < 1e-15) return null;
  const ex = r.x - p.x, ey = r.y - p.y;
  const t = (ex * dy2 - ey * dx2) / den;
  const v = (ex * dy1 - ey * dx1) / den;
  return t >= 0 && t <= 1 && v >= 0 && v <= 1 ? { t, v } : null;
}

const boxesApart = (a: Vec2, b: Vec2, c: Vec2, d: Vec2) =>
  Math.max(a.x, b.x) < Math.min(c.x, d.x) || Math.max(c.x, d.x) < Math.min(a.x, b.x) || Math.max(a.y, b.y) < Math.min(c.y, d.y) || Math.max(c.y, d.y) < Math.min(a.y, b.y);

/** where the stroke crosses the path: position on the path and the point */
function crossings(F: FlatU[], S: ReadonlyArray<Vec2>): Array<{ u: number; at: Vec2 }> {
  const out: Array<{ u: number; at: Vec2 }> = [];
  for (let i = 0; i + 1 < F.length; i++) {
    for (let j = 0; j + 1 < S.length; j++) {
      if (boxesApart(F[i], F[i + 1], S[j], S[j + 1])) continue;
      const x = segX(F[i], F[i + 1], S[j], S[j + 1]);
      if (!x) continue;
      const u = F[i].u + (F[i + 1].u - F[i].u) * x.t;
      if (out.some((c) => Math.abs(c.u - u) < 1e-9)) continue;
      out.push({ u, at: { x: F[i].x + (F[i + 1].x - F[i].x) * x.t, y: F[i].y + (F[i + 1].y - F[i].y) * x.t } });
    }
  }
  return out;
}

const segOf = (sp: SubPath, u: number) => {
  const n = segmentCount(sp);
  const i = Math.max(0, Math.min(n - 1, Math.floor(u)));
  return { i, t: u - i };
};
export const pointAtU = (sp: SubPath, u: number): Vec2 => {
  const { i, t } = segOf(sp, u);
  return cubicPoint(getSegment(sp, i), t);
};

/** a few Newton steps on A(ua) = B(ub), staying on the same segments; the estimate when it does not converge */
function refine(A: SubPath, ua: number, B: SubPath, ub: number): { ua: number; ub: number } {
  const sa = segOf(A, ua), sb = segOf(B, ub);
  const ca = getSegment(A, sa.i), cb = getSegment(B, sb.i);
  let ta = sa.t, tb = sb.t;
  for (let k = 0; k < 12; k++) {
    const pa = cubicPoint(ca, ta), pb = cubicPoint(cb, tb);
    const fx = pa.x - pb.x, fy = pa.y - pb.y;
    if (Math.hypot(fx, fy) < 1e-10) break;
    const da = cubicDerivative(ca, ta), db = cubicDerivative(cb, tb);
    // J = [da, −db]; solve J·[δa, δb] = −f
    const det = da.x * -db.y - -db.x * da.y;
    if (Math.abs(det) < 1e-15) return { ua, ub };
    const dA = (-fx * -db.y - -db.x * -fy) / det;
    const dB = (da.x * -fy - -fx * da.y) / det;
    ta += dA;
    tb += dB;
    if (ta < -1e-6 || ta > 1 + 1e-6 || tb < -1e-6 || tb > 1 + 1e-6) return { ua, ub };
  }
  const pa = cubicPoint(ca, ta), pb = cubicPoint(cb, tb);
  if (Math.hypot(pa.x - pb.x, pa.y - pb.y) > 1e-6) return { ua, ub };
  return { ua: sa.i + Math.max(0, Math.min(1, ta)), ub: sb.i + Math.max(0, Math.min(1, tb)) };
}

/** where two open sub-paths cross (`same`: where one crosses itself, ua < ub), refined onto the curves */
function intersections(A: SubPath, FA: FlatU[], B: SubPath, FB: FlatU[], same: boolean): Array<{ ua: number; ub: number; at: Vec2 }> {
  const out: Array<{ ua: number; ub: number; at: Vec2 }> = [];
  for (let i = 0; i + 1 < FA.length; i++) {
    for (let j = same ? i + 2 : 0; j + 1 < FB.length; j++) {
      if (boxesApart(FA[i], FA[i + 1], FB[j], FB[j + 1])) continue;
      const x = segX(FA[i], FA[i + 1], FB[j], FB[j + 1]);
      if (!x) continue;
      const r = refine(A, FA[i].u + (FA[i + 1].u - FA[i].u) * x.t, B, FB[j].u + (FB[j + 1].u - FB[j].u) * x.v);
      if (same && r.ub - r.ua < 1e-6) continue;
      if (out.some((o) => Math.abs(o.ua - r.ua) < 1e-7 && Math.abs(o.ub - r.ub) < 1e-7)) continue;
      out.push({ ...r, at: pointAtU(A, r.ua) });
    }
  }
  return out;
}

/** the stretch of an open sub-path from u0 to u1 (u0 < u1), as exact pieces of its curves; null when too short */
export function sliceSubPath(sp: SubPath, u0: number, u1: number): SubPath | null {
  const n = segmentCount(sp);
  u0 = Math.max(0, u0);
  u1 = Math.min(n, u1);
  if (!(u1 - u0 > 1e-9)) return null;
  const pts: PathPoint[] = [];
  for (let i = Math.floor(u0); i < n && i < u1; i++) {
    const t0 = Math.max(0, u0 - i), t1 = Math.min(1, u1 - i);
    if (t1 - t0 <= 1e-12) continue;
    const c: Cubic = subCubic(getSegment(sp, i), t0, t1);
    if (!pts.length) pts.push({ x: c.p0.x, y: c.p0.y, inX: c.p0.x, inY: c.p0.y, outX: c.p1.x, outY: c.p1.y, kind: 'corner' });
    else {
      const last = pts[pts.length - 1];
      last.outX = c.p1.x;
      last.outY = c.p1.y;
    }
    // an original anchor keeps its kind; the cut ends are corners
    const kind = t1 === 1 && i + 1 < u1 ? sp.points[i + 1].kind : 'corner';
    pts.push({ x: c.p3.x, y: c.p3.y, inX: c.p2.x, inY: c.p2.y, outX: c.p3.x, outY: c.p3.y, kind });
  }
  return pts.length >= 2 ? { closed: false, points: pts } : null;
}

const segCount = (sp: SubPath) => segmentCount(sp);
const snapEnd = (sp: SubPath, at: Vec2, which: 'first' | 'last'): SubPath => {
  const pts = sp.points.map((p) => ({ ...p }));
  const k = which === 'first' ? 0 : pts.length - 1;
  const p = pts[k];
  pts[k] = { ...p, x: at.x, y: at.y, inX: p.inX + at.x - p.x, inY: p.inY + at.y - p.y, outX: p.outX + at.x - p.x, outY: p.outY + at.y - p.y, kind: 'corner' };
  return { closed: sp.closed, points: pts };
};

/** a closed sub-path from an open one whose first and last points coincide */
function closeCoincident(sp: SubPath): SubPath | null {
  const pts = sp.points.map((p) => ({ ...p }));
  if (pts.length < 3) return null;
  const last = pts.pop()!;
  pts[0] = { ...pts[0], inX: last.inX, inY: last.inY, kind: 'corner' };
  return pts.length >= 2 ? { closed: true, points: pts } : null;
}

function trimJoin(inputs: JoinInput[], S: ReadonlyArray<Vec2>, flatTol: number): JoinResult | null {
  const flats = inputs.map((x) => flatten(x.sp, flatTol));
  const cross = flats.map((F) => crossings(F, S));
  let best: { score: number; r: JoinResult } | null = null;
  const consider = (score: number, r: JoinResult | null) => {
    if (r && (!best || score < best.score)) best = { score, r };
  };
  for (let i = 0; i < inputs.length; i++) {
    if (!cross[i].length) continue;
    for (let j = i; j < inputs.length; j++) {
      if (!cross[j].length) continue;
      const A = inputs[i].sp, B = inputs[j].sp;
      const same = i === j;
      if (same && cross[i].length < 2) continue;
      for (const X of intersections(A, flats[i], B, flats[j], same)) {
        if (same) {
          // a path crossing itself: the stroke crosses both ends beyond the crossing → the loop between them, closed
          const before = cross[i].filter((c) => c.u < X.ua), after = cross[i].filter((c) => c.u > X.ub);
          if (!before.length || !after.length) continue;
          const d = (c: { at: Vec2 }) => Math.hypot(c.at.x - X.at.x, c.at.y - X.at.y);
          const loop = sliceSubPath(A, X.ua, X.ub);
          const closed = loop && closeCoincident(snapEnd(snapEnd(loop, X.at, 'first'), X.at, 'last'));
          consider(Math.min(...before.map(d)) + Math.min(...after.map(d)), closed && { kind: 'trim', a: inputs[i].key, b: inputs[i].key, sub: closed });
          continue;
        }
        for (const ca of cross[i]) {
          for (const cb of cross[j]) {
            if (Math.abs(ca.u - X.ua) < 1e-9 || Math.abs(cb.u - X.ub) < 1e-9) continue;
            // keep the part of each path on the other side of the crossing from where the stroke crossed it
            const keepA = ca.u > X.ua ? sliceSubPath(A, 0, X.ua) : sliceSubPath(A, X.ua, segCount(A));
            const keepB = cb.u > X.ub ? sliceSubPath(B, 0, X.ub) : sliceSubPath(B, X.ub, segCount(B));
            if (!keepA || !keepB) continue;
            const a2 = snapEnd(ca.u > X.ua ? keepA : reverseSubPath(keepA), X.at, 'last');
            const b2 = snapEnd(cb.u > X.ub ? reverseSubPath(keepB) : keepB, X.at, 'first');
            const score = Math.hypot(ca.at.x - X.at.x, ca.at.y - X.at.y) + Math.hypot(cb.at.x - X.at.x, cb.at.y - X.at.y);
            consider(score, { kind: 'trim', a: inputs[i].key, b: inputs[j].key, sub: joinOpenSubpaths(a2, b2) });
          }
        }
      }
    }
  }
  return (best as { r: JoinResult } | null)?.r ?? null;
}

/** the unit direction a path leaves its last point along (outward), or null */
function outwardAtEnd(sp: SubPath): Vec2 | null {
  const n = sp.points.length;
  const P = sp.points[n - 1];
  const cands: Vec2[] = [{ x: P.inX, y: P.inY }];
  for (let k = n - 2; k >= 0; k--) cands.push({ x: sp.points[k].outX, y: sp.points[k].outY }, sp.points[k]);
  for (const q of cands) {
    const l = Math.hypot(P.x - q.x, P.y - q.y);
    if (l > 1e-9) return { x: (P.x - q.x) / l, y: (P.y - q.y) / l };
  }
  return null;
}

/** move the last point along its straight last segment to `X`, or add `X` after it with a straight segment */
function extendEnd(sp: SubPath, X: Vec2): SubPath {
  const pts = sp.points.map((p) => ({ ...p }));
  const n = pts.length;
  const lastSeg = getSegment(sp, n - 2);
  if (isLineLike(lastSeg)) {
    pts[n - 1] = { x: X.x, y: X.y, inX: X.x, inY: X.y, outX: X.x, outY: X.y, kind: 'corner' };
    // the previous anchor's out handle was retracted (line-like), so the segment stays straight
  } else {
    const P = pts[n - 1];
    pts[n - 1] = { ...P, outX: P.x, outY: P.y };
    pts.push({ x: X.x, y: X.y, inX: X.x, inY: X.y, outX: X.x, outY: X.y, kind: 'corner' });
  }
  return { closed: false, points: pts };
}
const retractLastOut = (sp: SubPath): SubPath => {
  const pts = sp.points.map((p) => ({ ...p }));
  const P = pts[pts.length - 1];
  pts[pts.length - 1] = { ...P, outX: P.x, outY: P.y };
  return { closed: false, points: pts };
};

/** where the lines out of the two ends meet ahead of both, within `maxExt` of each; null otherwise */
function meeting(P: Vec2, dA: Vec2, Q: Vec2, dB: Vec2, maxExt: number): Vec2 | null {
  const den = dA.x * dB.y - dA.y * dB.x;
  if (Math.abs(den) < 0.02) return null; // (nearly) parallel
  const ex = Q.x - P.x, ey = Q.y - P.y;
  const s = (ex * dB.y - ey * dB.x) / den;
  const t = (ex * dA.y - ey * dA.x) / den;
  if (s < -1e-9 || t < -1e-9 || s > maxExt || t > maxExt) return null;
  return { x: P.x + dA.x * s, y: P.y + dA.y * s };
}

function polylineDistance(S: ReadonlyArray<Vec2>, p: Vec2): number {
  if (S.length === 1) return Math.hypot(S[0].x - p.x, S[0].y - p.y);
  let d = Infinity;
  for (let i = 0; i + 1 < S.length; i++) d = Math.min(d, distToSegment(p, S[i], S[i + 1]).d);
  return d;
}

/** does the stroke cross the segment p → q */
function strokeCrosses(S: ReadonlyArray<Vec2>, p: Vec2, q: Vec2): boolean {
  for (let j = 0; j + 1 < S.length; j++) if (!boxesApart(p, q, S[j], S[j + 1]) && segX(p, q, S[j], S[j + 1])) return true;
  return false;
}

function gapJoin(inputs: JoinInput[], S: ReadonlyArray<Vec2>, tol: number): JoinResult | null {
  const maxGap = MAX_GAP_REACHES * tol;
  const ends: Array<{ i: number; last: boolean; p: Vec2; near: boolean }> = [];
  inputs.forEach((x, i) => {
    const pts = x.sp.points;
    if (pts.length < 2) return;
    for (const last of [false, true]) {
      const p = pts[last ? pts.length - 1 : 0];
      const d = polylineDistance(S, p);
      if (d <= maxGap) ends.push({ i, last, p, near: d <= tol });
    }
  });
  const pairs: Array<{ a: (typeof ends)[number]; b: (typeof ends)[number]; d: number }> = [];
  for (let m = 0; m < ends.length; m++)
    for (let k = m + 1; k < ends.length; k++) {
      const a = ends[m], b = ends[k];
      const d = Math.hypot(a.p.x - b.p.x, a.p.y - b.p.y);
      if ((a.near && b.near) || (d <= maxGap && strokeCrosses(S, a.p, b.p))) pairs.push({ a, b, d });
    }
  pairs.sort((x, y) => x.d - y.d);
  for (const { a, b, d: gap } of pairs) {
    if (a.i === b.i) {
      // both ends of one path: close it
      const sp = inputs[a.i].sp;
      if (sp.points.length < 3) continue;
      const dEnd = outwardAtEnd(sp), dStart = outwardAtEnd(reverseSubPath(sp));
      const first = sp.points[0], lastP = sp.points[sp.points.length - 1];
      const X = gap > 1e-9 && dEnd && dStart ? meeting(lastP, dEnd, first, dStart, Math.max(3 * gap, 1e-6)) : null;
      let out: SubPath | null;
      if (gap <= 1e-9) out = closeCoincident(sp);
      else if (X) out = closeCoincident(reverseSubPath(extendEnd(reverseSubPath(extendEnd(sp, X)), X)));
      else {
        const pts = sp.points.map((p) => ({ ...p }));
        pts[0] = { ...pts[0], inX: pts[0].x, inY: pts[0].y };
        const L = pts.length - 1;
        pts[L] = { ...pts[L], outX: pts[L].x, outY: pts[L].y };
        out = { closed: true, points: pts };
      }
      if (out && out.points.length >= 3) return { kind: 'gap', a: inputs[a.i].key, b: inputs[a.i].key, sub: out, extended: !!X };
      continue;
    }
    // A ends at its joined end, B starts at its joined end
    const A = a.last ? inputs[a.i].sp : reverseSubPath(inputs[a.i].sp);
    const B = b.last ? reverseSubPath(inputs[b.i].sp) : inputs[b.i].sp;
    if (gap <= 1e-9) return { kind: 'gap', a: inputs[a.i].key, b: inputs[b.i].key, sub: joinOpenSubpaths(A, snapEnd(B, A.points[A.points.length - 1], 'first')), extended: false };
    const dA = outwardAtEnd(A), dB = outwardAtEnd(reverseSubPath(B));
    const X = dA && dB ? meeting(A.points[A.points.length - 1], dA, B.points[0], dB, 3 * gap) : null;
    const sub = X
      ? joinOpenSubpaths(extendEnd(A, X), reverseSubPath(extendEnd(reverseSubPath(B), X)))
      : joinOpenSubpaths(retractLastOut(A), reverseSubPath(retractLastOut(reverseSubPath(B))));
    return { kind: 'gap', a: inputs[a.i].key, b: inputs[b.i].key, sub, extended: !!X };
  }
  return null;
}

/**
 * What the Join tool does with this stroke over these open sub-paths:
 * `tol` is the reach (how near the stroke an end must be; a gap the stroke
 * crosses may be up to MAX_GAP_REACHES reaches long), `flatTol` how finely
 * curves are followed when looking for crossings. Null: nothing to join.
 */
export function joinAlongStroke(inputs: JoinInput[], S: ReadonlyArray<Vec2>, tol: number, flatTol = tol / 50): JoinResult | null {
  const open = inputs.filter((x) => !x.sp.closed && segmentCount(x.sp) > 0);
  if (!open.length || !S.length) return null;
  return (S.length >= 2 ? trimJoin(open, S, flatTol) : null) ?? gapJoin(open, S, tol);
}
