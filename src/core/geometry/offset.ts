import type { Vec2 } from './vec';
import type { PathGeometry } from './path';
import { flattenGeometry } from './path';
import { geometryRegion, regionToGeometry } from './boolean';
import { type MultiPolygon, type Polygon, type Ring, pcDifference, pcUnion, ringArea } from './polyclip';

export type LineJoin = 'miter' | 'round' | 'bevel';
export type LineCap = 'butt' | 'round' | 'square';

function circlePoly(c: Vec2, r: number, tol = 0.05): Ring {
  const n = Math.min(64, Math.max(8, Math.ceil(Math.PI / Math.acos(Math.max(-1, 1 - tol / Math.max(r, 1e-6))))));
  const ring: Ring = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    ring.push([c.x + r * Math.cos(a), c.y + r * Math.sin(a)]);
  }
  return ring;
}

/**
 * Region swept by a disc/brush of half-width h along polylines (the stroke
 * area). Built as a union of edge quads, join pieces and caps — exact for
 * polylines, with curved parts handled by fine flattening.
 */
export function strokeRegion(
  polylines: Array<{ points: Vec2[]; closed: boolean }>,
  h: number,
  join: LineJoin,
  cap: LineCap,
  miterLimit = 4,
): MultiPolygon {
  return unionPieces(strokePieces(polylines, h, join, cap, miterLimit));
}

/** the pieces strokeRegion unites: edge quads, join pieces and caps (single rings, either winding) */
export function strokePieces(
  polylines: Array<{ points: Vec2[]; closed: boolean }>,
  h: number,
  join: LineJoin,
  cap: LineCap,
  miterLimit = 4,
): Polygon[] {
  const pieces: Polygon[] = [];
  for (const pl of polylines) {
    const pts = pl.points;
    const n = pts.length;
    if (n < 2) {
      if (n === 1 && cap === 'round') pieces.push([circlePoly(pts[0], h)]);
      continue;
    }
    const segCount = pl.closed ? n : n - 1;
    const dirs: Vec2[] = [];
    for (let i = 0; i < segCount; i++) {
      const a = pts[i], b = pts[(i + 1) % n];
      const l = Math.hypot(b.x - a.x, b.y - a.y);
      dirs.push(l > 1e-12 ? { x: (b.x - a.x) / l, y: (b.y - a.y) / l } : { x: 0, y: 0 });
    }
    for (let i = 0; i < segCount; i++) {
      const a = pts[i], b = pts[(i + 1) % n];
      const d = dirs[i];
      if (d.x === 0 && d.y === 0) continue;
      const nx = -d.y * h, ny = d.x * h;
      let a0 = a, b0 = b;
      if (!pl.closed && cap === 'square') {
        if (i === 0) a0 = { x: a.x - d.x * h, y: a.y - d.y * h };
        if (i === segCount - 1) b0 = { x: b.x + d.x * h, y: b.y + d.y * h };
      }
      pieces.push([[[a0.x + nx, a0.y + ny], [b0.x + nx, b0.y + ny], [b0.x - nx, b0.y - ny], [a0.x - nx, a0.y - ny]]]);
    }
    // joins
    const joinAt = (i: number) => {
      const din = dirs[(i - 1 + segCount) % segCount];
      const dout = dirs[i % segCount];
      const v = pts[i % n];
      const crs = din.x * dout.y - din.y * dout.x;
      const dt = din.x * dout.x + din.y * dout.y;
      if (Math.abs(crs) < 1e-12 && dt > 0) return;
      const turn = Math.acos(Math.max(-1, Math.min(1, dt)));
      const side = crs > 0 ? -1 : 1; // outer side normal sign
      const n1 = { x: -din.y * h * side, y: din.x * h * side };
      const n2 = { x: -dout.y * h * side, y: dout.x * h * side };
      const effective: LineJoin = turn < (10 * Math.PI) / 180 ? 'bevel' : join;
      if (effective === 'round') pieces.push([circlePoly(v, h)]);
      else {
        const bevel: Ring = [[v.x, v.y], [v.x + n1.x, v.y + n1.y], [v.x + n2.x, v.y + n2.y]];
        if (effective === 'miter') {
          const half = (Math.PI - turn) / 2;
          const ml = 1 / Math.max(1e-9, Math.sin(half));
          if (ml <= miterLimit) {
            const bis = { x: n1.x + n2.x, y: n1.y + n2.y };
            const bl = Math.hypot(bis.x, bis.y) || 1;
            const m = { x: v.x + (bis.x / bl) * h * ml, y: v.y + (bis.y / bl) * h * ml };
            pieces.push([[[v.x, v.y], [v.x + n1.x, v.y + n1.y], [m.x, m.y], [v.x + n2.x, v.y + n2.y]]]);
            return;
          }
        }
        pieces.push([bevel]);
      }
    };
    for (let i = pl.closed ? 0 : 1; i < (pl.closed ? n : n - 1); i++) joinAt(i);
    if (!pl.closed && cap === 'round') {
      pieces.push([circlePoly(pts[0], h)]);
      pieces.push([circlePoly(pts[n - 1], h)]);
    }
  }
  return pieces;
}

/** the union of many polygons, in batches for robustness/perf */
function unionPieces(pieces: Polygon[]): MultiPolygon {
  if (!pieces.length) return [];
  let acc: MultiPolygon = [];
  const BATCH = 200;
  for (let i = 0; i < pieces.length; i += BATCH) {
    const batch = pieces.slice(i, i + BATCH);
    const u = pcUnion(batch[0], ...batch.slice(1));
    acc = acc.length ? pcUnion(acc, u) : u;
  }
  return acc;
}

/**
 * The union of pieces that must not fail: the polygon clipper can throw on
 * nearly degenerate input (long thin slivers), so it is retried with the
 * coordinates snapped to a 1/1024 grid, and as a last resort the pieces are
 * returned as they are, all wound the same way, so that a nonzero fill (and
 * nonzero hit testing) still covers exactly their union.
 */
export function robustUnion(pieces: Polygon[]): MultiPolygon {
  try {
    return unionPieces(pieces);
  } catch {
    /* retried below */
  }
  const q = (v: number) => Math.round(v * 1024) / 1024;
  try {
    return unionPieces(pieces.map((poly) => poly.map((ring) => ring.map(([x, y]) => [q(x), q(y)] as [number, number]))));
  } catch {
    return pieces.map((poly) => poly.map((ring) => (ringArea(ring) < 0 ? ring.slice().reverse() : ring)));
  }
}

/** Outline Stroke: convert a stroked path into a filled outline. */
export function outlineStroke(g: PathGeometry, width: number, join: LineJoin, cap: LineCap, miterLimit = 4, align: 'center' | 'inside' | 'outside' = 'center'): PathGeometry {
  const pls = flattenGeometry(g, 0.05).map((p) => ({ points: p.points.map(({ x, y }) => ({ x, y })), closed: p.closed }));
  let region: MultiPolygon;
  if (align === 'center') region = strokeRegion(pls, width / 2, join, cap, miterLimit);
  else {
    const band = strokeRegion(pls, width, join, cap, miterLimit);
    const fill = geometryRegion(g);
    region = align === 'inside' ? pcDifference(band, pcDifference(band, fill)) : pcDifference(band, fill);
  }
  return regionToGeometry(region, 0.05);
}

/** Offset Path: grow (d > 0) or shrink (d < 0) the filled region. */
export function offsetPath(g: PathGeometry, d: number, join: LineJoin = 'miter', miterLimit = 4): PathGeometry {
  const region = geometryRegion(g);
  if (Math.abs(d) < 1e-9) return regionToGeometry(region, 0.05);
  const boundary = region.flatMap((poly) => poly.map((ring) => ({ points: ring.slice(0, -1).map(([x, y]) => ({ x, y })), closed: true })));
  const band = strokeRegion(boundary, Math.abs(d), join, 'butt', miterLimit);
  const out = d > 0 ? pcUnion(region, band) : pcDifference(region, band);
  return regionToGeometry(out, 0.05);
}

/**
 * Variable-width stroke outline: width profile sampled along the flattened
 * path. profile(t) gives width at normalized length t (0..1).
 */
export function variableWidthOutline(g: PathGeometry, profile: (t: number) => number): PathGeometry {
  const pieces: Polygon[] = [];
  for (const pl of flattenGeometry(g, 0.05)) {
    const pts = pl.points;
    if (pts.length < 2) continue;
    const lens = [0];
    for (let i = 1; i < pts.length; i++) lens.push(lens[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y));
    const total = lens[lens.length - 1] || 1;
    // The profile is sampled along the length, not only at the polyline's
    // vertices: a straight segment flattens to its two endpoints, and a
    // taper or bulge peaks between them. Long segments are split so that no
    // piece is longer than 1/128 of the path (and never shorter than 0.5).
    const maxStep = Math.max(total / 128, 0.5);
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1];
      const dx = b.x - a.x, dy = b.y - a.y;
      const l = Math.hypot(dx, dy);
      if (l < 1e-12) continue;
      const nx = -dy / l, ny = dx / l;
      const steps = Math.max(1, Math.ceil(l / maxStep));
      for (let k = 0; k < steps; k++) {
        const u0 = k / steps, u1 = (k + 1) / steps;
        const p0 = { x: a.x + dx * u0, y: a.y + dy * u0 }, p1 = { x: a.x + dx * u1, y: a.y + dy * u1 };
        const h0 = profile((lens[i] + l * u0) / total) / 2;
        const h1 = profile((lens[i] + l * u1) / total) / 2;
        pieces.push([[[p0.x + nx * h0, p0.y + ny * h0], [p1.x + nx * h1, p1.y + ny * h1], [p1.x - nx * h1, p1.y - ny * h1], [p0.x - nx * h0, p0.y - ny * h0]]]);
      }
      // round joins only where the direction can change (the polyline's own vertices)
      const ha = profile(lens[i] / total) / 2;
      if (ha > 0.01) pieces.push([circlePoly(a, ha, 0.1)]);
    }
    const last = pts[pts.length - 1];
    const hl = profile(1) / 2;
    if (hl > 0.01) pieces.push([circlePoly(last, hl, 0.1)]);
  }
  if (!pieces.length) return { subpaths: [], fillRule: 'nonzero' };
  let acc: MultiPolygon = [];
  for (let i = 0; i < pieces.length; i += 200) {
    const batch = pieces.slice(i, i + 200);
    const u = pcUnion(batch[0], ...batch.slice(1));
    acc = acc.length ? pcUnion(acc, u) : u;
  }
  return regionToGeometry(acc, 0.1);
}
