/**
 * Curvature tool editing of existing paths (takeover §5.2): automatic
 * handles, moving an anchor re-curves only it and its neighbours, adding a
 * point keeps the shape, toggling corner / smooth.
 */
import { describe, expect, it } from 'vitest';
import { autoHandles, insertCurvaturePoint, moveCurvaturePoint, recurve, toggleCurvatureCorner } from '../../src/core/geometry/curvatureEdit';
import { corner, flattenGeometry, type PathPoint, type SubPath } from '../../src/core/geometry/path';
import { curvatureGeometry } from '../../src/tools/pathTools';

const smooth = (x: number, y: number): PathPoint => ({ x, y, inX: x, inY: y, outX: x, outY: y, kind: 'smooth' });
/** a curve drawn with the Curvature tool through five points */
const drawn = (): SubPath => curvatureGeometry([{ x: 0, y: 0, corner: false }, { x: 100, y: 0, corner: false }, { x: 200, y: 100, corner: false }, { x: 300, y: 0, corner: false }, { x: 400, y: 0, corner: false }], false).subpaths[0];

describe('Curvature tool editing', () => {
  it('automatic handles: a sixth of the chord between the neighbours, on both sides; open ends keep theirs', () => {
    const sp: SubPath = { closed: false, points: [corner(0, 0), smooth(60, 30), corner(120, 0)] };
    expect(autoHandles(sp, 1)).toMatchObject({ inX: 40, inY: 30, outX: 80, outY: 30, kind: 'smooth' });
    expect(autoHandles(sp, 0)).toBe(sp.points[0]);
    // a closed path wraps round
    const tri: SubPath = { closed: true, points: [smooth(0, 0), smooth(60, 0), smooth(30, 60)] };
    expect(autoHandles(tri, 0)).toMatchObject({ inX: -5, inY: 10, outX: 5, outY: -10 });
  });

  it('moving an anchor re-curves it and its neighbours as when drawing, and nothing else', () => {
    const sp = drawn();
    const moved = moveCurvaturePoint(sp, 2, { x: 200, y: 160 });
    const redrawn = curvatureGeometry([{ x: 0, y: 0, corner: false }, { x: 100, y: 0, corner: false }, { x: 200, y: 160, corner: false }, { x: 300, y: 0, corner: false }, { x: 400, y: 0, corner: false }], false).subpaths[0];
    for (const i of [1, 2, 3]) expect(moved.points[i]).toEqual(redrawn.points[i]);
    // the ends are not touched
    expect(moved.points[0]).toEqual(sp.points[0]);
    expect(moved.points[4]).toEqual(sp.points[4]);
    // a corner neighbour keeps its handles, a moved corner carries its own
    const withCorner: SubPath = { closed: false, points: [corner(0, 0), { ...corner(100, 0), inX: 90, inY: -10 }, smooth(200, 100), corner(300, 0)] };
    const m2 = moveCurvaturePoint(withCorner, 1, { x: 100, y: 20 });
    expect(m2.points[1]).toMatchObject({ x: 100, y: 20, inX: 90, inY: 10, kind: 'corner' });
    expect(m2.points[2]).toEqual(autoHandles(m2, 2));
  });

  it('a point added on a segment keeps the shape exactly, and is smooth (also on a straight segment)', () => {
    const g = { fillRule: 'nonzero' as const, subpaths: [drawn()] };
    const r = insertCurvaturePoint(g, 0, 1, 0.4);
    expect(r.index).toBe(2);
    expect(r.geometry.subpaths[0].points).toHaveLength(6);
    expect(r.geometry.subpaths[0].points[2].kind).toBe('smooth');
    const before = flattenGeometry(g, 0.05)[0].points, after = flattenGeometry(r.geometry, 0.05)[0].points;
    // every point of the new outline lies on the old one (distance to the old polyline's segments)
    const far = (pts: typeof before, q: { x: number; y: number }) =>
      Math.min(
        ...pts.slice(1).map((b, k) => {
          const a = pts[k], dx = b.x - a.x, dy = b.y - a.y, L = dx * dx + dy * dy;
          const t = L ? Math.max(0, Math.min(1, ((q.x - a.x) * dx + (q.y - a.y) * dy) / L)) : 0;
          return Math.hypot(a.x + dx * t - q.x, a.y + dy * t - q.y);
        }),
      );
    for (const q of after) expect(far(before, q)).toBeLessThan(0.1);
    // a straight segment: the new point has no handles yet but is smooth, so dragging it curves the line
    const line = { fillRule: 'nonzero' as const, subpaths: [{ closed: false, points: [corner(0, 0), corner(100, 0)] }] };
    const l = insertCurvaturePoint(line, 0, 0, 0.5);
    expect(l.geometry.subpaths[0].points[1]).toMatchObject({ x: 50, y: 0, kind: 'smooth' });
    const bent = moveCurvaturePoint(l.geometry.subpaths[0], 1, { x: 50, y: 40 });
    expect(bent.points[1]).toMatchObject({ inX: 50 - 100 / 6, inY: 40, outX: 50 + 100 / 6, outY: 40 });
  });

  it('toggle: smooth to a corner with no handles, and back to automatic handles; an open end only changes its kind', () => {
    const sp = drawn();
    const c = toggleCurvatureCorner(sp, 2);
    expect(c.points[2]).toEqual({ x: 200, y: 100, inX: 200, inY: 100, outX: 200, outY: 100, kind: 'corner' });
    const s2 = toggleCurvatureCorner(c, 2);
    expect(s2.points[2]).toEqual(sp.points[2]);
    const end = toggleCurvatureCorner(sp, 0);
    expect(end.points[0]).toMatchObject({ x: 0, y: 0, kind: 'smooth', outX: sp.points[0].outX });
    // a corner is not re-curved when its neighbour moves
    const moved = moveCurvaturePoint(c, 1, { x: 100, y: -30 });
    expect(moved.points[2]).toEqual(c.points[2]);
  });

  it('recurve wraps indices on a closed path and ignores the ones outside an open one', () => {
    const tri: SubPath = { closed: true, points: [smooth(0, 0), smooth(60, 0), smooth(30, 60)] };
    const r = recurve(tri, [-1, 3]);
    expect(r.points[2]).toEqual(autoHandles(tri, 2));
    expect(r.points[0]).toEqual(autoHandles(tri, 0));
    const open: SubPath = { closed: false, points: [smooth(0, 0), smooth(60, 0)] };
    expect(recurve(open, [-1, 2])).toEqual(open);
  });
});
