// @vitest-environment happy-dom
/**
 * Rectangular Grid and Polar Grid tools (takeover §6): the grid geometry
 * (dividers, skew, frame, fill, compound rings) and the tools driven with
 * pointer events — one group per grid, one undo step, Shift / Alt, the arrow
 * keys changing the number of dividers during the drag.
 */
import { describe, expect, it } from 'vitest';
import { dividerFractions, polarGrid, rectGrid, skewed } from '../../src/core/geometry/grids';
import { EditorEngine } from '../../src/app/engine';
import { RenderResources } from '../../src/engine/render/resources';
import { monoMeasurer } from '../../src/engine/text/layout';
import { createDocument, rgba } from '../../src/core/document/factory';
import { validateDocument } from '../../src/core/document/tree';
import type { GroupNode, PathNode } from '../../src/core/document/types';
import { checkDocumentSchema } from '../../src/core/serialization/schema';
import type { ToolPointer } from '../../src/tools/types';
import { polarGridTool, rectGridTool } from '../../src/tools/gridTools';

const xs = (g: { subpaths: { points: { x: number }[] }[] }) => g.subpaths[0].points.map((p) => p.x);
const ys = (g: { subpaths: { points: { y: number }[] }[] }) => g.subpaths[0].points.map((p) => p.y);

describe('grid geometry', () => {
  it('skew: 0 is even, +100 % bunches towards the start (t⁴), −100 % towards the end; the ends stay put', () => {
    expect(dividerFractions(3, 0)).toEqual([0.25, 0.5, 0.75]);
    expect(skewed(0.5, 100)).toBeCloseTo(0.0625, 12);
    expect(skewed(0.5, -100)).toBeCloseTo(0.9375, 12);
    expect(skewed(0.5, 50)).toBeCloseTo(0.25, 12);
    for (const s of [-100, -30, 0, 30, 100]) {
      expect(skewed(0, s)).toBe(0);
      expect(skewed(1, s)).toBe(1);
      const f = dividerFractions(6, s);
      for (let i = 1; i < f.length; i++) expect(f[i]).toBeGreaterThan(f[i - 1]);
    }
    // nonsense in, sensible out
    expect(dividerFractions(-3, 0)).toEqual([]);
    expect(dividerFractions(2.6, Number.NaN)).toHaveLength(3);
    expect(dividerFractions(1e6, 0)).toHaveLength(200);
  });

  it('rectangular: a frame plus the dividers; without a frame the outer edges are lines of their own', () => {
    const base = { x: 0, y: 0, width: 100, height: 60, hDividers: 2, vDividers: 3, hSkew: 0, vSkew: 0, frame: true, fill: false };
    const a = rectGrid(base);
    expect(a.map((p) => p.role)).toEqual(['frame', 'line', 'line', 'line', 'line', 'line']);
    expect(a[0].geometry.subpaths[0].closed).toBe(true);
    expect(a[0].filled).toBe(false);
    expect(ys(a[1].geometry)).toEqual([20, 20]);
    expect(ys(a[2].geometry)).toEqual([40, 40]);
    expect(xs(a[3].geometry)).toEqual([25, 25]);
    expect(xs(a[5].geometry)).toEqual([75, 75]);
    const b = rectGrid({ ...base, frame: false });
    expect(b).toHaveLength(4 + 5);
    expect(b.every((p) => p.role === 'line' && !p.geometry.subpaths[0].closed)).toBe(true);
    expect(ys(b[0].geometry)).toEqual([0, 0]);
    expect(ys(b[3].geometry)).toEqual([60, 60]);
    // Fill Grid: the frame takes the fill; without a frame an unstroked backdrop does
    expect(rectGrid({ ...base, fill: true })[0]).toMatchObject({ role: 'frame', filled: true, stroked: true });
    expect(rectGrid({ ...base, frame: false, fill: true })[0]).toMatchObject({ role: 'backdrop', filled: true, stroked: false });
    // skewed: + towards the top
    const c = rectGrid({ ...base, hDividers: 1, hSkew: 50 });
    expect(ys(c[1].geometry)[0]).toBeCloseTo(15, 9); // 0.5² × 60
  });

  it('polar: the outer ellipse and the concentric ones (outermost first), radial lines from the top, clockwise', () => {
    const base = { cx: 50, cy: 50, rx: 40, ry: 20, concentric: 3, radial: 4, concentricSkew: 0, radialSkew: 0, compound: false, fill: false };
    const a = polarGrid(base);
    expect(a.map((p) => p.role)).toEqual(['ellipse', 'ellipse', 'ellipse', 'ellipse', 'radial', 'radial', 'radial', 'radial']);
    // ellipse half-widths 40, 30, 20, 10
    expect(a.slice(0, 4).map((p) => Math.max(...xs(p.geometry)) - 50)).toEqual([40, 30, 20, 10]);
    const ends = a.slice(4).map((p) => p.geometry.subpaths[0].points[1]);
    expect(ends.map((q) => [Math.round(q.x), Math.round(q.y)])).toEqual([[50, 30], [90, 50], [50, 70], [10, 50]]);
    const r = polarGrid({ ...base, compound: true, fill: true });
    expect(r[0]).toMatchObject({ role: 'rings', filled: true });
    expect(r[0].geometry.fillRule).toBe('evenodd');
    expect(r[0].geometry.subpaths).toHaveLength(4);
    expect(polarGrid({ ...base, concentric: 0, radial: 0 })).toHaveLength(1);
  });
});

describe('the grid tools', () => {
  function setup() {
    const e = new EditorEngine();
    const s = e.openDocument(createDocument({ width: 400, height: 300 }), new RenderResources(monoMeasurer));
    e.setColors({ stroke: rgba(0, 0, 200), strokeWidth: 2, fill: rgba(250, 200, 0) });
    const at = (x: number, y: number, mods: Partial<ToolPointer> = {}, buttons = 1): ToolPointer => ({ world: { x, y }, screen: s.worldToScreen({ x, y }), button: 0, buttons, shift: false, alt: false, mod: false, pressure: 0.5, tiltX: 0, tiltY: 0, pointerType: 'mouse', time: 0, ...mods });
    const ctx = e.toolContext();
    const steps = () => s.history.entries().past.length;
    const root = () => s.doc.nodes[s.doc.rootId] as GroupNode;
    const grid = () => s.doc.nodes[root().children[root().children.length - 1]] as GroupNode;
    const kids = () => grid().children.map((id) => s.doc.nodes[id] as PathNode);
    return { e, s, ctx, at, steps, grid, kids };
  }

  it('Rectangular Grid: a drag draws one group of stroked paths, selected, in one undo step', () => {
    const { e, s, ctx, at, steps, grid, kids } = setup();
    e.setTool('rectGrid');
    const n0 = steps();
    rectGridTool.down!(ctx, at(50, 50));
    for (let k = 1; k <= 4; k++) rectGridTool.move!(ctx, at(50 + 37.5 * k, 50 + 25 * k));
    rectGridTool.up!(ctx, at(200, 150, {}, 0));
    expect(steps()).toBe(n0 + 1);
    expect(grid().name).toBe('Rectangular Grid');
    expect(s.selection).toEqual([grid().id]);
    // frame + 5 + 5 lines, the current stroke, no fill (Fill Grid is off)
    expect(kids()).toHaveLength(11);
    expect(kids()[0].name).toBe('Grid Frame');
    expect(kids().every((k) => k.strokes[0].width === 2 && k.fills.length === 0)).toBe(true);
    expect(xs(kids()[0].geometry)).toEqual([50, 200, 200, 50]);
    expect(ys(kids()[1].geometry)[0]).toBeCloseTo(50 + 100 / 6, 9);
    expect(validateDocument(s.doc)).toEqual([]);
    expect(checkDocumentSchema(s.doc)).toEqual([]);
    s.undo();
    expect((s.doc.nodes[s.doc.rootId] as GroupNode).children).toHaveLength(0);
  });

  it('the arrow keys change the dividers during the drag (and the options); Shift makes it square, Alt draws from the centre', () => {
    const { e, s, ctx, at, grid, kids, steps } = setup();
    e.setTool('rectGrid');
    e.setOptions((o) => ({ rectGrid: { ...o.rectGrid, fill: true } }));
    const n0 = steps();
    rectGridTool.down!(ctx, at(100, 100));
    rectGridTool.move!(ctx, at(160, 130, { shift: true, alt: true }));
    const key = (k: string) => rectGridTool.key!(ctx, new KeyboardEvent('keydown', { key: k }));
    expect(key('ArrowUp')).toBe(true);
    expect(key('ArrowUp')).toBe(true);
    expect(key('ArrowLeft')).toBe(true);
    expect(key('a')).toBe(false);
    rectGridTool.up!(ctx, at(160, 130, { shift: true, alt: true }, 0));
    expect(steps()).toBe(n0 + 1);
    expect(e.state.options.rectGrid).toMatchObject({ hDividers: 7, vDividers: 4 });
    expect(kids()).toHaveLength(1 + 7 + 4);
    // a 120 × 120 square centred on the press, filled
    expect(xs(kids()[0].geometry)).toEqual([40, 160, 160, 40]);
    expect(ys(kids()[0].geometry)).toEqual([40, 40, 160, 160]);
    expect(kids()[0].fills[0].paint).toMatchObject({ type: 'solid', color: rgba(250, 200, 0) });
    expect(s.selection).toEqual([grid().id]);
    // outside a drag the arrows are not the tool's
    expect(key('ArrowUp')).toBe(false);
  });

  it('Polar Grid: ellipses and radial lines in a group; a click without a drag draws a 100 px grid there', () => {
    const { e, s, ctx, at, grid, kids, steps } = setup();
    e.setTool('polarGrid');
    const n0 = steps();
    polarGridTool.down!(ctx, at(200, 150));
    polarGridTool.up!(ctx, at(200, 150, {}, 0));
    expect(steps()).toBe(n0 + 1);
    expect(grid().name).toBe('Polar Grid');
    expect(kids().map((k) => k.name)).toEqual([...Array(6).fill('Grid Ellipse'), ...Array(5).fill('Radial Line')]);
    expect(Math.max(...xs(kids()[0].geometry))).toBeCloseTo(250, 9);
    expect(Math.min(...xs(kids()[0].geometry))).toBeCloseTo(150, 9);
    expect(validateDocument(s.doc)).toEqual([]);
  });

  it('with no stroke colour the lines are drawn 1 px black so they show; Esc during the drag leaves nothing', () => {
    const { e, s, ctx, at, kids, steps } = setup();
    e.setColors({ stroke: null });
    e.setTool('rectGrid');
    rectGridTool.down!(ctx, at(10, 10));
    rectGridTool.move!(ctx, at(90, 90));
    rectGridTool.up!(ctx, at(90, 90, {}, 0));
    expect(kids()[1].strokes[0]).toMatchObject({ width: 1, paint: { type: 'solid', color: rgba(0, 0, 0) } });
    const n0 = steps();
    const nodes = Object.keys(s.doc.nodes).length;
    rectGridTool.down!(ctx, at(100, 100));
    rectGridTool.move!(ctx, at(200, 200));
    rectGridTool.cancel!(ctx);
    expect(steps()).toBe(n0);
    expect(Object.keys(s.doc.nodes)).toHaveLength(nodes);
  });
});
