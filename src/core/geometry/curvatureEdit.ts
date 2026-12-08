import type { Vec2 } from './vec';
import { insertPointAt, type PathGeometry, type PathPoint, type SubPath } from './path';

/**
 * Curvature tool editing of an existing path (takeover §5.2). The Curvature
 * tool gives a smooth anchor automatic handles from its neighbours (a sixth
 * of the chord between them, as when drawing). Editing keeps that rule
 * local: moving an anchor carries its own handles with it and re-curves only
 * the smooth anchors at it and next to it; adding a point on a segment keeps
 * the shape exactly until it is dragged; toggling makes a smooth anchor a
 * corner (no handles) or a corner smooth. Corner anchors keep their handles,
 * and so do the ends of an open path.
 */

const near = (a: number, b: number) => Math.abs(a - b) < 1e-12;

/** the anchor's neighbours (wrapping on a closed path), or null at an open end */
function neighbours(sp: SubPath, i: number): [PathPoint, PathPoint] | null {
  const n = sp.points.length;
  if (n < 3 && !(sp.closed && n === 2)) return null;
  if (!sp.closed && (i === 0 || i === n - 1)) return null;
  return [sp.points[(i - 1 + n) % n], sp.points[(i + 1) % n]];
}

/** the anchor with the Curvature tool's automatic handles (unchanged when it has no two neighbours) */
export function autoHandles(sp: SubPath, i: number): PathPoint {
  const p = sp.points[i];
  const nb = neighbours(sp, i);
  if (!nb) return p;
  const [prev, next] = nb;
  const dx = (next.x - prev.x) / 6, dy = (next.y - prev.y) / 6;
  return { ...p, inX: p.x - dx, inY: p.y - dy, outX: p.x + dx, outY: p.y + dy, kind: 'smooth' };
}

/** re-curve the smooth anchors among `indices` (wrapping on a closed path) */
export function recurve(sp: SubPath, indices: number[]): SubPath {
  const n = sp.points.length;
  const pts = sp.points.slice();
  const seen = new Set<number>();
  for (const raw of indices) {
    const i = sp.closed ? ((raw % n) + n) % n : raw;
    if (i < 0 || i >= n || seen.has(i)) continue;
    seen.add(i);
    if (pts[i].kind !== 'corner') pts[i] = autoHandles({ closed: sp.closed, points: pts }, i);
  }
  return { closed: sp.closed, points: pts };
}

/** move anchor i to p (its handles come along), re-curving it and its neighbours */
export function moveCurvaturePoint(sp: SubPath, i: number, p: Vec2): SubPath {
  const q = sp.points[i];
  const dx = p.x - q.x, dy = p.y - q.y;
  const pts = sp.points.slice();
  pts[i] = { ...q, x: p.x, y: p.y, inX: q.inX + dx, inY: q.inY + dy, outX: q.outX + dx, outY: q.outY + dy };
  return recurve({ closed: sp.closed, points: pts }, [i - 1, i, i + 1]);
}

/** add a smooth anchor at (seg, t) without changing the shape; returns its index */
export function insertCurvaturePoint(g: PathGeometry, sub: number, seg: number, t: number): { geometry: PathGeometry; index: number } {
  const r = insertPointAt(g, sub, seg, t);
  const sp = r.geometry.subpaths[sub];
  const p = sp.points[r.index];
  // on a straight segment the split point has no handles: it is still a smooth point to the Curvature tool
  if (p.kind === 'corner' && near(p.inX, p.x) && near(p.inY, p.y) && near(p.outX, p.x) && near(p.outY, p.y)) {
    const pts = sp.points.slice();
    pts[r.index] = { ...p, kind: 'smooth' };
    return { geometry: { ...r.geometry, subpaths: r.geometry.subpaths.map((s, k) => (k === sub ? { closed: s.closed, points: pts } : s)) }, index: r.index };
  }
  return r;
}

/** a smooth anchor becomes a corner with no handles; a corner becomes smooth with automatic handles */
export function toggleCurvatureCorner(sp: SubPath, i: number): SubPath {
  const p = sp.points[i];
  const pts = sp.points.slice();
  if (p.kind === 'corner') {
    const auto = autoHandles(sp, i);
    // an open end has no automatic handles: it only changes its kind
    pts[i] = auto === p ? { ...p, kind: 'smooth' } : auto;
  } else pts[i] = { ...p, inX: p.x, inY: p.y, outX: p.x, outY: p.y, kind: 'corner' };
  return { closed: sp.closed, points: pts };
}

/** replace sub-path `sub` of g */
export function withSubPath(g: PathGeometry, sub: number, sp: SubPath): PathGeometry {
  return { ...g, subpaths: g.subpaths.map((s, k) => (k === sub ? sp : s)) };
}
