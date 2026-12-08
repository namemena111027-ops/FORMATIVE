import type { Vec2 } from './vec';
import { getSegment, reverseSubPath, segmentCount, subPathLength, type PathPoint, type SubPath } from './path';
import { cubicNearest } from './bezier';
import { fitPolylineToSubPath } from './fit';
import { pointAtU, sliceSubPath } from './join';

/**
 * Pencil "Edit selected paths" (takeover §5.3) and straight stretches drawn
 * with Alt. All geometry here is in one space (the editor passes world
 * space); `reach` is how near the pencil must start or end to a path.
 *
 * A stroke that starts at an end of a selected open path extends it; if it
 * then ends at the path's other end the path is closed, and if it ends at an
 * end of another selected open path the two are joined into one. A stroke
 * that starts and ends on a selected path redraws the stretch between (on a
 * closed path, the shorter of the two stretches); one that starts on an open
 * path and ends away from it redraws the path from there on, in the
 * direction the stroke sets off. The new stretch meets the old path at
 * corners. A stroke that ends where it started (within reach) is a shape of
 * its own and edits nothing.
 */

export interface PencilTarget {
  key: string;
  sp: SubPath;
}

export interface PencilEditResult {
  kind: 'extend' | 'close' | 'join' | 'redraw';
  /** the edited sub-path */
  key: string;
  sub: SubPath;
  /** join: the other sub-path, now part of `sub` */
  joined?: string;
}

/** one stretch of a pencil stroke: freehand samples, or (Alt held) a straight line from its first to its last point */
export interface PencilRun {
  straight: boolean;
  pts: Vec2[];
}

const corner = (p: Vec2): PathPoint => ({ x: p.x, y: p.y, inX: p.x, inY: p.y, outX: p.x, outY: p.y, kind: 'corner' });

/** `a` followed by `b` (b starts where a ends): the joint is a corner keeping a's in handle and b's out handle */
export function concatSubPaths(a: SubPath | null, b: SubPath | null): SubPath | null {
  if (!a || a.points.length < 1) return b;
  if (!b || b.points.length < 1) return a;
  const pts = a.points.map((p) => ({ ...p }));
  const last = pts[pts.length - 1], first = b.points[0];
  pts[pts.length - 1] = { ...last, outX: first.outX - first.x + last.x, outY: first.outY - first.y + last.y, kind: 'corner' };
  for (const p of b.points.slice(1)) pts.push({ ...p });
  return { closed: false, points: pts };
}

/** close an open path whose last anchor is (nearly) its first: the two become one corner */
export function closeLoop(sp: SubPath): SubPath | null {
  if (sp.points.length < 3) return null;
  const pts = sp.points.map((p) => ({ ...p }));
  const last = pts.pop()!;
  const f = pts[0];
  pts[0] = { ...f, inX: last.inX - last.x + f.x, inY: last.inY - last.y + f.y, kind: 'corner' };
  return { closed: true, points: pts };
}

/** move an anchor (with its handles) onto `p` */
function moveAnchor(q: PathPoint, p: Vec2): PathPoint {
  const dx = p.x - q.x, dy = p.y - q.y;
  return { ...q, x: p.x, y: p.y, inX: q.inX + dx, inY: q.inY + dy, outX: q.outX + dx, outY: q.outY + dy };
}

/** the stroke with its first and/or last anchor moved onto the given points */
function snap(S: SubPath, start: Vec2 | null, end: Vec2 | null): SubPath {
  const pts = S.points.slice();
  if (start) pts[0] = moveAnchor(pts[0], start);
  if (end) pts[pts.length - 1] = moveAnchor(pts[pts.length - 1], end);
  return { closed: false, points: pts };
}

/** the stretch of a closed sub-path from u0 forwards to u1, across its start when u1 < u0 */
function arc(sp: SubPath, u0: number, u1: number): SubPath | null {
  if (u1 >= u0) return sliceSubPath(sp, u0, u1);
  return concatSubPaths(sliceSubPath(sp, u0, segmentCount(sp)), sliceSubPath(sp, 0, u1));
}

/** the nearest point of a sub-path: its parameter u (segment index + t) and distance */
export function nearestU(sp: SubPath, p: Vec2): { u: number; distance: number } {
  let best = { u: 0, distance: Infinity };
  const n = segmentCount(sp);
  for (let i = 0; i < n; i++) {
    const r = cubicNearest(getSegment(sp, i), p, 32);
    if (r.distance < best.distance) best = { u: i + r.t, distance: r.distance };
  }
  if (!n && sp.points.length) best = { u: 0, distance: Math.hypot(sp.points[0].x - p.x, sp.points[0].y - p.y) };
  return best;
}

const dist = (a: Vec2, b: Vec2) => Math.hypot(a.x - b.x, a.y - b.y);
const ends = (sp: SubPath) => [sp.points[0], sp.points[sp.points.length - 1]] as const;

/** the open end (of any target but `skip`) nearest to p within reach */
function nearEnd(targets: PencilTarget[], p: Vec2, reach: number, skip?: string): { t: PencilTarget; atStart: boolean } | null {
  let best: { t: PencilTarget; atStart: boolean; d: number } | null = null;
  for (const t of targets) {
    if (t.sp.closed || t.key === skip || t.sp.points.length < 2) continue;
    const [a, b] = ends(t.sp);
    for (const [q, atStart] of [[a, true], [b, false]] as const) {
      const d = dist(q, p);
      if (d <= reach && (!best || d < best.d)) best = { t, atStart, d };
    }
  }
  return best;
}

/** the target whose line passes nearest to p within reach */
function nearLine(targets: PencilTarget[], p: Vec2, reach: number): { t: PencilTarget; u: number } | null {
  let best: { t: PencilTarget; u: number; d: number } | null = null;
  for (const t of targets) {
    if (segmentCount(t.sp) < 1) continue;
    const r = nearestU(t.sp, p);
    if (r.distance <= reach && (!best || r.distance < best.d)) best = { t, u: r.u, d: r.distance };
  }
  return best;
}

/**
 * Apply a fitted pencil stroke `S` (open, at least two anchors) to the
 * targets; null when it starts near none of them (the pencil then draws a
 * new path).
 */
export function pencilEdit(targets: PencilTarget[], S: SubPath, reach: number): PencilEditResult | null {
  if (S.points.length < 2 || !targets.length) return null;
  const [s0, s1] = ends(S);
  // a stroke that ends where it started is a shape of its own, not an edit
  if (dist(s0, s1) <= reach) return null;

  // 1. from an end of an open path: extend, close or join
  const from = nearEnd(targets, s0, reach);
  if (from) {
    const P = from.atStart ? reverseSubPath(from.t.sp) : from.t.sp;
    const [pStart, pEnd] = ends(P);
    const back = (sp: SubPath | null) => (sp && from.atStart && !sp.closed ? reverseSubPath(sp) : sp);
    // ...to its own other end: close
    if (dist(s1, pStart) <= reach && subPathLength(S) > 2 * reach) {
      const loop = closeLoop(concatSubPaths(P, snap(S, pEnd, pStart))!);
      if (loop) return { kind: 'close', key: from.t.key, sub: loop };
    }
    // ...to an end of another open path: join the two
    const to = nearEnd(targets, s1, reach, from.t.key);
    if (to) {
      const Q = to.atStart ? to.t.sp : reverseSubPath(to.t.sp);
      const sub = concatSubPaths(concatSubPaths(P, snap(S, pEnd, Q.points[0])), Q);
      if (sub) return { kind: 'join', key: from.t.key, sub: back(sub)!, joined: to.t.key };
    }
    const sub = concatSubPaths(P, snap(S, pEnd, null));
    if (sub) return { kind: 'extend', key: from.t.key, sub: back(sub)! };
  }

  // 2. from a point on a path: redraw
  const on = nearLine(targets, s0, reach);
  if (!on) return null;
  const P = on.t.sp, n = segmentCount(P), u1 = on.u;
  const end = nearestU(P, s1);
  if (end.distance <= reach) {
    const u2 = end.u;
    if (Math.abs(u2 - u1) < 1e-6) return null;
    const [ua, ub] = u1 < u2 ? [u1, u2] : [u2, u1];
    // the stroke, running from ua to ub
    const fwd = u1 < u2 ? S : reverseSubPath(S);
    const pa = pointAtU(P, ua), pb = pointAtU(P, ub);
    const T = snap(fwd, pa, pb);
    if (!P.closed) {
      const sub = concatSubPaths(concatSubPaths(sliceSubPath(P, 0, ua), T), sliceSubPath(P, ub, n));
      return sub ? { kind: 'redraw', key: on.t.key, sub } : null;
    }
    // closed: replace the shorter stretch between the two points
    const inner = sliceSubPath(P, ua, ub), outer = arc(P, ub, ua);
    const replaceInner = (inner ? subPathLength(inner) : 0) <= (outer ? subPathLength(outer) : 0);
    const kept = replaceInner ? outer : inner;
    const stroke = replaceInner ? T : reverseSubPath(T);
    // kept runs ub → ua (replacing inner) or ua → ub (replacing outer); the stroke closes the loop
    const loop = kept ? closeLoop(concatSubPaths(kept, stroke)!) : null;
    return loop ? { kind: 'redraw', key: on.t.key, sub: loop } : null;
  }
  // ends away from the path: an open path is redrawn from u1 on, in the direction the stroke sets off
  if (P.closed) return null;
  const a = pointAtU(P, u1);
  const ahead = pointAtU(P, Math.min(n, u1 + 1e-3)), behind = pointAtU(P, Math.max(0, u1 - 1e-3));
  const tangent = { x: ahead.x - behind.x, y: ahead.y - behind.y };
  const second = S.points[0].outX !== S.points[0].x || S.points[0].outY !== S.points[0].y ? { x: S.points[0].outX, y: S.points[0].outY } : S.points[1];
  const forward = tangent.x * (second.x - s0.x) + tangent.y * (second.y - s0.y) >= 0;
  const T = snap(S, a, null);
  const sub = forward ? concatSubPaths(sliceSubPath(P, 0, u1), T) : concatSubPaths(reverseSubPath(T), sliceSubPath(P, u1, n));
  return sub ? { kind: 'redraw', key: on.t.key, sub } : null;
}

/** fit the runs of a pencil stroke into one open sub-path: freehand runs within `tol`, straight runs exactly */
export function fitRuns(runs: PencilRun[], tol: number): SubPath | null {
  let out: SubPath | null = null;
  for (const r of runs) {
    if (r.pts.length < 2) continue;
    const a = r.pts[0], b = r.pts[r.pts.length - 1];
    if (r.straight && dist(a, b) < 1e-9) continue;
    const piece: SubPath = r.straight ? { closed: false, points: [corner(a), corner(b)] } : fitPolylineToSubPath(r.pts, false, tol);
    if (piece.points.length < 2) continue;
    // each run starts where the last one ended; fitting keeps the ends, so the pieces meet
    out = concatSubPaths(out, out ? snap(piece, out.points[out.points.length - 1], null) : piece);
  }
  return out && out.points.length >= 2 ? out : null;
}
