import { describe, expect, it } from 'vitest';
import { traceImage, kmeans, DEFAULT_TRACE } from '../../src/features/imageTrace';
import type { PixelBuffer } from '../../src/engine/raster/surface';
import { flattenGeometry } from '../../src/core/geometry/path';
import type { PathGeometry } from '../../src/core/geometry/path';

/** a W×H RGBA image painted by f(x, y) → [r, g, b, a] */
function img(W: number, H: number, f: (x: number, y: number) => [number, number, number, number]): PixelBuffer {
  const data = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) data.set(f(x + 0.5, y + 0.5), (y * W + x) * 4);
  return { width: W, height: H, channels: 4, data };
}

/** even-odd area of a flattened polygon set */
function polys(g: PathGeometry): Array<Array<{ x: number; y: number }>> {
  return flattenGeometry(g, 0.05).map((f) => f.points);
}
function area(ps: Array<Array<{ x: number; y: number }>>): number {
  // even-odd with the outer ring first, holes after
  let s = 0;
  ps.forEach((p, k) => {
    let a = 0;
    for (let i = 0, j = p.length - 1; i < p.length; j = i++) a += (p[j].x + p[i].x) * (p[j].y - p[i].y);
    s += Math.abs(a / 2) * (k === 0 ? 1 : -1);
  });
  return s;
}

const WHITE: [number, number, number, number] = [255, 255, 255, 255];

describe('Generate Vector (image trace)', () => {
  it('black and white: a dark square becomes one closed shape of the same size', () => {
    const b = img(60, 60, (x, y) => (x > 10 && x < 50 && y > 15 && y < 45 ? [10, 10, 10, 255] : WHITE));
    const r = traceImage(b, { ...DEFAULT_TRACE, mode: 'bw' });
    expect(r.layers).toHaveLength(1);
    expect(r.layers[0].color).toEqual({ r: 0, g: 0, b: 0, a: 1 });
    const g = r.layers[0].geometry;
    expect(g.subpaths).toHaveLength(1);
    expect(g.subpaths[0].closed).toBe(true);
    const ps = polys(g);
    // 40 × 30 px with its corners kept sharp
    expect(area(ps)).toBeCloseTo(1200, 0);
    const xs = ps[0].map((p) => p.x), ys = ps[0].map((p) => p.y);
    expect(Math.min(...xs)).toBeCloseTo(10, 1);
    expect(Math.max(...xs)).toBeCloseTo(50, 1);
    expect(Math.min(...ys)).toBeCloseTo(15, 1);
    expect(Math.max(...ys)).toBeCloseTo(45, 1);
    // four corners, four straight sides
    expect(g.subpaths[0].points).toHaveLength(4);
  });

  it('a ring keeps its hole (two subpaths, even-odd)', () => {
    const b = img(80, 80, (x, y) => {
      const d = Math.hypot(x - 40, y - 40);
      return d < 30 && d > 15 ? [0, 0, 0, 255] : WHITE;
    });
    const r = traceImage(b, { ...DEFAULT_TRACE, mode: 'bw' });
    const g = r.layers[0].geometry;
    expect(g.fillRule).toBe('evenodd');
    expect(g.subpaths).toHaveLength(2);
    // π(30² − 15²) ≈ 2121
    expect(Math.abs(area(polys(g)) - Math.PI * (900 - 225))).toBeLessThan(60);
    // curves, not a pixel staircase: far fewer anchors than boundary pixels
    expect(g.subpaths[0].points.length).toBeLessThan(40);
  });

  it('colour: each colour becomes a shape in that colour, white is left out, the largest is at the bottom', () => {
    const b = img(90, 60, (x) => (x < 30 ? [220, 30, 30, 255] : x < 70 ? [20, 60, 200, 255] : WHITE));
    const r = traceImage(b, { ...DEFAULT_TRACE, mode: 'color', colors: 3 });
    expect(r.layers.map((l) => [l.color.r, l.color.g, l.color.b])).toEqual([
      [20, 60, 200],
      [220, 30, 30],
    ]);
  });

  it('colour: two small colours on a mostly white image each keep their own shape', () => {
    // white covers ~64 %: seeding by brightness alone would merge red and blue (similar luminance)
    const b = img(120, 80, (x, y) => (x > 10 && x < 50 && y > 10 && y < 50 ? [220, 20, 20, 255] : x > 70 && x < 100 && y > 20 && y < 70 ? [20, 40, 220, 255] : WHITE));
    const r = traceImage(b, { ...DEFAULT_TRACE, mode: 'color', colors: 3 });
    expect(r.layers.map((l) => [l.color.r, l.color.g, l.color.b])).toEqual([
      [220, 20, 20],
      [20, 40, 220],
    ]);
    // the same with the default six colours (no extra shapes from splitting a flat colour)
    expect(traceImage(b, DEFAULT_TRACE).layers).toHaveLength(2);
  });

  it('specks under the minimum area are dropped; transparent pixels are never traced', () => {
    const b = img(40, 40, (x, y) => (x > 5 && x < 7 && y > 5 && y < 7 ? [0, 0, 0, 255] : x > 20 ? [0, 0, 0, 0] : WHITE));
    expect(traceImage(b, { ...DEFAULT_TRACE, mode: 'bw', minArea: 6 }).layers).toHaveLength(0);
    expect(traceImage(b, { ...DEFAULT_TRACE, mode: 'bw', minArea: 0 }).layers).toHaveLength(1);
  });

  it('k-means is deterministic and finds well separated colours', () => {
    const b = img(20, 20, (x) => (x < 10 ? [250, 0, 0, 255] : [0, 0, 250, 255]));
    const a1 = kmeans(b.data, 400, 2), a2 = kmeans(b.data, 400, 2);
    expect(a1.centers).toEqual(a2.centers);
    expect(a1.centers.map((c) => c.map(Math.round)).sort()).toEqual([[0, 0, 250], [250, 0, 0]].sort());
  });
});
