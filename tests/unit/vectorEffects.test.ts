/** Vector effects (takeover §13): Round Corners, Zig Zag, Roughen, Pucker & Bloat as geometry. */
import { describe, expect, it } from 'vitest';
import { applyPathEffect, applyPathEffects } from '../../src/core/geometry/vectorEffects';
import { geometryBounds, getSegment, polygonGeometry, segmentCount, signedArea, type PathGeometry } from '../../src/core/geometry/path';
import { cubicPoint, flattenCubic } from '../../src/core/geometry/bezier';
import { shapeToGeometry } from '../../src/core/geometry/shapes';

const square = (s = 100) => polygonGeometry([{ x: 0, y: 0 }, { x: s, y: 0 }, { x: s, y: s }, { x: 0, y: s }]);
function area(g: PathGeometry): number {
  let a = 0;
  for (const sp of g.subpaths) {
    const pts: Array<{ x: number; y: number }> = [];
    for (let i = 0; i < segmentCount(sp); i++) for (const p of flattenCubic(getSegment(sp, i), 0.01, [], i === 0)) pts.push(p);
    a += signedArea(pts);
  }
  return Math.abs(a);
}
const anchors = (g: PathGeometry) => g.subpaths[0].points.map((p) => ({ x: +p.x.toFixed(3), y: +p.y.toFixed(3) }));

describe('Round Corners', () => {
  it('replaces each corner of a square with a circular arc of the radius', () => {
    const g = applyPathEffect(square(), { type: 'roundCorners', radius: 10 });
    expect(g.subpaths[0].points).toHaveLength(8);
    expect(g.subpaths[0].closed).toBe(true);
    expect(geometryBounds(g)).toMatchObject({ x: 0, y: 0, width: 100, height: 100 });
    // area loses (4 − π)·r² at the four corners
    expect(area(g)).toBeCloseTo(10000 - (4 - Math.PI) * 100, 0);
    // the arcs lie on circles of radius 10 around (10, 10), (90, 10), …
    const sp = g.subpaths[0];
    let checked = 0;
    for (let i = 0; i < segmentCount(sp); i++) {
      const c = getSegment(sp, i);
      const mid = cubicPoint(c, 0.5);
      const cx = mid.x < 50 ? 10 : 90, cy = mid.y < 50 ? 10 : 90;
      if (Math.abs(mid.x - 50) > 30 && Math.abs(mid.y - 50) > 30) {
        expect(Math.hypot(mid.x - cx, mid.y - cy)).toBeCloseTo(10, 1);
        checked++;
      }
    }
    expect(checked).toBe(4);
    // every anchor is smooth now (tangent arcs)
    expect(sp.points.every((p) => p.kind === 'smooth')).toBe(true);
  });

  it('a radius larger than the room shrinks to half of a segment rounded at both ends; open ends stay', () => {
    const pill = applyPathEffect(polygonGeometry([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 20 }, { x: 0, y: 20 }]), { type: 'roundCorners', radius: 50 });
    // the short sides become half circles of radius 10
    expect(geometryBounds(pill)).toMatchObject({ x: 0, y: 0, width: 100, height: 20 });
    expect(area(pill)).toBeCloseTo(2000 - (4 - Math.PI) * 100, 0);
    const L = applyPathEffect(polygonGeometry([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }], false), { type: 'roundCorners', radius: 1000 });
    const pts = anchors(L);
    expect(pts[0]).toEqual({ x: 0, y: 0 });
    expect(pts.at(-1)).toEqual({ x: 100, y: 100 });
    // only one corner: the whole length of both segments is available
    expect(pts).toHaveLength(2);
    expect(L.subpaths[0].closed).toBe(false);
  });

  it('keeps smooth curves (a circle) and straight lines unchanged', () => {
    const circle = shapeToGeometry({ kind: 'ellipse', cx: 0, cy: 0, rx: 50, ry: 50 });
    expect(applyPathEffect(circle, { type: 'roundCorners', radius: 20 })).toBe(circle);
    const line = polygonGeometry([{ x: 0, y: 0 }, { x: 100, y: 0 }], false);
    expect(applyPathEffect(line, { type: 'roundCorners', radius: 20 })).toBe(line);
  });
});

describe('Zig Zag', () => {
  it('pushes evenly spaced points alternately to either side; the anchors stay', () => {
    const g = applyPathEffect(polygonGeometry([{ x: 0, y: 0 }, { x: 100, y: 0 }], false), { type: 'zigZag', size: 10, ridges: 4, smooth: false });
    expect(anchors(g)).toEqual([
      { x: 0, y: 0 },
      { x: 20, y: 10 },
      { x: 40, y: -10 },
      { x: 60, y: 10 },
      { x: 80, y: -10 },
      { x: 100, y: 0 },
    ]);
    expect(g.subpaths[0].points.every((p) => p.kind === 'corner')).toBe(true);
    // smooth: the same points joined with curves
    const w = applyPathEffect(polygonGeometry([{ x: 0, y: 0 }, { x: 100, y: 0 }], false), { type: 'zigZag', size: 10, ridges: 4, smooth: true });
    expect(anchors(w)).toEqual(anchors(g));
    expect(w.subpaths[0].points.slice(1, -1).every((p) => p.kind === 'smooth' && p.outX !== p.x)).toBe(true);
    // a closed square gets ridges on every side; the first one after each corner points outwards
    const z = applyPathEffect(square(), { type: 'zigZag', size: 5, ridges: 3, smooth: false });
    expect(z.subpaths[0].points).toHaveLength(4 + 4 * 3);
    expect(anchors(z).slice(0, 5)).toEqual([{ x: 0, y: 0 }, { x: 25, y: -5 }, { x: 50, y: 5 }, { x: 75, y: -5 }, { x: 100, y: 0 }]);
    // the same with the square drawn the other way round
    const rev = applyPathEffect(polygonGeometry([{ x: 0, y: 0 }, { x: 0, y: 100 }, { x: 100, y: 100 }, { x: 100, y: 0 }]), { type: 'zigZag', size: 5, ridges: 3, smooth: false });
    expect(anchors(rev).slice(0, 2)).toEqual([{ x: 0, y: 0 }, { x: -5, y: 25 }]);
  });

  it('no ridges or no size: unchanged', () => {
    const g = square();
    expect(applyPathEffect(g, { type: 'zigZag', size: 10, ridges: 0, smooth: false })).toBe(g);
    expect(applyPathEffect(g, { type: 'zigZag', size: 0, ridges: 5, smooth: false })).toBe(g);
  });
});

describe('Roughen', () => {
  const fx = (seed: number) => ({ type: 'roughen' as const, size: 4, detail: 10, smooth: false, seed });

  it('is the same for the same seed and different for another; every point stays within the size', () => {
    const a = applyPathEffect(square(), fx(7));
    const b = applyPathEffect(square(), fx(7));
    const c = applyPathEffect(square(), fx(8));
    expect(a).toEqual(b);
    expect(anchors(a)).not.toEqual(anchors(c));
    // 10 points per 100 units: 4 anchors + 10 interior points per side
    expect(a.subpaths[0].points).toHaveLength(4 + 4 * 10);
    // the first anchor was (0, 0)
    const p0 = a.subpaths[0].points[0];
    expect(Math.abs(p0.x)).toBeLessThanOrEqual(4);
    expect(Math.abs(p0.y)).toBeLessThanOrEqual(4);
    const bb = geometryBounds(a)!;
    expect(bb.x).toBeGreaterThanOrEqual(-4);
    expect(bb.x + bb.width).toBeLessThanOrEqual(104);
  });

  it('a huge detail is capped so one effect cannot make millions of points', () => {
    const g = applyPathEffect(square(10000), { type: 'roughen', size: 1, detail: 1000, smooth: false, seed: 1 });
    expect(g.subpaths[0].points.length).toBeLessThanOrEqual(20000 + 4);
  });
});

describe('Pucker & Bloat', () => {
  it('Bloat pushes the sides out, Pucker pulls them in; the anchors stay', () => {
    const bloat = applyPathEffect(square(), { type: 'puckerBloat', amount: 50 });
    const pucker = applyPathEffect(square(), { type: 'puckerBloat', amount: -50 });
    expect(anchors(bloat)).toEqual(anchors(square()));
    expect(anchors(pucker)).toEqual(anchors(square()));
    // the middle of the top side (y = 0)
    const topMid = (g: PathGeometry) => cubicPoint(getSegment(g.subpaths[0], 0), 0.5);
    expect(topMid(bloat).y).toBeLessThan(-5);
    expect(topMid(pucker).y).toBeGreaterThan(5);
    expect(area(bloat)).toBeGreaterThan(10000);
    expect(area(pucker)).toBeLessThan(10000);
  });
});

describe('effect lists', () => {
  it('apply in order and skip disabled effects', () => {
    const g = square();
    const r = { type: 'roundCorners' as const, radius: 10, enabled: true };
    const z = { type: 'zigZag' as const, size: 5, ridges: 2, smooth: false, enabled: true };
    expect(applyPathEffects(g, [{ ...r, enabled: false }])).toBe(g);
    const rz = applyPathEffects(g, [r, z]);
    const zr = applyPathEffects(g, [z, r]);
    expect(anchors(rz)).not.toEqual(anchors(zr));
    // zig zag after rounding: 8 anchors, 2 ridges on each of the 8 segments
    expect(rz.subpaths[0].points).toHaveLength(8 + 8 * 2);
  });
});

describe('Zig Zag on corners', () => {
  it('the smooth wave keeps the corners of the path sharp: nothing reaches past the tips', () => {
    const star = shapeToGeometry({ kind: 'star', cx: 0, cy: 0, outer: 50, inner: 25, points: 5, rotation: 0 });
    const w = applyPathEffect(star, { type: 'zigZag', size: 4, ridges: 3, smooth: true });
    const tips = star.subpaths[0].points.filter((_, i) => i % 2 === 0);
    // the tips are still anchors, with no handles
    for (const tp of tips) {
      const a = w.subpaths[0].points.find((p) => Math.hypot(p.x - tp.x, p.y - tp.y) < 1e-6)!;
      expect(a).toMatchObject({ kind: 'corner', inX: a.x, outX: a.x });
    }
    // and no part of the outline reaches past the tips
    const far = Math.max(...w.subpaths[0].points.flatMap((_, i) => {
      const c = getSegment(w.subpaths[0], i);
      return [0.25, 0.5, 0.75].map((t) => Math.hypot(cubicPoint(c, t).x, cubicPoint(c, t).y));
    }));
    expect(far).toBeLessThan(50 + 0.01);
  });
});
