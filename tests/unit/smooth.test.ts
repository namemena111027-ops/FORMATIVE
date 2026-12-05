/** Smooth tool geometry: fewer anchors, the line stays close, untouched parts and open ends stay put. */
import { describe, expect, it } from 'vitest';
import { smoothGeometry } from '../../src/core/geometry/smooth';
import { nearPolyline } from '../../src/core/geometry/erase';
import { distanceToOutline, polygonGeometry, type PathGeometry } from '../../src/core/geometry/path';
import { cubicPoint } from '../../src/core/geometry/bezier';
import { getSegment, segmentCount } from '../../src/core/geometry/path';

/** the farthest any point of `g` gets from `orig` */
function deviation(g: PathGeometry, orig: PathGeometry): number {
  let worst = 0;
  for (const sp of g.subpaths)
    for (let i = 0; i < segmentCount(sp); i++)
      for (let k = 0; k <= 20; k++) worst = Math.max(worst, distanceToOutline(orig, cubicPoint(getSegment(sp, i), k / 20), 0.01));
  return worst;
}
/** a wobbly line from (0, 0) to (200, 0): a corner every 5 units, ±1.5 */
const wobble = () => polygonGeometry(Array.from({ length: 41 }, (_, i) => ({ x: i * 5, y: i % 2 ? 1.5 : -1.5 })), false);

describe('Smooth', () => {
  it('brushing the whole wobbly line leaves a few smooth anchors, within the error, ends unchanged', () => {
    const g = wobble();
    const r = smoothGeometry(g, () => true, 4);
    const sp = r.subpaths[0];
    expect(sp.points.length).toBeLessThan(6);
    expect(sp.points[0]).toMatchObject({ x: 0, y: -1.5 });
    expect(sp.points.at(-1)).toMatchObject({ x: 200, y: -1.5 });
    expect(deviation(r, g)).toBeLessThan(4.01);
    expect(sp.closed).toBe(false);
  });

  it('only the brushed stretch changes', () => {
    const g = wobble();
    const hit = nearPolyline([{ x: 60, y: 0 }, { x: 140, y: 0 }], 3);
    const r = smoothGeometry(g, hit, 4);
    const pts = r.subpaths[0].points;
    expect(pts.length).toBeLessThan(41);
    // anchors before x = 55 and after x = 145 are the original ones
    const orig = g.subpaths[0].points;
    expect(pts.filter((p) => p.x < 55)).toEqual(orig.filter((p) => p.x < 55).map((p) => expect.objectContaining({ x: p.x, y: p.y })));
    expect(pts.filter((p) => p.x > 145).map((p) => [p.x, p.y])).toEqual(orig.filter((p) => p.x > 145).map((p) => [p.x, p.y]));
    expect(deviation(r, g)).toBeLessThan(4.01);
  });

  it('closed: a covered stretch across the start point, and a fully covered loop', () => {
    const n = 48;
    const star = polygonGeometry(Array.from({ length: n }, (_, i) => {
      const a = (i / n) * Math.PI * 2, rr = 50 + (i % 2 ? 2 : -2);
      return { x: 100 + rr * Math.cos(a), y: 100 + rr * Math.sin(a) };
    }), true);
    const across = smoothGeometry(star, nearPolyline([{ x: 150, y: 60 }, { x: 150, y: 140 }], 12), 5);
    expect(across.subpaths[0].closed).toBe(true);
    expect(across.subpaths[0].points.length).toBeLessThan(n);
    expect(deviation(across, star)).toBeLessThan(5.01);
    const all = smoothGeometry(star, () => true, 5);
    expect(all.subpaths[0].closed).toBe(true);
    expect(all.subpaths[0].points.length).toBeLessThan(12);
    expect(deviation(all, star)).toBeLessThan(5.01);
  });

  it('nothing covered: the same geometry object', () => {
    const g = wobble();
    expect(smoothGeometry(g, () => false, 4)).toBe(g);
  });
});
