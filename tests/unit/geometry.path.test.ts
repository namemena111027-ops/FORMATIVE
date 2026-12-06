import { describe, expect, it } from 'vitest';
import { parseSvgPathData } from '../../src/core/geometry/svgPath';
import {
  toSvgPathData, geometryBounds, pointInGeometry, insertPointAt, deletePoint, moveHandle, convertAnchor, distanceToOutline,
  cleanGeometry, geometryLength, pointAtLength, getSegment, transformGeometry, flattenGeometry, corner,
} from '../../src/core/geometry/path';
import { shapeToGeometry, rectSubPath } from '../../src/core/geometry/shapes';
import { cubicLength, cubicPoint } from '../../src/core/geometry/bezier';
import { translate } from '../../src/core/geometry/matrix';

describe('svg path parsing', () => {
  it('round-trips absolute commands', () => {
    const d = 'M10 10L90 10C90 50 50 90 10 90Z';
    const g = parseSvgPathData(d);
    expect(toSvgPathData(g)).toBe(d);
  });

  it('handles relative, H/V, S, Q, T, A and implicit repeats', () => {
    const g = parseSvgPathData('m10,10 h80 v80 h-80 z M 0 0 l 10 0 10 10 s 10 10 20 0 q 5 5 10 0 t 10 0 a 5 5 0 0 1 10 0');
    expect(g.subpaths.length).toBe(2);
    expect(g.subpaths[0].closed).toBe(true);
    expect(g.subpaths[0].points.length).toBe(4);
    const b = geometryBounds({ ...g, subpaths: [g.subpaths[0]] })!;
    expect(b).toEqual({ x: 10, y: 10, width: 80, height: 80 });
    const last = g.subpaths[1].points.at(-1)!;
    expect(last.x).toBeCloseTo(70);
    expect(last.y).toBeCloseTo(10);
  });

  it('rejects malformed data and non-finite numbers', () => {
    expect(() => parseSvgPathData('M 10 10 L abc')).toThrow();
    expect(() => parseSvgPathData('10 10')).toThrow();
    expect(() => parseSvgPathData('M 10 10 L 1e999 5')).toThrow();
  });
});

describe('path editing', () => {
  const sq = { subpaths: [rectSubPath(0, 0, 100, 100)], fillRule: 'nonzero' as const };

  it('fill hit test with nonzero and evenodd', () => {
    expect(pointInGeometry(sq, { x: 50, y: 50 })).toBe(true);
    expect(pointInGeometry(sq, { x: 150, y: 50 })).toBe(false);
    const donut = { subpaths: [rectSubPath(0, 0, 100, 100), rectSubPath(25, 25, 50, 50)], fillRule: 'evenodd' as const };
    expect(pointInGeometry(donut, { x: 50, y: 50 })).toBe(false);
    expect(pointInGeometry(donut, { x: 10, y: 50 })).toBe(true);
    // nonzero with same-direction inner ring stays filled
    expect(pointInGeometry({ ...donut, fillRule: 'nonzero' }, { x: 50, y: 50 })).toBe(true);
  });

  it('inserting an anchor preserves the curve shape exactly', () => {
    const g = parseSvgPathData('M0 0C0 100 100 100 100 0');
    const before = getSegment(g.subpaths[0], 0);
    const { geometry, index } = insertPointAt(g, 0, 0, 0.4);
    expect(index).toBe(1);
    expect(geometry.subpaths[0].points.length).toBe(3);
    const s0 = getSegment(geometry.subpaths[0], 0);
    const s1 = getSegment(geometry.subpaths[0], 1);
    for (const t of [0.1, 0.5, 0.9]) {
      const a = cubicPoint(s0, t);
      const b = cubicPoint(before, 0.4 * t);
      expect(a.x).toBeCloseTo(b.x, 9);
      const c = cubicPoint(s1, t);
      const d = cubicPoint(before, 0.4 + 0.6 * t);
      expect(c.y).toBeCloseTo(d.y, 9);
    }
  });

  it('delete anchor removes it and keeps path valid', () => {
    const g = deletePoint(sq, 0, 2);
    expect(g.subpaths[0].points.length).toBe(3);
    expect(g.subpaths[0].closed).toBe(true);
    const g2 = deletePoint(deletePoint(g, 0, 0), 0, 0);
    expect(g2.subpaths[0].closed).toBe(false);
  });

  it('smooth handles stay collinear; alt-break makes corner', () => {
    let g = convertAnchor(sq, 0, 1, 'smooth');
    g = moveHandle(g, 0, 1, 'out', 140, 40);
    const p = g.subpaths[0].points[1];
    const a = { x: p.x - p.inX, y: p.y - p.inY };
    const b = { x: p.outX - p.x, y: p.outY - p.y };
    expect(Math.abs(a.x * b.y - a.y * b.x)).toBeLessThan(1e-6);
    const g2 = moveHandle(g, 0, 1, 'out', 100, 140, true);
    expect(g2.subpaths[0].points[1].kind).toBe('corner');
    expect(g2.subpaths[0].points[1].inX).toBeCloseTo(p.inX);
  });

  it('distance to outline is ~0 on edges', () => {
    expect(distanceToOutline(sq, { x: 50, y: 0 })).toBeLessThan(1e-9);
    expect(distanceToOutline(sq, { x: 50, y: -10 })).toBeCloseTo(10);
  });

  it('cleans duplicate anchors and zero-length segments without NaN', () => {
    const g = parseSvgPathData('M0 0L0 0L10 0L10 0L10 10Z');
    const c = cleanGeometry(g);
    expect(c.subpaths[0].points.length).toBe(3);
    for (const pl of flattenGeometry(c)) for (const p of pl.points) expect(Number.isFinite(p.x) && Number.isFinite(p.y)).toBe(true);
  });

  it('length and point-at-length', () => {
    const line = parseSvgPathData('M0 0L100 0L100 100');
    expect(geometryLength(line)).toBeCloseTo(200, 6);
    const r = pointAtLength(line.subpaths[0], 150)!;
    expect(r.point.x).toBeCloseTo(100);
    expect(r.point.y).toBeCloseTo(50);
    expect(r.tangent.y).toBeCloseTo(1);
  });

  it('live shapes generate expected geometry', () => {
    const ell = shapeToGeometry({ kind: 'ellipse', cx: 50, cy: 50, rx: 50, ry: 25 });
    const b = geometryBounds(ell)!;
    expect(b.width).toBeCloseTo(100, 6);
    expect(b.height).toBeCloseTo(50, 6);
    const star = shapeToGeometry({ kind: 'star', cx: 0, cy: 0, outer: 10, inner: 5, points: 5, rotation: 0 });
    expect(star.subpaths[0].points.length).toBe(10);
    const rr = shapeToGeometry({ kind: 'rect', x: 0, y: 0, width: 100, height: 50, radius: 10 });
    expect(rr.subpaths[0].points.length).toBe(8);
    expect(geometryBounds(rr)).toEqual({ x: 0, y: 0, width: 100, height: 50 });
    const moved = geometryBounds(transformGeometry(rr, translate(5, 5)))!;
    expect(moved.x).toBeCloseTo(5);
  });
});

describe('arc length on straight segments (handles on their anchors)', () => {
  it('pointAtLength is exact along a line drawn with corner points (type on a path, arrowheads)', () => {
    const sp = { closed: false, points: [corner(0, 0), corner(100, 0), corner(100, 50)] };
    // before the fix, 10 px along the first segment landed at 2.8 px and 25 px at 15.6 px
    expect([10, 25, 50, 75, 125].map((s) => pointAtLength(sp, s)!.point)).toEqual([
      { x: expect.closeTo(10, 6), y: 0 },
      { x: expect.closeTo(25, 6), y: 0 },
      { x: expect.closeTo(50, 6), y: 0 },
      { x: expect.closeTo(75, 6), y: 0 },
      { x: 100, y: expect.closeTo(25, 6) },
    ]);
    expect(cubicLength(getSegment(sp, 0), 0.5)).toBeCloseTo(50, 9);
  });
});
