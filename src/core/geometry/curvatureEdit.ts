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
 * and so do the ends of an open path. An open path can be continued from
 * either end: the new point is the new end (with a handle toward its
 * neighbour, as when drawing), the old end becomes a smooth anchor unless it
 * was sharp (no handles), and the path keeps its direction; clicking the
 * other end closes it.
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

/** an anchor with no handles */
export const isSharp = (p: PathPoint) => near(p.inX, p.x) && near(p.inY, p.y) && near(p.outX, p.x) && near(p.outY, p.y);

/** the same sub-path drawn the other way (handles swap) */
function reversed(sp: SubPath): SubPath {
  return { closed: sp.closed, points: sp.points.slice().reverse().map((p) => ({ ...p, inX: p.outX, inY: p.outY, outX: p.inX, outY: p.inY })) };
}

/** a curved end (it has a handle) becomes smooth; a sharp one stays a corner */
const joinEnd = (p: PathPoint): PathPoint => (isSharp(p) ? p : { ...p, kind: 'smooth' });

/**
 * Continue the open sub-path from its last anchor (or its first, `atStart`)
 * to p; `corner` makes the new anchor a corner (Alt). The old end is
 * re-curved as an anchor between two neighbours.
 */
export function extendCurvature(sp: SubPath, atStart: boolean, p: Vec2, corner: boolean): SubPath {
  const s = atStart ? reversed(sp) : sp;
  const n = s.points.length;
  const pts = s.points.slice();
  pts[n - 1] = joinEnd(pts[n - 1]);
  // an end is a corner anchor (with a handle unless Alt), as when drawing
  pts.push({ x: p.x, y: p.y, inX: p.x, inY: p.y, outX: p.x, outY: p.y, kind: 'corner' });
  const out = recurve({ closed: false, points: pts }, [n - 1]);
  if (!corner && n >= 2) {
    // the new end curves toward its neighbour, as the drawing rule gives an end
    const prev = out.points[n - 1], pp2 = out.points[n - 2];
    out.points[n] = { ...out.points[n], inX: p.x + (prev.x - p.x) / 3 + (prev.x - pp2.x) / 12, inY: p.y + (prev.y - p.y) / 3 + (prev.y - pp2.y) / 12 };
  }
  return atStart ? reversed(out) : out;
}

/** close the open sub-path (at least three anchors); its curved ends become smooth anchors */
export function closeCurvature(sp: SubPath): SubPath {
  const n = sp.points.length;
  if (sp.closed || n < 3) return sp;
  const pts = sp.points.slice();
  pts[0] = joinEnd(pts[0]);
  pts[n - 1] = joinEnd(pts[n - 1]);
  return recurve({ closed: true, points: pts }, [0, n - 1]);
}

/** replace sub-path `sub` of g */
export function withSubPath(g: PathGeometry, sub: number, sp: SubPath): PathGeometry {
  return { ...g, subpaths: g.subpaths.map((s, k) => (k === sub ? sp : s)) };
}
