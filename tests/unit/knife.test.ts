/** Knife geometry: a line across a shape cuts it into pieces; curves are kept; a cut that does not cross does nothing. */
import { describe, expect, it } from 'vitest';
import { knifePieces, simplifyPolyline } from '../../src/core/geometry/knife';
import { flattenGeometry, polygonGeometry, signedArea, type PathGeometry } from '../../src/core/geometry/path';
import { shapeToGeometry } from '../../src/core/geometry/shapes';
import { isLineLike } from '../../src/core/geometry/bezier';
import { getSegment, segmentCount } from '../../src/core/geometry/path';

const area = (g: PathGeometry) => Math.abs(flattenGeometry(g, 0.01).reduce((a, p) => a + signedArea(p.points), 0));
const rect = () => polygonGeometry([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 50 }, { x: 0, y: 50 }], true);

describe('Knife', () => {
  it('a straight cut across a rectangle: two pieces of the right size, nothing lost but the hairline', () => {
    const r = knifePieces(rect(), [{ x: 30, y: -10 }, { x: 30, y: 60 }])!;
    expect(r).toHaveLength(2);
    const areas = r.map(area).sort((a, b) => a - b);
    expect(areas[0]).toBeCloseTo(1500, 0);
    expect(areas[1]).toBeCloseTo(3500, 0);
    expect(areas[0] + areas[1]).toBeGreaterThan(5000 - 1);
  });

  it('a zig-zag that crosses twice makes three pieces', () => {
    const r = knifePieces(rect(), [{ x: 20, y: -10 }, { x: 50, y: 70 }, { x: 80, y: -10 }])!;
    expect(r).toHaveLength(3);
    expect(r.map(area).reduce((a, b) => a + b)).toBeGreaterThan(5000 - 2);
  });

  it('an ellipse keeps its curves; a cut that ends inside, or misses, does nothing; open paths are not cut', () => {
    const ell = shapeToGeometry({ kind: 'ellipse', cx: 100, cy: 50, rx: 100, ry: 50 });
    const r = knifePieces(ell, [{ x: -10, y: 50 }, { x: 210, y: 50 }])!;
    expect(r).toHaveLength(2);
    for (const g of r) {
      const sp = g.subpaths[0];
      const curved = Array.from({ length: segmentCount(sp) }, (_, i) => getSegment(sp, i)).filter((c) => !isLineLike(c, 1e-6));
      expect(curved.length).toBeGreaterThanOrEqual(2);
      expect(area(g)).toBeCloseTo((Math.PI * 100 * 50) / 2, -1);
    }
    expect(knifePieces(rect(), [{ x: 30, y: -10 }, { x: 30, y: 25 }])).toBeNull();
    expect(knifePieces(rect(), [{ x: 130, y: -10 }, { x: 130, y: 60 }])).toBeNull();
    expect(knifePieces(polygonGeometry([{ x: 0, y: 0 }, { x: 100, y: 0 }], false), [{ x: 50, y: -10 }, { x: 50, y: 10 }])).toBeNull();
  });

  it('simplify keeps the shape of a hand-drawn line with fewer points', () => {
    const pts = Array.from({ length: 101 }, (_, i) => ({ x: i, y: Math.sin(i / 10) * 20 + (i % 2 ? 0.1 : -0.1) }));
    const s = simplifyPolyline(pts, 0.5);
    expect(s.length).toBeLessThan(30);
    expect(s[0]).toEqual(pts[0]);
    expect(s.at(-1)).toEqual(pts[100]);
  });
});
