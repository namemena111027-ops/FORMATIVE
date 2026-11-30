import { describe, expect, it } from 'vitest';
import { booleanOp, dividePaths, geometryRegion } from '../../src/core/geometry/boolean';
import { rectSubPath, ellipseSubPath } from '../../src/core/geometry/shapes';
import { geometryBounds, pointInGeometry, type PathGeometry, geometryIsFinite, segments } from '../../src/core/geometry/path';
import { multiPolygonArea } from '../../src/core/geometry/polyclip';
import { outlineStroke, offsetPath } from '../../src/core/geometry/offset';
import { parseSvgPathData } from '../../src/core/geometry/svgPath';
import { isLineLike } from '../../src/core/geometry/bezier';

const rect = (x: number, y: number, w: number, h: number): PathGeometry => ({ subpaths: [rectSubPath(x, y, w, h)], fillRule: 'nonzero' });
const circle = (cx: number, cy: number, r: number): PathGeometry => ({ subpaths: [ellipseSubPath(cx, cy, r, r)], fillRule: 'nonzero' });
const area = (g: PathGeometry) => multiPolygonArea(geometryRegion(g));

describe('pathfinder booleans', () => {
  const A = rect(0, 0, 100, 100);
  const B = rect(50, 50, 100, 100);

  it('union / intersect / subtract / exclude areas are correct', () => {
    expect(area(booleanOp('union', [{ geometry: A }, { geometry: B }]))).toBeCloseTo(17500, 3);
    expect(area(booleanOp('intersect', [{ geometry: A }, { geometry: B }]))).toBeCloseTo(2500, 3);
    expect(area(booleanOp('subtract', [{ geometry: A }, { geometry: B }]))).toBeCloseTo(7500, 3);
    expect(area(booleanOp('exclude', [{ geometry: A }, { geometry: B }]))).toBeCloseTo(15000, 3);
  });

  it('results are valid paths (not groups), finite, and hit-testable', () => {
    const u = booleanOp('union', [{ geometry: A }, { geometry: B }]);
    expect(u.subpaths.length).toBe(1);
    expect(geometryIsFinite(u)).toBe(true);
    expect(pointInGeometry(u, { x: 120, y: 120 })).toBe(true);
    expect(pointInGeometry(u, { x: 120, y: 20 })).toBe(false);
    const sub = booleanOp('subtract', [{ geometry: rect(0, 0, 100, 100) }, { geometry: rect(25, 25, 50, 50) }]);
    expect(sub.subpaths.length).toBe(2); // outer + hole
    expect(pointInGeometry(sub, { x: 50, y: 50 })).toBe(false);
    expect(pointInGeometry(sub, { x: 10, y: 10 })).toBe(true);
  });

  it('keeps original Bézier curves exactly (curve reconstruction)', () => {
    const u = booleanOp('union', [{ geometry: circle(0, 0, 50) }, { geometry: rect(0, -10, 100, 20) }]);
    const curves = [...segments(u)].filter((s) => !isLineLike(s.cubic));
    expect(curves.length).toBeGreaterThan(0);
    expect(curves.length).toBeLessThan(10); // not a polyline of hundreds of pieces
    // every on-curve sample of a curved segment lies on the circle
    for (const s of curves)
      for (const t of [0.25, 0.5, 0.75]) {
        const mt = 1 - t;
        const c = s.cubic;
        const x = mt ** 3 * c.p0.x + 3 * mt * mt * t * c.p1.x + 3 * mt * t * t * c.p2.x + t ** 3 * c.p3.x;
        const y = mt ** 3 * c.p0.y + 3 * mt * mt * t * c.p1.y + 3 * mt * t * t * c.p2.y + t ** 3 * c.p3.y;
        expect(Math.hypot(x, y)).toBeCloseTo(50, 1);
      }
    const b = geometryBounds(u)!;
    expect(b.x).toBeCloseTo(-50, 1);
    expect(b.x + b.width).toBeCloseTo(100, 6);
  });

  it('handles world matrices', () => {
    const r = booleanOp('intersect', [{ geometry: A, matrix: [1, 0, 0, 1, 50, 0] }, { geometry: A }]);
    expect(area(r)).toBeCloseTo(5000, 3);
  });

  it('respects evenodd and nonzero compound inputs', () => {
    const donutEO: PathGeometry = { subpaths: [rectSubPath(0, 0, 100, 100), rectSubPath(25, 25, 50, 50)], fillRule: 'evenodd' };
    expect(area(donutEO)).toBeCloseTo(7500, 3);
    const sameDirNZ: PathGeometry = { ...donutEO, fillRule: 'nonzero' };
    expect(area(sameDirNZ)).toBeCloseTo(10000, 3);
    // reversed inner ring under nonzero is a hole
    const hole = parseSvgPathData('M0 0H100V100H0Z M25 25V75H75V25Z');
    expect(area(hole)).toBeCloseTo(7500, 3);
  });

  it('degenerate inputs fail safely', () => {
    const empty: PathGeometry = { subpaths: [], fillRule: 'nonzero' };
    const r = booleanOp('union', [{ geometry: empty }, { geometry: A }]);
    expect(area(r)).toBeCloseTo(10000, 3);
    const zeroArea = parseSvgPathData('M0 0L100 0L50 0Z');
    expect(area(booleanOp('intersect', [{ geometry: zeroArea }, { geometry: A }]))).toBeCloseTo(0, 6);
    expect(() => booleanOp('union', [{ geometry: A }])).toThrow();
    const bad: PathGeometry = { subpaths: [{ closed: true, points: [{ x: NaN, y: 0, inX: 0, inY: 0, outX: 0, outY: 0, kind: 'corner' }, { x: 1, y: 1, inX: 1, inY: 1, outX: 1, outY: 1, kind: 'corner' }, { x: 0, y: 1, inX: 0, inY: 1, outX: 0, outY: 1, kind: 'corner' }] }], fillRule: 'nonzero' };
    expect(() => booleanOp('union', [{ geometry: bad }, { geometry: A }])).toThrow();
  });

  it('self-intersecting star (nonzero) unions correctly', () => {
    const star = parseSvgPathData('M50 0 L79 90 L2 35 L98 35 L21 90 Z');
    const nz = area(star);
    const eo = area({ ...star, fillRule: 'evenodd' });
    expect(nz).toBeGreaterThan(eo); // nonzero fills the pentagon center
  });

  it('divide splits overlapping shapes into faces with sources', () => {
    const pieces = dividePaths([{ geometry: A }, { geometry: B }]);
    expect(pieces.length).toBe(3);
    const overlap = pieces.find((p) => p.sources.length === 2)!;
    expect(area(overlap.geometry)).toBeCloseTo(2500, 3);
    const total = pieces.reduce((s, p) => s + area(p.geometry), 0);
    expect(total).toBeCloseTo(17500, 2);
  });
});

describe('offset & outline', () => {
  it('outline stroke of a line produces a rectangle-ish area', () => {
    const line = parseSvgPathData('M0 0L100 0');
    const o = outlineStroke(line, 10, 'miter', 'butt');
    expect(area(o)).toBeCloseTo(1000, 0);
    const sq = outlineStroke(line, 10, 'miter', 'square');
    expect(area(sq)).toBeCloseTo(1100, 0);
  });

  it('offset grows and shrinks a square', () => {
    const sq = rect(0, 0, 100, 100);
    expect(area(offsetPath(sq, 10, 'miter'))).toBeCloseTo(14400, -1);
    expect(area(offsetPath(sq, -10, 'miter'))).toBeCloseTo(6400, -1);
  });
});
