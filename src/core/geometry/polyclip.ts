// Thin typed wrapper: polygon-clipping ships a default export object at runtime
// while its .d.ts declares named functions.
import pcDefault from 'polygon-clipping';
import type { MultiPolygon, Polygon, Ring, Pair } from 'polygon-clipping';

type Geom = Polygon | MultiPolygon;
interface PC {
  union(g: Geom, ...gs: Geom[]): MultiPolygon;
  intersection(g: Geom, ...gs: Geom[]): MultiPolygon;
  xor(g: Geom, ...gs: Geom[]): MultiPolygon;
  difference(g: Geom, ...gs: Geom[]): MultiPolygon;
}
const pc = pcDefault as unknown as PC;
export type { MultiPolygon, Polygon, Ring, Pair };
export const pcUnion = (g: Geom, ...gs: Geom[]): MultiPolygon => pc.union(g, ...gs);
export const pcIntersection = (g: Geom, ...gs: Geom[]): MultiPolygon => pc.intersection(g, ...gs);
export const pcXor = (g: Geom, ...gs: Geom[]): MultiPolygon => pc.xor(g, ...gs);
export const pcDifference = (g: Geom, ...gs: Geom[]): MultiPolygon => pc.difference(g, ...gs);

export function ringArea(r: Ring): number {
  let a = 0;
  for (let i = 0, n = r.length; i < n; i++) {
    const p = r[i];
    const q = r[(i + 1) % n];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
}

export function multiPolygonArea(mp: MultiPolygon): number {
  let a = 0;
  for (const poly of mp) poly.forEach((ring, i) => (a += i === 0 ? Math.abs(ringArea(ring)) : -Math.abs(ringArea(ring))));
  return a;
}

export function mpBounds(mp: MultiPolygon | Polygon[]): { minX: number; minY: number; maxX: number; maxY: number } {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const poly of mp)
    for (const ring of poly)
      for (const [x, y] of ring) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
  return { minX, minY, maxX, maxY };
}

/**
 * A point strictly inside the polygon (outer ring minus holes), found with a
 * horizontal scanline placed between vertex rows so it never hits a vertex.
 */
export function interiorPoint(poly: Polygon): { x: number; y: number } | null {
  const ys = Array.from(new Set(poly.flatMap((r) => r.map((p) => p[1])))).sort((a, b) => a - b);
  if (ys.length < 2) return null;
  // try gaps ordered by size, preferring the middle
  const gaps: Array<{ y: number; size: number }> = [];
  for (let i = 0; i < ys.length - 1; i++) gaps.push({ y: (ys[i] + ys[i + 1]) / 2, size: ys[i + 1] - ys[i] });
  gaps.sort((a, b) => b.size - a.size);
  for (const g of gaps.slice(0, 8)) {
    const xs: number[] = [];
    for (const ring of poly) {
      for (let i = 0, n = ring.length; i < n; i++) {
        const a = ring[i];
        const b = ring[(i + 1) % n];
        if ((a[1] < g.y && b[1] > g.y) || (b[1] < g.y && a[1] > g.y)) {
          xs.push(a[0] + ((g.y - a[1]) / (b[1] - a[1])) * (b[0] - a[0]));
        }
      }
    }
    xs.sort((a, b) => a - b);
    let best: { x: number; w: number } | null = null;
    for (let i = 0; i + 1 < xs.length; i += 2) {
      const w = xs[i + 1] - xs[i];
      if (w > 1e-9 && (!best || w > best.w)) best = { x: (xs[i] + xs[i + 1]) / 2, w };
    }
    if (best) return { x: best.x, y: g.y };
  }
  return null;
}

export function ringWinding(ring: Ring, p: { x: number; y: number }): number {
  let w = 0;
  const n = ring.length;
  for (let i = 0; i < n; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % n];
    const isLeft = (b[0] - a[0]) * (p.y - a[1]) - (p.x - a[0]) * (b[1] - a[1]);
    if (a[1] <= p.y) {
      if (b[1] > p.y && isLeft > 0) w++;
    } else if (b[1] <= p.y && isLeft < 0) w--;
  }
  return w;
}
