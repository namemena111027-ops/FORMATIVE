import { cubicLength, cubicPoint, cubicTangent } from './bezier';
import { getSegment, nearestOnGeometry, pointAtLength, segmentCount, subPathLength, type PathGeometry, type SubPath } from './path';
import type { Vec2 } from './vec';

/**
 * Width points (Width tool, takeover §7.4): a stroke's variable width is a
 * list of points `{ t, w }` — t is the position along each subpath as a
 * fraction of its length (0 = start, 1 = end), w multiplies the stroke width.
 * Between points the width is interpolated linearly; before the first and
 * after the last it stays constant (the same rule the renderer uses).
 */
export interface WidthPoint {
  t: number;
  w: number;
}

/** keep points this far apart (fraction of the length) so they stay in order */
export const MIN_GAP = 1e-3;
export const MAX_WIDTH = 1000;

/** The width multiplier at t. */
export function profileAt(prof: ReadonlyArray<WidthPoint> | null | undefined, t: number): number {
  if (!prof || !prof.length) return 1;
  if (t <= prof[0].t) return prof[0].w;
  for (let i = 0; i < prof.length - 1; i++)
    if (t <= prof[i + 1].t) {
      const k = (t - prof[i].t) / Math.max(1e-9, prof[i + 1].t - prof[i].t);
      return prof[i].w + (prof[i + 1].w - prof[i].w) * k;
    }
  return prof[prof.length - 1].w;
}

/** A sorted copy (profiles may be stored out of order). */
export function sortedProfile(prof: ReadonlyArray<WidthPoint> | null | undefined): WidthPoint[] {
  return (prof ?? []).slice().sort((a, b) => a.t - b.t);
}

/** Where a point is closest to a path: the subpath, the fraction of its length, the point and its unit tangent. */
export function locateOnPath(g: PathGeometry, p: Vec2): { sub: number; t: number; point: Vec2; tangent: Vec2; distance: number } | null {
  const hit = nearestOnGeometry(g, p);
  if (!hit) return null;
  const sp = g.subpaths[hit.sub];
  const L = subPathLength(sp);
  if (L < 1e-9) return null;
  let before = 0;
  for (let i = 0; i < hit.seg; i++) before += cubicLength(getSegment(sp, i));
  const c = getSegment(sp, hit.seg);
  const t = Math.min(1, Math.max(0, (before + cubicLength(c, hit.t)) / L));
  return { sub: hit.sub, t, point: hit.point, tangent: cubicTangent(c, hit.t), distance: hit.distance };
}

/** The point and unit tangent at fraction t of a subpath's length. */
export function pointAtFraction(sp: SubPath, t: number): { point: Vec2; tangent: Vec2 } | null {
  if (segmentCount(sp) === 0) return null;
  if (t >= 1) {
    const c = getSegment(sp, segmentCount(sp) - 1);
    return { point: cubicPoint(c, 1), tangent: cubicTangent(c, 1) };
  }
  return pointAtLength(sp, Math.max(0, t) * subPathLength(sp));
}

/** Half the drawn width at a point dragged to `p`: its distance across the path (along the normal). */
export function halfWidthTo(point: Vec2, tangent: Vec2, p: Vec2): number {
  return Math.abs((p.x - point.x) * -tangent.y + (p.y - point.y) * tangent.x);
}

const clampW = (w: number) => Math.min(MAX_WIDTH, Math.max(0, w));

/**
 * Add a width point at t. A stroke without a profile starts from a uniform
 * one (width 1 at both ends). Returns the new profile and the point's index.
 */
export function insertWidthPoint(prof: ReadonlyArray<WidthPoint> | null | undefined, t: number, w: number): { profile: WidthPoint[]; index: number } {
  const base = prof && prof.length ? sortedProfile(prof) : [{ t: 0, w: 1 }, { t: 1, w: 1 }];
  const tt = Math.min(1, Math.max(0, t));
  // on an existing point: change that one
  const same = base.findIndex((q) => Math.abs(q.t - tt) < MIN_GAP);
  if (same >= 0) return { profile: base.map((q, i) => (i === same ? { t: q.t, w: clampW(w) } : q)), index: same };
  const profile = [...base, { t: tt, w: clampW(w) }].sort((a, b) => a.t - b.t);
  return { profile, index: profile.findIndex((q) => q.t === tt) };
}

export function setPointWidth(prof: ReadonlyArray<WidthPoint>, index: number, w: number): WidthPoint[] {
  return prof.map((q, i) => (i === index ? { t: q.t, w: clampW(w) } : q));
}

/**
 * Move a width point along the path; it stays between its neighbours. The
 * points at the very ends (t 0 and 1) stay at the ends.
 */
export function movePoint(prof: ReadonlyArray<WidthPoint>, index: number, t: number): WidthPoint[] {
  const q = prof[index];
  if (!q || q.t <= 0 || q.t >= 1) return prof.slice();
  const lo = (index > 0 ? prof[index - 1].t : 0) + MIN_GAP;
  const hi = (index < prof.length - 1 ? prof[index + 1].t : 1) - MIN_GAP;
  if (lo > hi) return prof.slice();
  return prof.map((p, i) => (i === index ? { t: Math.min(hi, Math.max(lo, t)), w: p.w } : p));
}

/** Remove a width point; a profile left uniform at 100 % becomes null (a plain stroke). */
export function removePoint(prof: ReadonlyArray<WidthPoint>, index: number): WidthPoint[] | null {
  const out = prof.filter((_, i) => i !== index);
  if (!out.length || out.every((q) => Math.abs(q.w - 1) < 1e-9)) return null;
  return out;
}
