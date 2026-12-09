import type { Vec2 } from './vec';
import { dividePaths } from './boolean';
import { polygonGeometry, type PathGeometry } from './path';

/**
 * Knife geometry: cut a filled shape along a freehand line. The line becomes a
 * hairline-thin sliver (`gap` wide) and the shape is divided by it (the same
 * arrangement as Pathfinder ▸ Divide, so the curves of the shape are kept);
 * the faces that belong to the shape alone are the pieces. Returns null when
 * the line does not cut the shape apart (it must cross it).
 */
export function knifePieces(g: PathGeometry, line: ReadonlyArray<Vec2>, gap = 0.01): PathGeometry[] | null {
  if (line.length < 2 || !g.subpaths.length || g.subpaths.some((sp) => !sp.closed)) return null;
  const sliver = sliverAround(line, gap);
  if (!sliver) return null;
  const pieces = dividePaths([{ geometry: g }, { geometry: sliver }]).filter((p) => p.sources.length === 1 && p.sources[0] === 0);
  return pieces.length >= 2 ? pieces.map((p) => ({ ...p.geometry, fillRule: g.fillRule })) : null;
}

/** a closed polygon `w` wide around the polyline (offset along the averaged normals) */
export function sliverAround(line: ReadonlyArray<Vec2>, w: number): PathGeometry | null {
  const pts = line.filter((p, i) => i === 0 || Math.hypot(p.x - line[i - 1].x, p.y - line[i - 1].y) > 1e-9);
  if (pts.length < 2) return null;
  const left: Vec2[] = [], right: Vec2[] = [];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
    let dx = b.x - a.x, dy = b.y - a.y;
    const l = Math.hypot(dx, dy) || 1;
    dx /= l;
    dy /= l;
    // extend the two ends a little so a cut that ends exactly on an edge still crosses it
    const ext = i === 0 ? -w : i === pts.length - 1 ? w : 0;
    const p = { x: pts[i].x + dx * ext, y: pts[i].y + dy * ext };
    left.push({ x: p.x - dy * (w / 2), y: p.y + dx * (w / 2) });
    right.push({ x: p.x + dy * (w / 2), y: p.y - dx * (w / 2) });
  }
  return polygonGeometry([...left, ...right.reverse()], true);
}

/** Douglas–Peucker: drop points closer than `tol` to the line through their neighbours */
export function simplifyPolyline(pts: ReadonlyArray<Vec2>, tol: number): Vec2[] {
  if (pts.length < 3) return pts.slice();
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack: Array<[number, number]> = [[0, pts.length - 1]];
  while (stack.length) {
    const [i, j] = stack.pop()!;
    const a = pts[i], b = pts[j];
    const dx = b.x - a.x, dy = b.y - a.y;
    const l = Math.hypot(dx, dy);
    let worst = -1, at = -1;
    for (let k = i + 1; k < j; k++) {
      const d = l > 1e-12 ? Math.abs((pts[k].x - a.x) * dy - (pts[k].y - a.y) * dx) / l : Math.hypot(pts[k].x - a.x, pts[k].y - a.y);
      if (d > worst) {
        worst = d;
        at = k;
      }
    }
    if (worst > tol && at > 0) {
      keep[at] = 1;
      stack.push([i, at], [at, j]);
    }
  }
  return pts.filter((_, k) => keep[k]);
}
