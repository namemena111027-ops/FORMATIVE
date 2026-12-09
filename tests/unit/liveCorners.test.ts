// @vitest-environment happy-dom
/**
 * Live corners of rectangles (takeover §6, format v15): a radius and a type
 * (round, inverted round, chamfer) for each corner; the geometry, the
 * clamping, the compact storage, Properties' operation, and the Selection
 * tool's corner widgets driven with pointer events (drag: all four radii,
 * Alt-click: the next corner type; one undo step each).
 */
import { describe, expect, it } from 'vitest';
import { KAPPA, cubicPoint } from '../../src/core/geometry/bezier';
import { corner, getSegment, type SubPath } from '../../src/core/geometry/path';
import { clampRadii, rectCornersSubPath, rectSubPath, shapeToGeometry, type ShapeParams } from '../../src/core/geometry/shapes';
import { EditorEngine } from '../../src/app/engine';
import { RenderResources } from '../../src/engine/render/resources';
import { monoMeasurer } from '../../src/engine/text/layout';
import { createDocument, createShape, makeFill, solid, rgba } from '../../src/core/document/factory';
import { insertNode, validateDocument } from '../../src/core/document/tree';
import type { PathNode } from '../../src/core/document/types';
import type { ToolPointer } from '../../src/tools/types';
import { selectTool, groupSelectTool } from '../../src/tools/select';
import { cornerWidgets } from '../../src/tools/liveCorners';
import { setRectCorner, withCorners } from '../../src/app/ops/corners';
import { checkDocumentSchema } from '../../src/core/serialization/schema';
import { migrate } from '../../src/core/serialization/migrations';
import { FORMAT_VERSION } from '../../src/core/document/types';

/** the rounded rectangle exactly as rectSubPath built it before per-corner radii */
function oldRect(x: number, y: number, w: number, h: number, r: number): SubPath {
  const rr = Math.max(0, Math.min(r, Math.abs(w) / 2, Math.abs(h) / 2));
  if (rr <= 1e-9) return { closed: true, points: [corner(x, y), corner(x + w, y), corner(x + w, y + h), corner(x, y + h)] };
  const k = rr * KAPPA;
  return {
    closed: true,
    points: [
      { x: x + rr, y, inX: x + rr - k, inY: y, outX: x + rr, outY: y, kind: 'corner' },
      { x: x + w - rr, y, inX: x + w - rr, inY: y, outX: x + w - rr + k, outY: y, kind: 'corner' },
      { x: x + w, y: y + rr, inX: x + w, inY: y + rr - k, outX: x + w, outY: y + rr, kind: 'corner' },
      { x: x + w, y: y + h - rr, inX: x + w, inY: y + h - rr, outX: x + w, outY: y + h - rr + k, kind: 'corner' },
      { x: x + w - rr, y: y + h, inX: x + w - rr + k, inY: y + h, outX: x + w - rr, outY: y + h, kind: 'corner' },
      { x: x + rr, y: y + h, inX: x + rr, inY: y + h, outX: x + rr - k, outY: y + h, kind: 'corner' },
      { x, y: y + h - rr, inX: x, inY: y + h - rr + k, outX: x, outY: y + h - rr, kind: 'corner' },
      { x, y: y + rr, inX: x, inY: y + rr, outX: x, outY: y + rr - k, kind: 'corner' },
    ],
  };
}

const xy = (sp: SubPath) => sp.points.map((p) => [Math.round(p.x * 1e6) / 1e6, Math.round(p.y * 1e6) / 1e6]);

describe('per-corner geometry', () => {
  it('four equal round corners give exactly the points rounded rectangles always had (files and fixtures do not change)', () => {
    for (const [x, y, w, h, r] of [[10, 20, 100, 60, 12], [0, 0, 50, 50, 40], [3.3, -7.1, 77.7, 13.9, 5.55], [5, 5, 40, 30, 0], [-20, 0, 60, 40, 8]])
      expect(rectSubPath(x, y, w, h, r)).toEqual(oldRect(x, y, w, h, r));
  });

  it('a negative width rounds the corners inward too (the old builder put them outside; drawn rectangles always have positive sizes)', () => {
    const sp = rectCornersSubPath(0, 0, -100, 50, [10, 10, 10, 10]);
    expect(sp.points.every((p) => p.x <= 0 && p.x >= -100 && p.y >= 0 && p.y <= 50)).toBe(true);
    expect(xy(sp)).toEqual([[-10, 0], [-90, 0], [-100, 10], [-100, 40], [-90, 50], [-10, 50], [0, 40], [0, 10]]);
  });

  it('clamping: equal radii stop at half the shorter side; unequal radii scale down together, as CSS does', () => {
    expect(clampRadii(100, 60, [50, 50, 50, 50])).toEqual([30, 30, 30, 30]);
    // top side 100 asked for 80 + 40: everything × 100/120
    expect(clampRadii(100, 200, [80, 40, 0, 0]).map((v) => Math.round(v * 1000) / 1000)).toEqual([66.667, 33.333, 0, 0]);
    expect(clampRadii(100, 100, [-5, Number.NaN, 10, Infinity])).toEqual([0, 0, 10, 0]);
  });

  it('only rounded corners add anchors; the path starts where the top-left corner meets the top side', () => {
    const sp = rectCornersSubPath(0, 0, 100, 80, [10, 0, 20, 0]);
    expect(xy(sp)).toEqual([[10, 0], [100, 0], [100, 60], [80, 80], [0, 80], [0, 10]]);
    const sq = rectCornersSubPath(0, 0, 100, 80, [0, 10, 0, 0]);
    expect(xy(sq)).toEqual([[0, 0], [90, 0], [100, 10], [100, 80], [0, 80]]);
  });

  it('corner types: a round corner bulges out (its middle is r from the circle centre inside), an inverted one is a quarter circle about the corner, a chamfer is straight', () => {
    const r = 20;
    const mid = (t: 'round' | 'inverted' | 'chamfer') => {
      const sp = rectCornersSubPath(0, 0, 100, 100, [r, r, r, r], [t, t, t, t]);
      // the segment from the last anchor to the first is the top-left corner
      return cubicPoint(getSegment(sp, sp.points.length - 1), 0.5);
    };
    const round = mid('round');
    expect(Math.hypot(round.x - r, round.y - r)).toBeCloseTo(r, 1);
    const inv = mid('inverted');
    expect(Math.hypot(inv.x, inv.y)).toBeCloseTo(r, 1);
    expect(inv.x).toBeGreaterThan(10); // bends inward, toward the rectangle
    const ch = mid('chamfer');
    expect([ch.x, ch.y]).toEqual([10, 10]);
    // a chamfer has no handles
    const sp = rectCornersSubPath(0, 0, 100, 100, [r, r, r, r], ['chamfer', 'chamfer', 'chamfer', 'chamfer']);
    expect(sp.points.every((p) => p.inX === p.x && p.inY === p.y && p.outX === p.x && p.outY === p.y)).toBe(true);
  });

  it('the live shape builds its geometry from radii and corner types', () => {
    const sh: ShapeParams = { kind: 'rect', x: 0, y: 0, width: 100, height: 50, radius: 0, radii: [0, 25, 0, 0], cornerTypes: ['round', 'chamfer', 'round', 'round'] };
    expect(xy(shapeToGeometry(sh).subpaths[0])).toEqual([[0, 0], [75, 0], [100, 25], [100, 50], [0, 50]]);
  });
});

describe('storing and changing corners', () => {
  function setup() {
    const e = new EditorEngine();
    const rect = createShape({ kind: 'rect', x: 100, y: 100, width: 200, height: 120, radius: 0 }, { fills: [makeFill(solid(rgba(200, 0, 0)))], strokes: [] });
    const s = e.openDocument(insertNode(createDocument({ width: 600, height: 400 }), rect), new RenderResources(monoMeasurer));
    e.setTool('select');
    s.setSelection([rect.id]);
    const shape = () => (s.doc.nodes[rect.id] as PathNode).shape as Extract<ShapeParams, { kind: 'rect' }>;
    const steps = () => s.history.entries().past.length;
    return { e, s, rect, shape, steps };
  }

  it('alike corners are stored compactly: one radius, no corner types', () => {
    const sh = { kind: 'rect', x: 0, y: 0, width: 10, height: 10, radius: 0 } as const;
    expect(withCorners(sh, [4, 4, 4, 4], ['round', 'round', 'round', 'round'])).toMatchObject({ radius: 4, radii: null, cornerTypes: null });
    expect(withCorners(sh, [4, 0, 4, 4], ['chamfer', 'chamfer', 'chamfer', 'chamfer'])).toMatchObject({ radius: 0, radii: [4, 0, 4, 4], cornerTypes: ['chamfer', 'chamfer', 'chamfer', 'chamfer'] });
  });

  it('Properties: one corner or all four; typing merges into one undo step; Undo restores', () => {
    const { e, s, rect, shape, steps } = setup();
    const n0 = steps();
    setRectCorner(e, rect.id, null, { radius: 1 });
    setRectCorner(e, rect.id, null, { radius: 12 });
    expect(shape()).toMatchObject({ radius: 12, radii: null });
    expect(steps()).toBe(n0 + 1);
    setRectCorner(e, rect.id, 2, { radius: 40 });
    setRectCorner(e, rect.id, 1, { type: 'inverted' });
    expect(shape()).toMatchObject({ radii: [12, 12, 40, 12], cornerTypes: ['round', 'inverted', 'round', 'round'] });
    expect((s.doc.nodes[rect.id] as PathNode).geometry.subpaths[0].points).toHaveLength(8);
    expect(validateDocument(s.doc)).toEqual([]);
    s.undo();
    expect(shape().radius).toBe(0);
    expect(shape().radii ?? null).toBeNull();
    expect(() => setRectCorner(e, 'nope', 0, { radius: 3 })).toThrow('error.notLiveRect');
  });

  it('format 15: the schema checks four radii and four corner types; v14 files migrate unchanged', () => {
    const { e, s, rect } = setup();
    setRectCorner(e, rect.id, 0, { radius: 5 });
    const n = s.doc.nodes[rect.id] as PathNode;
    const withShape = (shape: object) => ({ ...s.doc, nodes: { ...s.doc.nodes, [rect.id]: { ...n, shape: { ...n.shape, ...shape } } } });
    expect(checkDocumentSchema(s.doc)).toEqual([]);
    expect(checkDocumentSchema(withShape({ radii: [1, 2, 3] })).join()).toContain('shape.radii');
    expect(checkDocumentSchema(withShape({ radii: [1, 2, 3, -4] })).join()).toContain('shape.radii[3]');
    expect(checkDocumentSchema(withShape({ radii: [1, 2, 3, 4, 5] })).join()).toContain('shape.radii');
    expect(checkDocumentSchema(withShape({ cornerTypes: ['round', 'round', 'round', 'scallop'] })).join()).toContain('shape.cornerTypes[3]');
    expect(checkDocumentSchema(withShape({ radii: null, cornerTypes: null }))).toEqual([]);
    expect(FORMAT_VERSION).toBeGreaterThanOrEqual(15);
    const raw = { ...createDocument({ width: 10, height: 10 }), formatVersion: 14 };
    const m = migrate(raw as never, 14);
    expect(m.applied[0]).toBe(14);
    expect({ ...m.doc, formatVersion: 14 }).toEqual(raw);
  });

  it('the Selection tool’s corner widgets: a drag sets all four radii (one undo step); Alt-click changes the corner type; small rectangles and other tools show none', () => {
    const { e, s, rect, shape, steps } = setup();
    const ctx = e.toolContext();
    const w = cornerWidgets(ctx, s)!;
    expect(w).not.toBeNull();
    expect(w.at).toHaveLength(4);
    const ptr = (screen: { x: number; y: number }, mods: Partial<ToolPointer> = {}, buttons = 1): ToolPointer => ({
      world: s.screenToWorld(screen), screen, button: 0, buttons, shift: false, alt: false, mod: false, pressure: 0.5, tiltX: 0, tiltY: 0, pointerType: 'mouse', time: 0, ...mods,
    });
    // drag the top-left widget to the world point (130, 130): radius 30 on every corner
    const n0 = steps();
    const start = w.at[0];
    const end = s.worldToScreen({ x: 130, y: 130 });
    selectTool.down!(ctx, ptr(start));
    for (let k = 1; k <= 4; k++) selectTool.move!(ctx, ptr({ x: start.x + ((end.x - start.x) * k) / 4, y: start.y + ((end.y - start.y) * k) / 4 }));
    selectTool.up!(ctx, ptr(end, {}, 0));
    expect(shape()).toMatchObject({ radius: 30, radii: null });
    expect((s.doc.nodes[rect.id] as PathNode).transform).toEqual([1, 0, 0, 1, 0, 0]);
    expect(steps()).toBe(n0 + 1);
    expect(s.selection).toEqual([rect.id]);
    // the widget sits at the centre of the rounding now
    const at0 = cornerWidgets(ctx, s)!.at[0];
    const c = s.worldToScreen({ x: 130, y: 130 });
    expect([Math.round(at0.x), Math.round(at0.y)]).toEqual([Math.round(c.x), Math.round(c.y)]);
    // dragged past the middle: half the shorter side
    selectTool.down!(ctx, ptr(at0));
    selectTool.move!(ctx, ptr(s.worldToScreen({ x: 290, y: 290 })));
    selectTool.up!(ctx, ptr(s.worldToScreen({ x: 290, y: 290 }), {}, 0));
    expect(shape().radius).toBe(60);
    s.undo();
    // Alt-click: round → inverted → chamfer → round; one step each; the radius stays
    const p = cornerWidgets(ctx, s)!.at[2];
    for (const t of ['inverted', 'chamfer', 'round']) {
      selectTool.down!(ctx, ptr(p, { alt: true }));
      selectTool.up!(ctx, ptr(p, { alt: true }, 0));
      expect(rectTypes(shape())).toEqual([t, t, t, t]);
      expect(shape().radius).toBe(30);
    }
    expect(steps()).toBe(n0 + 4);
    // a plain click on a widget changes nothing
    selectTool.down!(ctx, ptr(p));
    selectTool.up!(ctx, ptr(p, {}, 0));
    expect(steps()).toBe(n0 + 4);
    // the Group Selection tool has no widgets: the same drag moves the rectangle
    e.setTool('groupSelect');
    const q = { x: p.x - 20, y: p.y - 20 };
    groupSelectTool.down!(ctx, ptr(p));
    for (let k = 1; k <= 4; k++) groupSelectTool.move!(ctx, ptr({ x: p.x - 5 * k, y: p.y - 5 * k }));
    groupSelectTool.up!(ctx, ptr(q, {}, 0));
    expect(shape().radius).toBe(30);
    expect((s.doc.nodes[rect.id] as PathNode).transform).not.toEqual([1, 0, 0, 1, 0, 0]);
    s.undo();
    e.setTool('select');
    // small on screen: none
    setRectCorner(e, rect.id, null, { radius: 0 });
    s.execute('k', (d) => ({ ...d, nodes: { ...d.nodes, [rect.id]: { ...d.nodes[rect.id], transform: [0.1, 0, 0, 0.1, 0, 0] } } }));
    expect(cornerWidgets(ctx, s)).toBeNull();
  });
});

const rectTypes = (sh: Extract<ShapeParams, { kind: 'rect' }>) => sh.cornerTypes ?? ['round', 'round', 'round', 'round'];
