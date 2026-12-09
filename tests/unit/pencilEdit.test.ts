// @vitest-environment happy-dom
/**
 * Pencil ▸ Edit selected paths and Alt straight lines (takeover §5.3): the
 * geometry (extend, close, join, redraw on open and closed paths, redraw to
 * the end), and the tool driven with pointer events — one undo step, no new
 * object, the option off, nothing selected.
 */
import { describe, expect, it } from 'vitest';
import { closeLoop, concatSubPaths, fitRuns, nearestU, pencilEdit, type PencilTarget } from '../../src/core/geometry/pencilEdit';
import { corner, type SubPath } from '../../src/core/geometry/path';
import { EditorEngine } from '../../src/app/engine';
import { RenderResources } from '../../src/engine/render/resources';
import { monoMeasurer } from '../../src/engine/text/layout';
import { createDocument, createPath, makeStroke, solid, rgba } from '../../src/core/document/factory';
import { insertNode, validateDocument } from '../../src/core/document/tree';
import type { FormativeDocument, PathNode } from '../../src/core/document/types';
import type { ToolPointer } from '../../src/tools/types';
import { pencilTool, pencilStroke } from '../../src/tools/pencilTools';

const open = (...xy: Array<[number, number]>): SubPath => ({ closed: false, points: xy.map(([x, y]) => corner(x, y)) });
const closedSp = (...xy: Array<[number, number]>): SubPath => ({ closed: true, points: xy.map(([x, y]) => corner(x, y)) });
const xy = (sp: SubPath) => sp.points.map((p) => [+p.x.toFixed(3), +p.y.toFixed(3)]);
const passesNear = (sp: SubPath, x: number, y: number, tol = 1.5) => nearestU(sp, { x, y }).distance <= tol;
/** a freehand stroke as the pencil fits it: dense samples along a function */
const stroke = (f: (t: number) => [number, number], n = 40): SubPath => fitRuns([{ straight: false, pts: Array.from({ length: n + 1 }, (_, i) => { const [x, y] = f(i / n); return { x, y }; }) }], 0.5)!;
const T = (key: string, sp: SubPath): PencilTarget => ({ key, sp });

describe('pencil edit geometry', () => {
  it('concatenation keeps both handles at a corner joint; closing merges the ends', () => {
    const a: SubPath = { closed: false, points: [corner(0, 0), { x: 10, y: 0, inX: 5, inY: 5, outX: 10, outY: 0, kind: 'smooth' }] };
    const b: SubPath = { closed: false, points: [{ x: 10, y: 0, inX: 10, inY: 0, outX: 15, outY: -5, kind: 'smooth' }, corner(20, 0)] };
    const c = concatSubPaths(a, b)!;
    expect(c.points).toHaveLength(3);
    expect(c.points[1]).toMatchObject({ x: 10, y: 0, inX: 5, inY: 5, outX: 15, outY: -5, kind: 'corner' });
    const loop = closeLoop(open([0, 0], [10, 0], [10, 10], [0, 0]))!;
    expect(loop.closed).toBe(true);
    expect(xy(loop)).toEqual([[0, 0], [10, 0], [10, 10]]);
  });

  it('Alt runs: a straight run is an exact line between freehand runs, with corners where they meet', () => {
    const sp = fitRuns([
      { straight: false, pts: Array.from({ length: 21 }, (_, i) => ({ x: i * 5, y: 10 * Math.sin(i / 3) })) },
      { straight: true, pts: [{ x: 100, y: 10 * Math.sin(20 / 3) }, { x: 200, y: 100 }] },
      { straight: false, pts: [{ x: 200, y: 100 }, { x: 210, y: 110 }, { x: 220, y: 100 }, { x: 230, y: 110 }] },
    ], 0.5)!;
    const k = sp.points.findIndex((p) => p.x === 100);
    expect(k).toBeGreaterThan(0);
    // the straight segment: no handles, ends exactly where the run was drawn
    expect(sp.points[k]).toMatchObject({ outX: 100, kind: 'corner' });
    expect(sp.points[k + 1]).toMatchObject({ x: 200, y: 100, inX: 200, inY: 100, kind: 'corner' });
    expect(sp.points[sp.points.length - 1]).toMatchObject({ x: 230, y: 110 });
  });

  it('from the end of an open path: extends it, keeping its direction; from its start likewise', () => {
    const P = open([0, 0], [100, 0]);
    const r = pencilEdit([T('p#0', P)], stroke((t) => [103 + 97 * t, 50 * t * t]), 6)!;
    expect(r.kind).toBe('extend');
    expect(r.sub.points[0]).toMatchObject({ x: 0, y: 0 });
    expect(r.sub.points[1]).toMatchObject({ x: 100, y: 0, kind: 'corner' }); // the old end, now a corner
    const last = r.sub.points[r.sub.points.length - 1];
    expect(Math.hypot(last.x - 200, last.y - 50)).toBeLessThan(0.6);
    const back = pencilEdit([T('p#0', P)], stroke((t) => [-2 - 98 * t, -40 * t]), 6)!;
    expect(back.kind).toBe('extend');
    expect(back.sub.points[back.sub.points.length - 1]).toMatchObject({ x: 100, y: 0 });
    expect(Math.hypot(back.sub.points[0].x + 100, back.sub.points[0].y + 40)).toBeLessThan(0.6);
    expect(back.sub.points[back.sub.points.length - 2]).toMatchObject({ x: 0, y: 0 });
  });

  it('from one end to the other end: closes the path; to an end of another path: joins the two', () => {
    const V = open([0, 0], [100, 100], [200, 0]);
    const r = pencilEdit([T('v#0', V)], stroke((t) => [200 - 200 * t, -60 * Math.sin(Math.PI * t)]), 6)!;
    expect(r.kind).toBe('close');
    expect(r.sub.closed).toBe(true);
    expect(xy(r.sub).slice(0, 3)).toEqual([[0, 0], [100, 100], [200, 0]]);
    expect(passesNear(r.sub, 100, -60)).toBe(true);
    // A ends at (100, 0); B (drawn backwards) has an end at (200, 0)
    const A = open([0, 0], [100, 0]), B = open([300, 0], [200, 0]);
    const j = pencilEdit([T('a#0', A), T('b#0', B)], stroke((t) => [100 + 100 * t, 30 * Math.sin(Math.PI * t)]), 6)!;
    expect(j.kind).toBe('join');
    expect(j.key).toBe('a#0');
    expect(j.joined).toBe('b#0');
    expect(j.sub.points[0]).toMatchObject({ x: 0, y: 0 });
    expect(j.sub.points[j.sub.points.length - 1]).toMatchObject({ x: 300, y: 0 });
    expect(passesNear(j.sub, 150, 30)).toBe(true);
  });

  it('starting and ending on an open path redraws the stretch between, whichever way it is drawn', () => {
    const P = open([0, 0], [300, 0]);
    for (const dir of [1, -1]) {
      const r = pencilEdit([T('p#0', P)], stroke((t) => { const u = dir > 0 ? t : 1 - t; return [100 + 100 * u, 50 * Math.sin(Math.PI * u)]; }), 6)!;
      expect(r.kind).toBe('redraw');
      expect(r.sub.points[0]).toMatchObject({ x: 0, y: 0 });
      expect(r.sub.points[r.sub.points.length - 1]).toMatchObject({ x: 300, y: 0 });
      expect(passesNear(r.sub, 150, 50)).toBe(true);
      expect(passesNear(r.sub, 150, 0, 5)).toBe(false); // the old stretch is gone
      expect(passesNear(r.sub, 50, 0)).toBe(true);
      expect(passesNear(r.sub, 250, 0)).toBe(true);
    }
  });

  it('on a closed path the shorter stretch between the two points is redrawn', () => {
    const sq = closedSp([0, 0], [100, 0], [100, 100], [0, 100]);
    // from the middle of the top edge round the outside of the top-right corner to the middle of the right edge
    const q = (t: number): [number, number] => [(1 - t) ** 2 * 50 + 2 * (1 - t) * t * 150 + t * t * 100, 2 * (1 - t) * t * -50 + t * t * 50];
    const r = pencilEdit([T('s#0', sq)], stroke(q), 6)!;
    expect(r.kind).toBe('redraw');
    expect(r.sub.closed).toBe(true);
    const pts = xy(r.sub).map((p) => p.join(','));
    expect(pts).not.toContain('100,0'); // the corner that was redrawn
    expect(pts).toContain('100,100');
    expect(pts).toContain('0,100');
    expect(pts).toContain('0,0');
    expect(passesNear(r.sub, 112.5, -12.5)).toBe(true);
    expect(passesNear(r.sub, 100, 10, 5)).toBe(false); // the old corner's edges near it are gone
  });

  it('starting on an open path and ending away redraws it from there on, in the direction the stroke sets off', () => {
    const P = open([0, 0], [300, 0]);
    const fwd = pencilEdit([T('p#0', P)], stroke((t) => [100 + 100 * t, 80 * t * t]), 6)!;
    expect(fwd.kind).toBe('redraw');
    expect(fwd.sub.points[0]).toMatchObject({ x: 0, y: 0 });
    expect(passesNear(fwd.sub, 300, 0, 5)).toBe(false);
    expect(Math.hypot(fwd.sub.points[fwd.sub.points.length - 1].x - 200, fwd.sub.points[fwd.sub.points.length - 1].y - 80)).toBeLessThan(0.6);
    const bwd = pencilEdit([T('p#0', P)], stroke((t) => [200 - 100 * t, 80 * t * t]), 6)!;
    expect(bwd.sub.points[bwd.sub.points.length - 1]).toMatchObject({ x: 300, y: 0 });
    expect(passesNear(bwd.sub, 0, 0, 5)).toBe(false);
    expect(Math.hypot(bwd.sub.points[0].x - 100, bwd.sub.points[0].y - 80)).toBeLessThan(0.6);
  });

  it('nothing to edit: a stroke away from the paths, a closed loop, or ending away from a closed path', () => {
    const P = open([0, 0], [300, 0]);
    expect(pencilEdit([T('p#0', P)], stroke((t) => [100 + 100 * t, 40 + 20 * t]), 6)).toBeNull();
    expect(pencilEdit([T('p#0', P)], stroke((t) => [100 + 40 * Math.sin(2 * Math.PI * t), -40 + 40 * Math.cos(2 * Math.PI * t)]), 6)).toBeNull();
    const sq = closedSp([0, 0], [100, 0], [100, 100], [0, 100]);
    expect(pencilEdit([T('s#0', sq)], stroke((t) => [50, -100 * t]), 6)).toBeNull();
  });
});

describe('the Pencil tool with Edit selected paths', () => {
  function setup(...sps: SubPath[]) {
    const e = new EditorEngine();
    let d: FormativeDocument = createDocument({ width: 400, height: 300 });
    const ids: string[] = [];
    for (const sp of sps) {
      const n = createPath({ fillRule: 'nonzero', subpaths: [sp] }, { fills: [], strokes: [makeStroke(solid(rgba(0, 0, 0)), 2)] });
      d = insertNode(d, n);
      ids.push(n.id);
    }
    const s = e.openDocument(d, new RenderResources(monoMeasurer));
    e.setTool('pencil');
    const steps = () => s.history.entries().past.length;
    const paths = () => Object.values(s.doc.nodes).filter((n): n is PathNode => n.type === 'path');
    const ctx = e.toolContext();
    const ptr = (x: number, y: number, mods: Partial<ToolPointer> = {}): ToolPointer => {
      const world = { x, y };
      return { world, screen: s.worldToScreen(world), button: 0, buttons: 1, shift: false, alt: false, mod: false, pressure: 0.5, tiltX: 0, tiltY: 0, pointerType: 'mouse', time: 0, ...mods };
    };
    /** drag the pencil through world points (alt per point) */
    const draw = (pts: Array<[number, number, boolean?]>) => {
      pencilTool.down!(ctx, ptr(pts[0][0], pts[0][1], { alt: !!pts[0][2] }));
      for (const [x, y, alt] of pts.slice(1, -1)) pencilTool.move!(ctx, ptr(x, y, { alt: !!alt }));
      const [x, y, alt] = pts[pts.length - 1];
      pencilTool.up!(ctx, ptr(x, y, { alt: !!alt, buttons: 0 }));
    };
    return { e, s, ids, steps, paths, draw, ctx };
  }
  const arcPts = (x0: number, x1: number, h: number, n = 30): Array<[number, number]> => Array.from({ length: n + 1 }, (_, i) => [x0 + ((x1 - x0) * i) / n, h * Math.sin((Math.PI * i) / n)]);

  it('a stroke from the end of the selected path extends it in one undo step, with no new object', () => {
    const { s, ids, steps, paths, draw } = setup(open([50, 100], [150, 100]));
    s.setSelection([ids[0]]);
    const n0 = steps();
    draw(arcPts(152, 300, 60).map(([x, y]) => [x, 100 - y]));
    expect(steps()).toBe(n0 + 1);
    expect(paths()).toHaveLength(1);
    const sp = paths()[0].geometry.subpaths[0];
    expect(sp.points[0]).toMatchObject({ x: 50, y: 100 });
    expect(sp.points[1]).toMatchObject({ x: 150, y: 100 });
    expect(Math.hypot(sp.points[sp.points.length - 1].x - 300, sp.points[sp.points.length - 1].y - 100)).toBeLessThan(1);
    expect(s.selection).toEqual([ids[0]]);
    expect(validateDocument(s.doc)).toEqual([]);
    s.undo();
    expect(paths()[0].geometry.subpaths[0].points).toHaveLength(2);
  });

  it('joining two selected objects keeps the one the stroke started from and deletes the other', () => {
    const { s, ids, paths, draw } = setup(open([0, 100], [100, 100]), open([300, 100], [200, 100]));
    s.setSelection(ids);
    draw(arcPts(101, 199, 30).map(([x, y]) => [x, 100 - y]));
    expect(paths().map((n) => n.id)).toEqual([ids[0]]);
    const sp = paths()[0].geometry.subpaths[0];
    expect(sp.points[0]).toMatchObject({ x: 0, y: 100 });
    expect(sp.points[sp.points.length - 1]).toMatchObject({ x: 300, y: 100 });
    s.undo();
    expect(paths()).toHaveLength(2);
  });

  it('the option off, or nothing selected: the same stroke draws a new path', () => {
    const a = setup(open([50, 100], [150, 100]));
    a.draw(arcPts(152, 300, 60).map(([x, y]) => [x, 100 - y]));
    expect(a.paths()).toHaveLength(2);
    const b = setup(open([50, 100], [150, 100]));
    b.s.setSelection([b.ids[0]]);
    b.e.setOptions({ pencil: { ...b.e.state.options.pencil, editSelected: false } });
    b.draw(arcPts(152, 300, 60).map(([x, y]) => [x, 100 - y]));
    expect(b.paths()).toHaveLength(2);
    expect(b.paths()[0].geometry.subpaths[0].points).toHaveLength(2);
  });

  it('Alt while dragging draws a straight segment from where it was pressed; releasing Alt goes back to freehand', () => {
    const { paths, draw } = setup();
    const pts: Array<[number, number, boolean?]> = [];
    for (let i = 0; i <= 10; i++) pts.push([20 + i * 5, 50 + 8 * Math.sin(i / 2)]);
    // Alt held: the pointer wanders, only the last position counts
    pts.push([120, 90, true], [180, 160, true], [200, 200, true]);
    for (let i = 1; i <= 10; i++) pts.push([200 + i * 5, 200 - 6 * Math.sin(i / 2)]);
    draw(pts);
    const sp = paths()[0].geometry.subpaths[0];
    const a = sp.points.findIndex((p) => Math.abs(p.x - 70) < 1e-6);
    expect(a).toBeGreaterThan(0);
    expect(sp.points[a + 1]).toMatchObject({ x: 200, y: 200, inX: 200, inY: 200 });
    expect([sp.points[a].outX, sp.points[a].outY]).toEqual([sp.points[a].x, sp.points[a].y]);
    // the wandering positions are not on the path
    expect(passesNear(sp, 180, 160, 10)).toBe(false);
  });

  it('pencilStroke with nothing near a selected path draws a new path and selects it', () => {
    const { e, s, ids, ctx, paths } = setup(open([50, 100], [150, 100]));
    s.setSelection([ids[0]]);
    const id = pencilStroke(ctx, [{ straight: false, pts: Array.from({ length: 20 }, (_, i) => ({ x: 200 + i * 5, y: 250 - i })) }], false);
    expect(id).not.toBe(ids[0]);
    expect(paths()).toHaveLength(2);
    expect(s.selection).toEqual([id]);
    expect(e.state.options.pencil.within).toBe(12);
  });
});
