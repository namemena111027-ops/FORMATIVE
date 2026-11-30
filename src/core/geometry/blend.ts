import { type PathGeometry, type SubPath, insertPointAt, segmentCount, getSegment } from './path';
import { cubicLength } from './bezier';

/*
 * Shape interpolation for Blend (VEC-22 expanded, VEC-24 live): give two
 * geometries the same anchor structure, then interpolate anchors and handles.
 */

/** Give two subpaths the same anchor count by splitting the longest segments of the shorter one (shape unchanged). */
function matchAnchors(a: SubPath, b: SubPath): [SubPath, SubPath] {
  let ga: PathGeometry = { subpaths: [a], fillRule: 'nonzero' };
  let gb: PathGeometry = { subpaths: [b], fillRule: 'nonzero' };
  const grow = (g: PathGeometry): PathGeometry => {
    const sp = g.subpaths[0];
    let best = 0, bl = -1;
    for (let i = 0; i < segmentCount(sp); i++) {
      const l = cubicLength(getSegment(sp, i));
      if (l > bl) {
        bl = l;
        best = i;
      }
    }
    return insertPointAt(g, 0, best, 0.5).geometry;
  };
  let guard = 0;
  while (ga.subpaths[0].points.length !== gb.subpaths[0].points.length && guard++ < 10000) {
    if (ga.subpaths[0].points.length < gb.subpaths[0].points.length) ga = grow(ga);
    else gb = grow(gb);
  }
  return [ga.subpaths[0], gb.subpaths[0]];
}

export type BlendPairs = Array<[SubPath, SubPath]>;

/** Matched subpath pairs, or null when the two shapes cannot be blended (different subpath count or open/closed mismatch). */
export function matchGeometries(ga: PathGeometry, gb: PathGeometry): BlendPairs | null {
  if (ga.subpaths.length !== gb.subpaths.length || !ga.subpaths.length) return null;
  const out: BlendPairs = [];
  for (let i = 0; i < ga.subpaths.length; i++) {
    const a = ga.subpaths[i], b = gb.subpaths[i];
    if (a.closed !== b.closed || !a.points.length || !b.points.length) return null;
    out.push(matchAnchors(a, b));
  }
  return out;
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

export function lerpGeometry(pairs: BlendPairs, t: number, fillRule: PathGeometry['fillRule']): PathGeometry {
  return {
    fillRule,
    subpaths: pairs.map(([pa, pb]) => ({
      closed: pa.closed,
      points: pa.points.map((p, i) => {
        const q = pb.points[i];
        return { x: lerp(p.x, q.x, t), y: lerp(p.y, q.y, t), inX: lerp(p.inX, q.inX, t), inY: lerp(p.inY, q.inY, t), outX: lerp(p.outX, q.outX, t), outY: lerp(p.outY, q.outY, t), kind: p.kind === q.kind ? p.kind : 'corner' };
      }),
    })),
  };
}
