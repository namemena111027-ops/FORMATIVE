import type { Vec2 } from './vec';
import type { Cubic } from './bezier';
import { cubicPoint, isLineLike, splitCubic } from './bezier';
import { getSegment, segmentCount, type PathGeometry, type PathPoint, type SubPath } from './path';

/**
 * Paths through a non-affine map (Free Distort and Perspective Distort,
 * takeover §7). A projective map keeps straight lines straight, so a
 * straight segment maps exactly by its two ends. A curve is mapped by its
 * control points, which is only close for a short piece, so it is halved
 * until the mapped curve is within `tol` of the true image at ¼, ½ and ¾
 * (at most 64 pieces per segment). The original anchors keep their place in
 * the result and their corner / smooth kind (symmetric becomes smooth: the
 * map keeps the handles in line but not equally long); the extra anchors are
 * smooth.
 */

const MAX_DEPTH = 6;

function mapPiece(c: Cubic, f: (p: Vec2) => Vec2, tol: number, depth: number, out: Cubic[]): void {
  const m: Cubic = { p0: f(c.p0), p1: f(c.p1), p2: f(c.p2), p3: f(c.p3) };
  if (depth < MAX_DEPTH) {
    for (const t of [0.25, 0.5, 0.75]) {
      const a = cubicPoint(m, t);
      const b = f(cubicPoint(c, t));
      if (Math.hypot(a.x - b.x, a.y - b.y) > tol) {
        const [l, r] = splitCubic(c, 0.5);
        mapPiece(l, f, tol, depth + 1, out);
        mapPiece(r, f, tol, depth + 1, out);
        return;
      }
    }
  }
  out.push(m);
}

/** the pieces of each segment after the map */
function mapSegment(c: Cubic, f: (p: Vec2) => Vec2, tol: number): Cubic[] {
  if (isLineLike(c)) {
    const a = f(c.p0), b = f(c.p3);
    return [{ p0: a, p1: a, p2: b, p3: b }];
  }
  const out: Cubic[] = [];
  mapPiece(c, f, tol, 0, out);
  return out;
}

const pt = (p: Vec2, inn: Vec2, out: Vec2, kind: PathPoint['kind']): PathPoint => ({ x: p.x, y: p.y, inX: inn.x, inY: inn.y, outX: out.x, outY: out.y, kind });
const keepKind = (k: PathPoint['kind']): PathPoint['kind'] => (k === 'symmetric' ? 'smooth' : k);

function mapSubPath(sp: SubPath, f: (p: Vec2) => Vec2, tol: number): SubPath {
  const n = sp.points.length;
  if (!n) return { points: [], closed: sp.closed };
  const segs: Cubic[][] = [];
  for (let i = 0; i < segmentCount(sp); i++) segs.push(mapSegment(getSegment(sp, i), f, tol));
  const points: PathPoint[] = [];
  for (let i = 0; i < n; i++) {
    const a = sp.points[i];
    const before = i > 0 ? segs[i - 1] : sp.closed ? segs[segs.length - 1] : undefined;
    const after = segs[i];
    const at = f(a);
    const inn = before?.length ? before[before.length - 1].p2 : f({ x: a.inX, y: a.inY });
    const out = after?.length ? after[0].p1 : f({ x: a.outX, y: a.outY });
    points.push(pt(at, inn, out, keepKind(a.kind)));
    if (!after) continue;
    for (let j = 1; j < after.length; j++) points.push(pt(after[j].p0, after[j - 1].p2, after[j].p1, 'smooth'));
  }
  return { points, closed: sp.closed };
}

/** The geometry through `f`; null when the map sends a point to infinity (or nowhere). */
export function mapGeometry(g: PathGeometry, f: (p: Vec2) => Vec2, tol: number): PathGeometry | null {
  const out: PathGeometry = { fillRule: g.fillRule, subpaths: g.subpaths.map((sp) => mapSubPath(sp, f, Math.max(1e-6, tol))) };
  for (const sp of out.subpaths) for (const p of sp.points) if (![p.x, p.y, p.inX, p.inY, p.outX, p.outY].every(Number.isFinite)) return null;
  return out;
}
