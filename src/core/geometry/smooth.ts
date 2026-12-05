import type { Vec2 } from './vec';
import { flattenCubic } from './bezier';
import { fitPolylineToSubPath } from './fit';
import { getSegment, segmentCount, type PathGeometry, type PathPoint, type SubPath } from './path';

/**
 * Smooth tool geometry: the anchors that `hit` covers are removed and the
 * stretch between the nearest uncovered anchors on either side is fitted
 * again with curves (no corners) within `maxError`. The end anchors of an open
 * path always stay; a closed sub-path covered entirely is fitted as one closed
 * curve. Untouched sub-paths are returned as they are.
 */
export function smoothGeometry(g: PathGeometry, hit: (p: Vec2) => boolean, maxError: number): PathGeometry {
  let changed = false;
  const subpaths = g.subpaths.map((sp) => {
    const r = smoothSubPath(sp, hit, maxError);
    if (r !== sp) changed = true;
    return r;
  });
  return changed ? { ...g, subpaths } : g;
}

const NO_CORNERS = 179.9;

function flattenRange(sp: SubPath, from: number, segs: number, tol: number): Vec2[] {
  const out: Vec2[] = [];
  for (let k = 0; k < segs; k++) {
    const pts = flattenCubic(getSegment(sp, (from + k) % sp.points.length), tol, [], k === 0);
    for (const p of pts) out.push({ x: p.x, y: p.y });
  }
  return out;
}

const clone = (p: PathPoint): PathPoint => ({ ...p });

/** an anchor whose handles are no longer in line is a corner */
function fixKind(p: PathPoint): PathPoint {
  const a = { x: p.x - p.inX, y: p.y - p.inY }, b = { x: p.outX - p.x, y: p.outY - p.y };
  const la = Math.hypot(a.x, a.y), lb = Math.hypot(b.x, b.y);
  if (la > 1e-9 && lb > 1e-9 && (a.x * b.x + a.y * b.y) / (la * lb) > 0.9995) return p.kind === 'corner' ? { ...p, kind: 'smooth' } : p;
  return { ...p, kind: 'corner' };
}

function smoothSubPath(sp: SubPath, hit: (p: Vec2) => boolean, maxError: number): SubPath {
  const n = sp.points.length;
  if (n < 3 || !segmentCount(sp)) return sp;
  const tol = Math.max(1e-3, maxError / 4);
  const brushed = sp.points.map((p) => hit(p));
  if (!sp.closed) brushed[0] = brushed[n - 1] = false;
  if (!brushed.some(Boolean)) return sp;
  if (sp.closed && brushed.every(Boolean)) {
    const pts = flattenRange(sp, 0, n, tol);
    pts.pop(); // the last point is the first again
    const fitted = fitPolylineToSubPath(pts, true, maxError, NO_CORNERS);
    return fitted.points.length >= 2 ? { closed: true, points: fitted.points } : sp;
  }
  // a closed path is walked from an uncovered anchor so no stretch wraps the start
  const start = sp.closed ? brushed.findIndex((b) => !b) : 0;
  const at = (i: number) => (start + i) % n;
  const res: PathPoint[] = [clone(sp.points[at(0)])];
  let i = 1;
  const last = sp.closed ? n : n - 1; // index of the final anchor in walk order (n = back to the start)
  while (i <= last) {
    if (i < n && brushed[at(i)]) {
      let j = i;
      while (j + 1 < n && brushed[at(j + 1)]) j++;
      const b = j + 1; // first uncovered anchor after the stretch (n = the start again)
      const pts = flattenRange(sp, at(i - 1), b - (i - 1), tol);
      const fitted = fitPolylineToSubPath(pts, false, maxError, NO_CORNERS);
      const fp = fitted.points;
      const prev = res[res.length - 1];
      res[res.length - 1] = fixKind({ ...prev, outX: fp[0].outX, outY: fp[0].outY });
      for (let k = 1; k < fp.length - 1; k++) res.push({ ...fp[k], kind: 'smooth' });
      const end = fp[fp.length - 1];
      if (b < n) res.push(fixKind({ ...sp.points[at(b)], inX: end.inX, inY: end.inY }));
      else res[0] = fixKind({ ...res[0], inX: end.inX, inY: end.inY });
      i = b + 1;
    } else {
      if (i < n) res.push(clone(sp.points[at(i)]));
      i++;
    }
  }
  return { closed: sp.closed, points: res };
}
