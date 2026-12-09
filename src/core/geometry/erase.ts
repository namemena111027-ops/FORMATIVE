import type { Vec2 } from './vec';
import type { Cubic } from './bezier';
import { cubicLength, cubicPoint, subCubic } from './bezier';
import { getSegment, segmentCount, type PathGeometry, type PathPoint, type SubPath } from './path';

/**
 * Path Eraser geometry: remove the parts of a path that `hit` covers.
 *
 * Every segment is sampled along its length; covered runs are found and their
 * ends refined by bisection, and the uncovered runs are kept as exact pieces
 * of the original curves (subCubic), so what is left lies exactly on the old
 * path. Kept pieces that meet are joined into one open sub-path; on a closed
 * sub-path the piece before the start joins the piece after it. Pieces shorter
 * than `minLength` are dropped. A sub-path that nothing covers is returned
 * unchanged (still closed).
 */
export function erasePath(g: PathGeometry, hit: (p: Vec2) => boolean, opts: { step?: number; minLength?: number } = {}): PathGeometry {
  const step = opts.step ?? 0.5;
  const minLength = opts.minLength ?? step * 2;
  const out: SubPath[] = [];
  for (const sp of g.subpaths) {
    const n = segmentCount(sp);
    if (!n) continue;
    // kept runs as lists of cubic pieces; `open` = the current run continues into the next segment
    const runs: Cubic[][] = [];
    let cur: Cubic[] | null = null;
    let touched = false;
    let startsKept = false;
    for (let i = 0; i < n; i++) {
      const c = getSegment(sp, i);
      const samples = Math.max(8, Math.ceil(cubicLength(c) / step));
      const covered = (t: number) => hit(cubicPoint(c, t));
      let t0 = 0;
      let inside = covered(0);
      if (i === 0) startsKept = !inside;
      if (inside) {
        touched = true;
        // the previous segment ended exactly where the covered part begins
        if (cur) {
          runs.push(cur);
          cur = null;
        }
      }
      for (let k = 1; k <= samples; k++) {
        const t = k / samples;
        const now = covered(t);
        if (now === inside) continue;
        // refine the boundary between the previous sample and this one
        let lo = (k - 1) / samples, hi = t;
        for (let r = 0; r < 24; r++) {
          const m = (lo + hi) / 2;
          if (covered(m) === inside) lo = m;
          else hi = m;
        }
        const tb = (lo + hi) / 2;
        if (!inside) {
          // a kept stretch ends here
          (cur ??= []).push(subCubic(c, t0, tb));
          runs.push(cur);
          cur = null;
        }
        touched = true;
        t0 = tb;
        inside = now;
      }
      if (!inside) (cur ??= []).push(t0 === 0 ? c : subCubic(c, t0, 1));
    }
    if (!touched) {
      out.push(sp);
      continue;
    }
    if (cur) {
      // closed: the stretch through the start point continues with the first run
      if (sp.closed && startsKept && runs.length) runs[0] = [...cur, ...runs[0]];
      else runs.push(cur);
    }
    for (const run of runs) {
      if (run.reduce((a, c) => a + cubicLength(c), 0) < minLength) continue;
      out.push(subPathOf(run));
    }
  }
  return { ...g, subpaths: out };
}

/** consecutive cubic pieces → an open sub-path through their ends */
function subPathOf(run: Cubic[]): SubPath {
  const pts: PathPoint[] = [];
  const first = run[0];
  pts.push({ x: first.p0.x, y: first.p0.y, inX: first.p0.x, inY: first.p0.y, outX: first.p1.x, outY: first.p1.y, kind: 'corner' });
  for (let i = 0; i < run.length; i++) {
    const c = run[i];
    const next = run[i + 1];
    pts.push({ x: c.p3.x, y: c.p3.y, inX: c.p2.x, inY: c.p2.y, outX: next ? next.p1.x : c.p3.x, outY: next ? next.p1.y : c.p3.y, kind: next ? 'smooth' : 'corner' });
  }
  // anchors where the curve really turns are corners
  for (let i = 1; i < pts.length - 1; i++) {
    const p = pts[i];
    const a = { x: p.x - p.inX, y: p.y - p.inY }, b = { x: p.outX - p.x, y: p.outY - p.y };
    const la = Math.hypot(a.x, a.y), lb = Math.hypot(b.x, b.y);
    if (la < 1e-9 || lb < 1e-9 || (a.x * b.x + a.y * b.y) / (la * lb) < 0.999) p.kind = 'corner';
  }
  return { points: pts, closed: false };
}

/** is `p` within `r` of the polyline `line` (one point = a disc)? */
export function nearPolyline(line: ReadonlyArray<Vec2>, r: number): (p: Vec2) => boolean {
  const r2 = r * r;
  return (p) => {
    if (line.length === 1) return (p.x - line[0].x) ** 2 + (p.y - line[0].y) ** 2 <= r2;
    for (let i = 1; i < line.length; i++) {
      const a = line[i - 1], b = line[i];
      const dx = b.x - a.x, dy = b.y - a.y;
      const l2 = dx * dx + dy * dy;
      const t = l2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2)) : 0;
      if ((p.x - a.x - t * dx) ** 2 + (p.y - a.y - t * dy) ** 2 <= r2) return true;
    }
    return false;
  };
}
