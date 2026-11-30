import type { Cubic } from './bezier';
import { cubicDerivative, cubicPoint, subCubic, isLineLike } from './bezier';
import type { Mat } from './matrix';
import type { PathGeometry, SubPath } from './path';
import { flattenGeometry, getSegment, segmentCount, transformGeometry } from './path';
import { cubicsToSubPath, fitPolylineToSubPath } from './fit';
import {
  type MultiPolygon, type Polygon, type Ring,
  interiorPoint, mpBounds, pcDifference, pcIntersection, pcUnion, pcXor, ringWinding,
} from './polyclip';

/**
 * Pathfinder: boolean operations on Bézier paths.
 *
 * Strategy: flatten curves (fine tolerance) → robust polygon boolean
 * (Martinez–Rueda–Feito via polygon-clipping) → map every output edge back to
 * the source Bézier segment it lies on and rebuild the exact sub-curve. Only
 * new intersection points are approximated (within the flattening tolerance);
 * original curves survive exactly. Fill rules (nonzero / evenodd) of each
 * input are honored when converting it to a region.
 */

export type BooleanOp = 'union' | 'subtract' | 'intersect' | 'exclude';

export interface BooleanInput {
  geometry: PathGeometry;
  /** local → world */
  matrix?: Mat;
}

interface Chord {
  ax: number; ay: number; bx: number; by: number;
  src: number; sub: number; seg: number; ta: number; tb: number;
}

export class BooleanError extends Error {}

const FLATTEN_TOL = 0.02;

class ChordIndex {
  chords: Chord[] = [];
  sources: PathGeometry[] = [];
  private grid = new Map<string, number[]>();
  private cell = 1;
  build(): void {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const c of this.chords) {
      minX = Math.min(minX, c.ax, c.bx); minY = Math.min(minY, c.ay, c.by);
      maxX = Math.max(maxX, c.ax, c.bx); maxY = Math.max(maxY, c.ay, c.by);
    }
    const span = Math.max(maxX - minX, maxY - minY, 1);
    this.cell = span / Math.max(4, Math.sqrt(this.chords.length) * 2);
    this.chords.forEach((c, i) => {
      const x0 = Math.floor(Math.min(c.ax, c.bx) / this.cell), x1 = Math.floor(Math.max(c.ax, c.bx) / this.cell);
      const y0 = Math.floor(Math.min(c.ay, c.by) / this.cell), y1 = Math.floor(Math.max(c.ay, c.by) / this.cell);
      for (let x = x0; x <= x1; x++)
        for (let y = y0; y <= y1; y++) {
          const k = `${x},${y}`;
          let arr = this.grid.get(k);
          if (!arr) this.grid.set(k, (arr = []));
          arr.push(i);
        }
    });
  }
  /** Chord containing both edge endpoints (within eps), if any. */
  find(ax: number, ay: number, bx: number, by: number): Chord | null {
    const mx = (ax + bx) / 2;
    const my = (ay + by) / 2;
    const k = `${Math.floor(mx / this.cell)},${Math.floor(my / this.cell)}`;
    const cand = this.grid.get(k);
    if (!cand) return null;
    let best: Chord | null = null;
    let bestD = Infinity;
    const scale = Math.max(1, Math.abs(mx), Math.abs(my));
    const eps = 1e-7 * scale + 1e-9;
    for (const i of cand) {
      const c = this.chords[i];
      const d = Math.max(segDist(ax, ay, c), segDist(bx, by, c));
      if (d < eps && d < bestD) {
        bestD = d;
        best = c;
      }
    }
    return best;
  }
}

function segDist(px: number, py: number, c: Chord): number {
  const dx = c.bx - c.ax, dy = c.by - c.ay;
  const l2 = dx * dx + dy * dy;
  let t = l2 > 0 ? ((px - c.ax) * dx + (py - c.ay) * dy) / l2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (c.ax + dx * t), py - (c.ay + dy * t));
}

function chordParam(c: Chord, px: number, py: number): number {
  const dx = c.bx - c.ax, dy = c.by - c.ay;
  const l2 = dx * dx + dy * dy;
  const u = l2 > 0 ? Math.max(0, Math.min(1, ((px - c.ax) * dx + (py - c.ay) * dy) / l2)) : 0;
  return c.ta + (c.tb - c.ta) * u;
}

/** Newton refinement of a curve parameter toward point p, staying within [lo, hi]. */
function refineT(cub: Cubic, t: number, px: number, py: number, lo: number, hi: number): number {
  for (let i = 0; i < 6; i++) {
    const q = cubicPoint(cub, t);
    const d = cubicDerivative(cub, t);
    const den = d.x * d.x + d.y * d.y;
    if (den < 1e-12) break;
    const nt = t - ((q.x - px) * d.x + (q.y - py) * d.y) / den;
    t = Math.max(lo, Math.min(hi, nt));
  }
  return t;
}

function ringsFromGeometry(g: PathGeometry, src: number, index: ChordIndex | null): Ring[] {
  const rings: Ring[] = [];
  for (const pl of flattenGeometry(g, FLATTEN_TOL)) {
    const pts = pl.points;
    if (pts.length < 3) continue;
    const ring: Ring = pts.map((p) => [p.x, p.y]);
    if (index) {
      // chord a→b lies on segment b.seg (segment starts are not repeated when flattening)
      for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i], b = pts[i + 1];
        const seg = b.seg;
        index.chords.push({ ax: a.x, ay: a.y, bx: b.x, by: b.y, src, sub: pl.sub, seg, ta: a.seg === seg ? a.t : 0, tb: b.t });
      }
      // closing chord (implicit close for fills, real segment when closed)
      const a = pts[pts.length - 1], b = pts[0];
      const sp = g.subpaths[pl.sub];
      if (pl.closed) {
        const lastSeg = segmentCount(sp) - 1;
        index.chords.push({ ax: a.x, ay: a.y, bx: b.x, by: b.y, src, sub: pl.sub, seg: lastSeg, ta: a.seg === lastSeg ? a.t : 0, tb: 1 });
      } else {
        index.chords.push({ ax: a.x, ay: a.y, bx: b.x, by: b.y, src, sub: pl.sub, seg: -1, ta: 0, tb: 1 });
      }
    }
    rings.push(ring);
  }
  return rings;
}

function bboxOf(mp: MultiPolygon | Polygon[]) {
  return mpBounds(mp);
}
const overlaps = (a: ReturnType<typeof bboxOf>, b: ReturnType<typeof bboxOf>) =>
  a.minX <= b.maxX && b.minX <= a.maxX && a.minY <= b.maxY && b.minY <= a.maxY;

/** Arrangement faces of a set of regions (each face is a polygon list). */
function arrangementFaces(regions: MultiPolygon[]): Polygon[][] {
  let faces: MultiPolygon[] = [];
  let covered: MultiPolygon = [];
  for (const rp of regions) {
    if (!rp.length) continue;
    const rb = bboxOf(rp);
    const next: MultiPolygon[] = [];
    for (const f of faces) {
      if (!overlaps(bboxOf(f), rb)) {
        next.push(f);
        continue;
      }
      const a = pcIntersection(f, rp);
      const b = pcDifference(f, rp);
      if (a.length) next.push(a);
      if (b.length) next.push(b);
    }
    const fresh = covered.length ? pcDifference(rp, covered) : rp;
    if (fresh.length) next.push(fresh);
    covered = covered.length ? pcUnion(covered, rp) : rp;
    faces = next;
  }
  return faces;
}

/** Region (normalized multipolygon) covered by a geometry under its fill rule. */
export function geometryRegion(g: PathGeometry, src = 0, index: ChordIndex | null = null): MultiPolygon {
  const rings = ringsFromGeometry(g, src, index);
  if (!rings.length) return [];
  if (g.fillRule === 'evenodd') {
    // Simple rings XOR directly. A self-crossing ring is replaced by the XOR of
    // its fan triangles: winding parity at p equals the parity of fan triangles
    // containing p, so this is exact for even-odd.
    const polys: Polygon[] = [];
    for (const r of rings) {
      if (ringSelfIntersects(r)) polys.push(...fanTriangles(r));
      else polys.push([r]);
    }
    if (!polys.length) return [];
    return polys.length === 1 ? pcUnion(polys[0]) : pcXor(polys[0], ...polys.slice(1));
  }
  if (rings.length === 1) return pcUnion([rings[0]]);
  // nonzero with several rings: evaluate winding per arrangement face
  const faces = arrangementFaces(rings.map((r) => pcUnion([r])));
  const keep: Polygon[] = [];
  for (const f of faces)
    for (const poly of f) {
      const ip = interiorPoint(poly);
      if (!ip) continue;
      let w = 0;
      for (const r of rings) w += ringWinding(r, ip);
      if (w !== 0) keep.push(poly);
    }
  return keep.length ? pcUnion(keep[0], ...keep.slice(1)) : [];
}

function fanTriangles(r: Ring): Polygon[] {
  const o = r[0];
  const out: Polygon[] = [];
  for (let i = 1; i < r.length - 1; i++) {
    const a = r[i], b = r[i + 1];
    const cr = (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
    if (Math.abs(cr) > 1e-12) out.push([[o, a, b]]);
  }
  return out;
}

/** O(n²) with bbox pruning; very large rings are conservatively treated as self-intersecting. */
export function ringSelfIntersects(r: Ring): boolean {
  const n = r.length;
  if (n < 4) return false;
  if (n > 3000) return true;
  const segX = (i: number, j: number): boolean => {
    const a = r[i], b = r[(i + 1) % n], c = r[j], d = r[(j + 1) % n];
    if (Math.max(a[0], b[0]) < Math.min(c[0], d[0]) || Math.max(c[0], d[0]) < Math.min(a[0], b[0])) return false;
    if (Math.max(a[1], b[1]) < Math.min(c[1], d[1]) || Math.max(c[1], d[1]) < Math.min(a[1], b[1])) return false;
    const o = (p: number[], q: number[], s: number[]) => (q[0] - p[0]) * (s[1] - p[1]) - (q[1] - p[1]) * (s[0] - p[0]);
    const d1 = o(a, b, c), d2 = o(a, b, d), d3 = o(c, d, a), d4 = o(c, d, b);
    return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
  };
  for (let i = 0; i < n; i++)
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      if (segX(i, j)) return true;
    }
  return false;
}

/** Rebuild Bézier geometry from polygon output using the chord index. */
function reconstruct(mp: MultiPolygon, index: ChordIndex): PathGeometry {
  const subpaths: SubPath[] = [];
  for (const poly of mp)
    for (const ringIn of poly) {
      const ring = ringIn.slice();
      if (ring.length > 1) {
        const f = ring[0], l = ring[ring.length - 1];
        if (f[0] === l[0] && f[1] === l[1]) ring.pop();
      }
      const n = ring.length;
      if (n < 3) continue;
      const src: Array<Chord | null> = [];
      for (let i = 0; i < n; i++) {
        const a = ring[i], b = ring[(i + 1) % n];
        const c = index.find(a[0], a[1], b[0], b[1]);
        src.push(c && c.seg >= 0 ? c : null);
      }
      const key = (c: Chord | null) => (c ? `${c.src}:${c.sub}:${c.seg}` : null);
      // rotate start to a source boundary
      let start = 0;
      for (let i = 0; i < n; i++) {
        const prev = src[(i - 1 + n) % n];
        if (key(prev) !== key(src[i]) || src[i] === null) {
          start = i;
          break;
        }
      }
      const cubics: Cubic[] = [];
      let i = 0;
      while (i < n) {
        const idx = (start + i) % n;
        const c = src[idx];
        const a = ring[idx];
        if (!c) {
          const b = ring[(idx + 1) % n];
          cubics.push({ p0: { x: a[0], y: a[1] }, p1: { x: a[0], y: a[1] }, p2: { x: b[0], y: b[1] }, p3: { x: b[0], y: b[1] } });
          i++;
          continue;
        }
        // extend run while the same source segment continues monotonically
        const k = key(c);
        const t0 = chordParam(c, a[0], a[1]);
        let j = i;
        let lastT = t0;
        let dir = 0;
        while (j < n) {
          const jdx = (start + j) % n;
          const cj = src[jdx];
          if (key(cj) !== k) break;
          const b = ring[(jdx + 1) % n];
          const tb = chordParam(cj!, b[0], b[1]);
          const d = Math.sign(tb - lastT);
          if (dir !== 0 && d !== 0 && d !== dir) break;
          if (d !== 0) dir = d;
          lastT = tb;
          j++;
        }
        if (j === i) j = i + 1;
        const endIdx = (start + j) % n;
        const b = ring[endIdx];
        const orig = getSegment(index.sources[c.src].subpaths[c.sub], c.seg);
        if (isLineLike(orig)) {
          cubics.push({ p0: { x: a[0], y: a[1] }, p1: { x: a[0], y: a[1] }, p2: { x: b[0], y: b[1] }, p3: { x: b[0], y: b[1] } });
        } else {
          const lo = Math.min(t0, lastT) - 0.05, hi = Math.max(t0, lastT) + 0.05;
          const ta = refineT(orig, t0, a[0], a[1], Math.max(0, lo), Math.min(1, hi));
          const tb = refineT(orig, lastT, b[0], b[1], Math.max(0, lo), Math.min(1, hi));
          const piece = subCubic(orig, ta, tb);
          // pin endpoints to the polygon vertices for watertight joins
          piece.p0 = { x: a[0], y: a[1] };
          piece.p3 = { x: b[0], y: b[1] };
          cubics.push(piece);
        }
        i = j;
      }
      if (cubics.length) subpaths.push(cubicsToSubPath(cubics, true));
    }
  return { subpaths, fillRule: 'nonzero' };
}

function prepare(inputs: BooleanInput[]): { regions: MultiPolygon[]; index: ChordIndex } {
  const index = new ChordIndex();
  const regions = inputs.map((inp, i) => {
    const g = inp.matrix ? transformGeometry(inp.geometry, inp.matrix) : inp.geometry;
    for (const sp of g.subpaths)
      for (const p of sp.points)
        if (![p.x, p.y, p.inX, p.inY, p.outX, p.outY].every(Number.isFinite)) throw new BooleanError('Input geometry contains non-finite coordinates');
    index.sources.push(g);
    return geometryRegion(g, i, index);
  });
  index.build();
  return { regions, index };
}

/**
 * Run a boolean op. Inputs are ordered back → front. Returns world-space geometry.
 * `subtract` removes all front shapes from the back-most one ("Minus Front").
 */
export function booleanOp(op: BooleanOp, inputs: BooleanInput[]): PathGeometry {
  if (inputs.length < 2) throw new BooleanError('Pathfinder needs at least two paths');
  const { regions, index } = prepare(inputs);
  let result: MultiPolygon;
  try {
    switch (op) {
      case 'union':
        result = pcUnion(regions[0], ...regions.slice(1));
        break;
      case 'intersect':
        result = pcIntersection(regions[0], ...regions.slice(1));
        break;
      case 'exclude':
        result = pcXor(regions[0], ...regions.slice(1));
        break;
      case 'subtract':
        result = pcDifference(regions[0], ...regions.slice(1));
        break;
    }
  } catch (e) {
    throw new BooleanError(`Boolean operation failed: ${(e as Error).message}`);
  }
  const g = reconstruct(result, index);
  assertFinite(g);
  return g;
}

export interface DividePiece {
  geometry: PathGeometry;
  /** indices of inputs covering this piece; the last is the front-most */
  sources: number[];
}

/** Divide: split all inputs into non-overlapping faces of their arrangement. */
export function dividePaths(inputs: BooleanInput[]): DividePiece[] {
  if (inputs.length < 1) return [];
  const { regions, index } = prepare(inputs);
  const faces = arrangementFaces(regions);
  const pieces: DividePiece[] = [];
  for (const f of faces)
    for (const poly of f) {
      const ip = interiorPoint(poly);
      if (!ip) continue;
      const sources: number[] = [];
      regions.forEach((r, i) => {
        if (r.some((p) => polygonContains(p, ip))) sources.push(i);
      });
      if (!sources.length) continue;
      const g = reconstruct([poly], index);
      if (g.subpaths.length) pieces.push({ geometry: g, sources });
    }
  return pieces;
}

function polygonContains(poly: Polygon, p: { x: number; y: number }): boolean {
  if (ringWinding(poly[0], p) === 0) return false;
  for (let i = 1; i < poly.length; i++) if (ringWinding(poly[i], p) !== 0) return false;
  return true;
}

/** Faces for Shape Builder: same as divide but keeps polygons for fast hit-testing. */
export function shapeBuilderRegions(inputs: BooleanInput[]): Array<DividePiece & { polygon: Polygon }> {
  const { regions, index } = prepare(inputs);
  const out: Array<DividePiece & { polygon: Polygon }> = [];
  for (const f of arrangementFaces(regions))
    for (const poly of f) {
      const ip = interiorPoint(poly);
      if (!ip) continue;
      const sources: number[] = [];
      regions.forEach((r, i) => {
        if (r.some((p) => polygonContains(p, ip))) sources.push(i);
      });
      if (!sources.length) continue;
      out.push({ geometry: reconstruct([poly], index), sources, polygon: poly });
    }
  return out;
}

export function polygonHit(poly: Polygon, p: { x: number; y: number }): boolean {
  return polygonContains(poly, p);
}

/** Merge reconstructed pieces (e.g. Shape Builder merge) into one geometry. */
export function unionGeometries(geoms: PathGeometry[]): PathGeometry {
  if (geoms.length === 1) return geoms[0];
  return booleanOp('union', geoms.map((geometry) => ({ geometry })));
}

/** Convert a raw region to geometry by curve fitting (no source curves available). */
export function regionToGeometry(mp: MultiPolygon, fitTolerance = 0.1): PathGeometry {
  const subpaths: SubPath[] = [];
  for (const poly of mp)
    for (const ring of poly) {
      const pts = ring.map(([x, y]) => ({ x, y }));
      if (pts.length < 3) continue;
      subpaths.push(fitTolerance > 0 ? fitPolylineToSubPath(pts, true, fitTolerance) : { closed: true, points: pts.slice(0, -1).map((p) => ({ x: p.x, y: p.y, inX: p.x, inY: p.y, outX: p.x, outY: p.y, kind: 'corner' as const })) });
    }
  return { subpaths, fillRule: 'nonzero' };
}

function assertFinite(g: PathGeometry): void {
  for (const sp of g.subpaths)
    for (const p of sp.points)
      if (![p.x, p.y, p.inX, p.inY, p.outX, p.outY].every(Number.isFinite)) throw new BooleanError('Boolean produced invalid coordinates');
}
