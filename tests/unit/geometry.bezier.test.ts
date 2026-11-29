import { describe, expect, it } from 'vitest';
import { cubicBounds, cubicLength, cubicNearest, cubicPoint, cubicTAtLength, flattenCubic, splitCubic, subCubic, svgArcToCubics, type Cubic } from '../../src/core/geometry/bezier';

const c: Cubic = { p0: { x: 0, y: 0 }, p1: { x: 0, y: 100 }, p2: { x: 100, y: 100 }, p3: { x: 100, y: 0 } };

describe('bezier', () => {
  it('evaluates endpoints and midpoint', () => {
    expect(cubicPoint(c, 0)).toEqual({ x: 0, y: 0 });
    expect(cubicPoint(c, 1)).toEqual({ x: 100, y: 0 });
    const m = cubicPoint(c, 0.5);
    expect(m.x).toBeCloseTo(50);
    expect(m.y).toBeCloseTo(75);
  });

  it('split halves reproduce the original curve', () => {
    const [l, r] = splitCubic(c, 0.3);
    for (const t of [0, 0.25, 0.5, 0.75, 1]) {
      const a = cubicPoint(l, t);
      const b = cubicPoint(c, 0.3 * t);
      expect(a.x).toBeCloseTo(b.x, 9);
      expect(a.y).toBeCloseTo(b.y, 9);
      const a2 = cubicPoint(r, t);
      const b2 = cubicPoint(c, 0.3 + 0.7 * t);
      expect(a2.x).toBeCloseTo(b2.x, 9);
      expect(a2.y).toBeCloseTo(b2.y, 9);
    }
  });

  it('subCubic supports reversed ranges', () => {
    const s = subCubic(c, 0.8, 0.2);
    const p = cubicPoint(s, 0);
    const q = cubicPoint(c, 0.8);
    expect(p.x).toBeCloseTo(q.x, 9);
    expect(p.y).toBeCloseTo(q.y, 9);
  });

  it('tight bounds include the curve extreme (y=75)', () => {
    const b = cubicBounds(c);
    expect(b.x).toBeCloseTo(0);
    expect(b.width).toBeCloseTo(100);
    expect(b.height).toBeCloseTo(75, 6);
  });

  it('flattening stays within tolerance', () => {
    const tol = 0.1;
    const pts = flattenCubic(c, tol);
    for (let i = 0; i < pts.length - 1; i++) {
      // check the curve point midway in t lies near the chord
      const tm = (pts[i].t + pts[i + 1].t) / 2;
      const q = cubicPoint(c, tm);
      const a = pts[i], b = pts[i + 1];
      const l = Math.hypot(b.x - a.x, b.y - a.y);
      const d = Math.abs((b.x - a.x) * (a.y - q.y) - (a.x - q.x) * (b.y - a.y)) / l;
      expect(d).toBeLessThanOrEqual(tol * 1.01);
    }
  });

  it('arc length of a straight cubic equals chord length; t-at-length inverts', () => {
    const line: Cubic = { p0: { x: 0, y: 0 }, p1: { x: 10, y: 0 }, p2: { x: 20, y: 0 }, p3: { x: 30, y: 0 } };
    expect(cubicLength(line)).toBeCloseTo(30, 6);
    const L = cubicLength(c);
    for (const s of [0.1, 0.5, 0.9]) {
      const t = cubicTAtLength(c, L * s, L);
      expect(cubicLength(c, t)).toBeCloseTo(L * s, 4);
    }
  });

  it('nearest point finds on-curve points', () => {
    const q = cubicPoint(c, 0.37);
    const r = cubicNearest(c, q);
    expect(r.distance).toBeLessThan(1e-6);
    expect(r.t).toBeCloseTo(0.37, 5);
  });

  it('svg arc produces a semicircle with correct midpoint', () => {
    const cubics = svgArcToCubics(0, 0, 50, 50, 0, false, true, 100, 0);
    expect(cubics.length).toBeGreaterThanOrEqual(2);
    const all = cubics.flatMap((cc) => [0, 0.5, 1].map((t) => cubicPoint(cc, t)));
    for (const p of all) expect(Math.hypot(p.x - 50, p.y)).toBeCloseTo(50, 1);
    const minY = Math.min(...all.map((p) => p.y));
    expect(minY).toBeCloseTo(-50, 1);
  });
});
