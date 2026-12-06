/** Effect ▸ Warp (format v9) and the Transform effect's reference point. */
import { describe, expect, it } from 'vitest';
import { applyPathEffect, MAX_EFFECT_POINTS, WARP_STYLES, warpPoint, type WarpStyle } from '../../src/core/geometry/vectorEffects';
import { geometryBounds, getSegment, segmentCount, type PathGeometry } from '../../src/core/geometry/path';
import { cubicPoint } from '../../src/core/geometry/bezier';
import { shapeToGeometry } from '../../src/core/geometry/shapes';
import { checkDocumentSchema } from '../../src/core/serialization/schema';
import { migrate } from '../../src/core/serialization/migrations';
import { createDocument, createShape, makeFill, solid, rgba } from '../../src/core/document/factory';
import { insertNode } from '../../src/core/document/tree';
import { FORMAT_VERSION } from '../../src/core/document/types';
import type { Vec2 } from '../../src/core/geometry/vec';

type W = Extract<Parameters<typeof applyPathEffect>[1], { type: 'warp' }>;
const warp = (p: Partial<W>): W => ({ type: 'warp', style: 'arc', vertical: false, bend: 50, distortH: 0, distortV: 0, ...p });
const rect = (): PathGeometry => shapeToGeometry({ kind: 'rect', x: 0, y: 0, width: 200, height: 100, radius: 0 });
const circle = (): PathGeometry => shapeToGeometry({ kind: 'ellipse', cx: 100, cy: 50, rx: 100, ry: 50 });

/** points along the outline (every segment, `n` per segment) */
function samples(g: PathGeometry, n = 12): Vec2[] {
  const out: Vec2[] = [];
  for (const sp of g.subpaths) for (let i = 0; i < segmentCount(sp); i++) for (let k = 0; k < n; k++) out.push(cubicPoint(getSegment(sp, i), k / n));
  return out;
}
/** distance from p to the outline (finely sampled) */
function distTo(g: PathGeometry, p: Vec2, dense: Vec2[]): number {
  void g;
  let d = Infinity;
  for (const q of dense) d = Math.min(d, Math.hypot(q.x - p.x, q.y - p.y));
  return d;
}
/** where the warp sends a point of the 200 × 100 rectangle at (0, 0) */
function expected(style: WarpStyle, vertical: boolean, bend: number, p: Vec2): Vec2 {
  const hw = 100, hh = 50, u = (p.x - 100) / hw, v = (p.y - 50) / hh;
  const [a, b] = vertical ? ((r) => [r[1], r[0]])(warpPoint(style, v, u, bend, hw / hh)) : warpPoint(style, u, v, bend, hh / hw);
  return { x: 100 + a * hw, y: 50 + b * hh };
}

describe('Warp effect', () => {
  it('bend 0 and no distortion changes nothing', () => {
    const g = rect();
    for (const style of WARP_STYLES) expect(applyPathEffect(g, warp({ style, bend: 0 }))).toBe(g);
  });

  for (const vertical of [false, true])
    it(`every style follows its formula along the whole outline (${vertical ? 'vertical' : 'horizontal'}): within 0.5 px on a 200 × 100 shape`, () => {
      for (const style of WARP_STYLES)
        for (const g of [rect(), circle()]) {
          const out = applyPathEffect(g, warp({ style, vertical, bend: 60 }));
          const dense = samples(out, 40);
          for (const p of samples(g)) {
            const want = expected(style, vertical, 0.6, p);
            expect(distTo(out, want, dense), `${style} at ${p.x.toFixed(1)},${p.y.toFixed(1)}`).toBeLessThan(0.5);
          }
        }
    });

  it('no style folds the shape over itself: the local stretching keeps its orientation everywhere in the box (bend ±100 %, 1:4 to 4:1)', () => {
    const h = 1e-5;
    for (const style of WARP_STYLES)
      for (const k of [0.25, 0.5, 1, 2, 4])
        for (const b of [-1, -0.5, 0.5, 1])
          for (let i = 0; i <= 10; i++)
            for (let j = 0; j <= 10; j++) {
              const u = -1 + i / 5, v = -1 + j / 5;
              const pu = warpPoint(style, u + h, v, b, k), mu = warpPoint(style, u - h, v, b, k);
              const pv = warpPoint(style, u, v + h, b, k), mv = warpPoint(style, u, v - h, b, k);
              const det = ((pu[0] - mu[0]) * (pv[1] - mv[1]) - (pv[0] - mv[0]) * (pu[1] - mu[1])) / (4 * h * h);
              expect(det, `${style} k ${k} bend ${b} at ${u.toFixed(1)},${v.toFixed(1)}`).toBeGreaterThan(-1e-6);
            }
  });

  it('Fisheye magnifies the middle and bulges the sides of a rectangle; the corners stay', () => {
    const out = applyPathEffect(rect(), warp({ style: 'fisheye', bend: 100 }));
    const b = geometryBounds(out)!;
    expect(b.height).toBeGreaterThan(110);
    expect(expected('fisheye', false, 1, { x: 0, y: 0 })).toEqual({ x: 0, y: 0 });
  });

  it('Arc bends the rectangle upwards like a rainbow: the middle of the top stays, its ends drop; corners stay corners', () => {
    const out = applyPathEffect(rect(), warp({ style: 'arc', bend: 50 }));
    const pts = out.subpaths[0].points;
    expect(pts.filter((p) => p.kind === 'corner')).toHaveLength(4);
    const top = expected('arc', false, 0.5, { x: 100, y: 0 });
    expect(top.x).toBeCloseTo(100);
    expect(top.y).toBeCloseTo(0);
    const end = expected('arc', false, 0.5, { x: 0, y: 0 });
    expect(end.y).toBeGreaterThan(20);
    // negative bend: a bowl
    expect(expected('arc', false, -0.5, { x: 0, y: 0 }).y).toBeLessThan(-20);
  });

  it('smooth joins stay smooth (an ellipse bulged has only smooth anchors); the point count stays within the budget', () => {
    const out = applyPathEffect(circle(), warp({ style: 'bulge', bend: 80 }));
    expect(out.subpaths[0].points.every((p) => p.kind === 'smooth')).toBe(true);
    const b = geometryBounds(out)!;
    expect(b.height).toBeGreaterThan(150); // top and bottom pushed out in the middle
    // 2000 long spokes would be cut into about 24 000 pieces: the cutting is capped by the point budget
    const n = 2000;
    const spokes: PathGeometry = { fillRule: 'nonzero', subpaths: [{ closed: true, points: Array.from({ length: n }, (_, i) => {
      const r = i % 2 ? 1000 : 1, a = (i / n) * Math.PI * 2, x = r * Math.cos(a), y = r * Math.sin(a);
      return { x, y, inX: x, inY: y, outX: x, outY: y, kind: 'corner' as const };
    }) }] };
    const capped = applyPathEffect(spokes, warp({ style: 'flag', bend: 50 }));
    expect(capped.subpaths[0].points.length).toBeLessThanOrEqual(MAX_EFFECT_POINTS + n);
    expect(capped.subpaths[0].points.length).toBeGreaterThan(n);
  });

  it('distortion: horizontal makes the right side taller, vertical makes the bottom wider; a straight line still bends', () => {
    const out = applyPathEffect(rect(), warp({ style: 'arc', bend: 0, distortH: 60 }));
    const right = out.subpaths[0].points.filter((p) => p.x > 199);
    const left = out.subpaths[0].points.filter((p) => p.x < 1);
    const span = (ps: Vec2[]) => Math.max(...ps.map((p) => p.y)) - Math.min(...ps.map((p) => p.y));
    expect(span(right)).toBeGreaterThan(span(left) * 1.5);
    const outV = applyPathEffect(rect(), warp({ style: 'arc', bend: 0, distortV: 60 }));
    const bottom = outV.subpaths[0].points.filter((p) => p.y > 99), topRow = outV.subpaths[0].points.filter((p) => p.y < 1);
    const wspan = (ps: Vec2[]) => Math.max(...ps.map((p) => p.x)) - Math.min(...ps.map((p) => p.x));
    expect(wspan(bottom)).toBeGreaterThan(wspan(topRow) * 1.5);
    const line: PathGeometry = { fillRule: 'nonzero', subpaths: [{ closed: false, points: [{ x: 0, y: 0, inX: 0, inY: 0, outX: 0, outY: 0, kind: 'corner' }, { x: 200, y: 0, inX: 200, inY: 0, outX: 200, outY: 0, kind: 'corner' }] }] };
    // warped as if 50 tall (a quarter of 200): the middle rises by bend × 25
    const bent = applyPathEffect(line, warp({ style: 'arch', bend: 50 }));
    expect(geometryBounds(bent)!.height).toBeCloseTo(12.5, 1);
  });
});

describe('Transform effect reference point (v9)', () => {
  it('scaling about the top-left corner keeps that corner; the centre when absent', () => {
    const tf = { type: 'transform' as const, scaleX: 50, scaleY: 50, moveX: 0, moveY: 0, angle: 0, reflectX: false, reflectY: false, copies: 0 };
    expect(geometryBounds(applyPathEffect(rect(), { ...tf, originX: 0, originY: 0 }))).toMatchObject({ x: 0, y: 0, width: 100, height: 50 });
    expect(geometryBounds(applyPathEffect(rect(), { ...tf, originX: 1, originY: 1 }))).toMatchObject({ x: 100, y: 50 });
    expect(geometryBounds(applyPathEffect(rect(), tf))).toMatchObject({ x: 50, y: 25 });
  });
});

describe('format v9', () => {
  it('the schema checks warp and the reference point; v8 files migrate unchanged', () => {
    expect(FORMAT_VERSION).toBeGreaterThanOrEqual(9);
    const r = createShape({ kind: 'rect', x: 0, y: 0, width: 10, height: 10, radius: 0 }, { fills: [makeFill(solid(rgba(1, 2, 3)))], strokes: [] });
    const doc = (fx: unknown[]) => insertNode(createDocument({ width: 50, height: 50 }), { ...r, pathEffects: fx as never });
    expect(checkDocumentSchema(doc([{ id: 'a', enabled: true, ...warp({ style: 'twist', vertical: true }) }]))).toEqual([]);
    expect(checkDocumentSchema(doc([{ id: 'a', enabled: true, ...warp({ style: 'spiral' as never }) }])).length).toBeGreaterThan(0);
    expect(checkDocumentSchema(doc([{ id: 'a', enabled: true, ...warp({ bend: 150 }) }])).length).toBeGreaterThan(0);
    const tf = { id: 't', enabled: true, type: 'transform', scaleX: 100, scaleY: 100, moveX: 0, moveY: 0, angle: 0, reflectX: false, reflectY: false, copies: 0 };
    expect(checkDocumentSchema(doc([{ ...tf, originX: 0, originY: 1 }]))).toEqual([]);
    expect(checkDocumentSchema(doc([{ ...tf, originX: 2 }])).length).toBeGreaterThan(0);
    const v8 = { ...createDocument({ width: 10, height: 10 }), formatVersion: 8 } as Record<string, unknown>;
    expect(migrate(v8, 8).applied[0]).toBe(8);
  });
});
