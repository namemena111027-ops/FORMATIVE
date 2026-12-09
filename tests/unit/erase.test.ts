/** Path Eraser geometry: what is left lies on the old path; closed paths open; untouched sub-paths stay. */
import { describe, expect, it } from 'vitest';
import { erasePath, nearPolyline } from '../../src/core/geometry/erase';
import { distanceToOutline, polygonGeometry, geometryLength, type PathGeometry } from '../../src/core/geometry/path';
import { shapeToGeometry } from '../../src/core/geometry/shapes';
import { cubicPoint } from '../../src/core/geometry/bezier';
import { getSegment, segmentCount } from '../../src/core/geometry/path';

const near = (a: number, b: number, eps = 1e-3) => expect(Math.abs(a - b)).toBeLessThan(eps);
/** every point of `g` lies on `orig` and outside the eraser */
function onOriginal(g: PathGeometry, orig: PathGeometry, hit: (p: { x: number; y: number }) => boolean) {
  for (const sp of g.subpaths)
    for (let i = 0; i < segmentCount(sp); i++)
      for (let k = 0; k <= 10; k++) {
        const p = cubicPoint(getSegment(sp, i), k / 10);
        expect(distanceToOutline(orig, p, 0.01)).toBeLessThan(0.05);
        if (k > 0 && k < 10) expect(hit(p)).toBe(false);
      }
}

describe('Path Eraser', () => {
  it('a stroke across the middle of an open line leaves two pieces that end at the eraser edge', () => {
    const line = polygonGeometry([{ x: 0, y: 0 }, { x: 100, y: 0 }], false);
    const hit = nearPolyline([{ x: 50, y: -20 }, { x: 50, y: 20 }], 5);
    const r = erasePath(line, hit);
    expect(r.subpaths).toHaveLength(2);
    const [a, b] = r.subpaths;
    expect(a.closed || b.closed).toBe(false);
    near(a.points[0].x, 0);
    near(a.points.at(-1)!.x, 45);
    near(b.points[0].x, 55);
    near(b.points.at(-1)!.x, 100);
    onOriginal(r, line, hit);
  });

  it('a closed rectangle opens into one path that goes round the uncovered part', () => {
    const rect = polygonGeometry([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 50 }, { x: 0, y: 50 }], true);
    const hit = nearPolyline([{ x: 100, y: 25 }], 10); // a dab on the right side
    const r = erasePath(rect, hit);
    expect(r.subpaths).toHaveLength(1);
    const sp = r.subpaths[0];
    expect(sp.closed).toBe(false);
    near(geometryLength(r), 300 - 20, 0.01);
    // it starts and ends at the edges of the dab
    const ends = [sp.points[0], sp.points.at(-1)!].map((p) => Math.round(p.y));
    expect(ends.sort((x, y) => x - y)).toEqual([15, 35]);
    // the corners stay corners
    expect(sp.points.filter((p) => p.kind === 'corner').length).toBeGreaterThanOrEqual(4);
    onOriginal(r, rect, hit);
  });

  it('erasing across the start point of a closed path joins the pieces on both sides of it', () => {
    const rect = polygonGeometry([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 50 }, { x: 0, y: 50 }], true);
    const hit = nearPolyline([{ x: 50, y: 50 }], 5); // on the bottom side, away from the start point (0, 0)
    const r = erasePath(rect, hit);
    expect(r.subpaths).toHaveLength(1);
    near(geometryLength(r), 300 - 10, 0.01);
  });

  it('curves: an ellipse keeps its exact shape; nothing covered → unchanged; everything covered → empty; tiny pieces dropped', () => {
    const ell = shapeToGeometry({ kind: 'ellipse', cx: 100, cy: 50, rx: 100, ry: 50 });
    const hit = nearPolyline([{ x: 100, y: -10 }, { x: 100, y: 110 }], 8);
    const r = erasePath(ell, hit);
    expect(r.subpaths).toHaveLength(2); // the top and bottom are cut
    onOriginal(r, ell, hit);
    expect(erasePath(ell, () => false)).toEqual(ell);
    expect(erasePath(ell, () => true).subpaths).toHaveLength(0);
    const line = polygonGeometry([{ x: 0, y: 0 }, { x: 100, y: 0 }], false);
    // leaves 0.4 at the start: dropped
    expect(erasePath(line, (p) => p.x > 0.4).subpaths).toHaveLength(0);
  });
});
