import { describe, expect, it } from 'vitest';
import { corner, getSegment, reshapeSegment, type PathGeometry, type PathPoint } from '../../src/core/geometry/path';
import { cubicPoint } from '../../src/core/geometry/bezier';

const smooth = (x: number, y: number, ix: number, iy: number, ox: number, oy: number): PathPoint => ({ x, y, inX: ix, inY: iy, outX: ox, outY: oy, kind: 'smooth' });

describe('reshapeSegment (Direct Selection segment drag)', () => {
  const g: PathGeometry = {
    fillRule: 'nonzero',
    subpaths: [{ closed: false, points: [smooth(0, 0, -30, 0, 30, -40), smooth(100, 0, 70, -40, 130, 0), corner(200, 0)] }],
  };
  for (const t of [0.2, 0.35, 0.5, 0.7, 0.85])
    it(`the dragged point (t=${t}) follows the pointer exactly`, () => {
      const before = cubicPoint(getSegment(g.subpaths[0], 0), t);
      const out = reshapeSegment(g, 0, 0, t, 12, 25);
      const after = cubicPoint(getSegment(out.subpaths[0], 0), t);
      expect(after.x).toBeCloseTo(before.x + 12, 9);
      expect(after.y).toBeCloseTo(before.y + 25, 9);
    });
  it('keeps the anchors and other segments, and smooth anchors stay smooth', () => {
    const out = reshapeSegment(g, 0, 0, 0.5, 0, 30);
    const [a, b, c] = out.subpaths[0].points;
    expect([a.x, a.y, b.x, b.y, c.x, c.y]).toEqual([0, 0, 100, 0, 200, 0]);
    // the opposite handles turned with the dragged ones (collinear through the anchor)
    const cross = (p: PathPoint) => (p.inX - p.x) * (p.outY - p.y) - (p.inY - p.y) * (p.outX - p.x);
    expect(cross(a)).toBeCloseTo(0, 9);
    expect(cross(b)).toBeCloseTo(0, 9);
    // the next segment's far end is untouched
    expect(out.subpaths[0].points[2]).toEqual(g.subpaths[0].points[2]);
  });
  it('nearer handle moves more', () => {
    const out = reshapeSegment(g, 0, 0, 0.25, 0, 20);
    const [a, b] = out.subpaths[0].points;
    const ga = g.subpaths[0].points[0];
    const gb = g.subpaths[0].points[1];
    expect(Math.abs(a.outY - ga.outY)).toBeGreaterThan(Math.abs(b.inY - gb.inY));
  });
  it('works on the closing segment of a closed subpath', () => {
    const closed: PathGeometry = { fillRule: 'nonzero', subpaths: [{ closed: true, points: [smooth(0, 0, 0, 30, 0, -30), smooth(100, 0, 100, -30, 100, 30)] }] };
    const before = cubicPoint(getSegment(closed.subpaths[0], 1), 0.5);
    const out = reshapeSegment(closed, 0, 1, 0.5, 0, 10);
    const after = cubicPoint(getSegment(out.subpaths[0], 1), 0.5);
    expect(after.y).toBeCloseTo(before.y + 10, 9);
  });
});
