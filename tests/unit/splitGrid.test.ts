// @vitest-environment happy-dom
/**
 * Object ▸ Path ▸ Split Into Grid: the track arithmetic (total = n·size +
 * (n − 1)·gutter), the cells and guides, and the change itself — the path is
 * replaced in place by rectangles that keep its paint, one undo step, inside
 * a transformed group too, several paths each within their own bounds.
 */
import { describe, expect, it } from 'vitest';
import { EditorEngine } from '../../src/app/engine';
import { RenderResources } from '../../src/engine/render/resources';
import { monoMeasurer } from '../../src/engine/text/layout';
import { createDocument, createShape, makeFill, makeStroke, solid, rgba } from '../../src/core/document/factory';
import { groupNodes, insertNode, updateNode, validateDocument, worldMatrix } from '../../src/core/document/tree';
import type { FormativeDocument, GroupNode, PathNode } from '../../src/core/document/types';
import { apply } from '../../src/core/geometry/matrix';
import { fitTrack, gridCells, gridError, gridGuides, sizeForTotal, splitDoc, splitGridTargets, splitIntoGrid, trackTotal, type SplitGridOptions } from '../../src/app/ops/splitGrid';
import { COMMANDS, isEnabled } from '../../src/app/commands';

function setup() {
  const e = new EditorEngine();
  let doc: FormativeDocument = createDocument({ width: 400, height: 300 });
  const a = createShape({ kind: 'rect', x: 40, y: 30, width: 200, height: 100, radius: 0 }, { name: 'A', fills: [makeFill(solid(rgba(200, 20, 40)))], strokes: [makeStroke(solid(rgba(0, 0, 0)), 3)] });
  const b = createShape({ kind: 'ellipse', cx: 320, cy: 220, rx: 40, ry: 30 }, { name: 'B' });
  const c = createShape({ kind: 'rect', x: 10, y: 250, width: 20, height: 20, radius: 0 }, { name: 'C' });
  doc = [c, a, b].reduce((d, n) => insertNode(d, { ...n, opacity: n === a ? 0.5 : 1 }), doc);
  const s = e.openDocument(doc, new RenderResources(monoMeasurer));
  return { e, s, a, b, c };
}

const opts = (rows: number, rg: number, cols: number, cg: number, h: number, w: number, addGuides = false): SplitGridOptions => ({
  rows: { count: rows, gutter: rg, size: h },
  cols: { count: cols, gutter: cg, size: w },
  addGuides,
});

/** a path's outline corners in world coordinates */
function worldBox(doc: FormativeDocument, id: string) {
  const n = doc.nodes[id] as PathNode;
  const m = worldMatrix(doc, id);
  const pts = n.geometry.subpaths[0].points.map((p) => apply(m, p));
  const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y);
  const r = (v: number) => Math.round(v * 1000) / 1000;
  return { x: r(Math.min(...xs)), y: r(Math.min(...ys)), w: r(Math.max(...xs) - Math.min(...xs)), h: r(Math.max(...ys) - Math.min(...ys)) };
}

describe('track arithmetic', () => {
  it('total = n·size + (n − 1)·gutter, and the size that fills a total', () => {
    expect(trackTotal({ count: 3, size: 20, gutter: 5 })).toBe(70);
    expect(sizeForTotal(70, 3, 5)).toBe(20);
    expect(fitTrack(100, 2, 10)).toEqual({ count: 2, gutter: 10, size: 45 });
    expect(trackTotal(fitTrack(123.4, 7, 2.5))).toBeCloseTo(123.4, 9);
  });
  it('rejects bad numbers', () => {
    expect(gridError(opts(2, 0, 2, 0, 10, 10))).toBeNull();
    expect(gridError(opts(0, 0, 2, 0, 10, 10))).toBe('splitGrid.errorCount');
    expect(gridError(opts(2.5, 0, 2, 0, 10, 10))).toBe('splitGrid.errorCount');
    expect(gridError(opts(201, 0, 2, 0, 10, 10))).toBe('splitGrid.errorCount');
    expect(gridError(opts(2, -1, 2, 0, 10, 10))).toBe('splitGrid.errorGutter');
    expect(gridError(opts(2, 0, 2, 0, 0, 10))).toBe('splitGrid.errorSize');
    expect(gridError(opts(2, 0, 2, 0, 10, Number.NaN))).toBe('splitGrid.errorSize');
  });
  it('cells row by row from the top-left corner; guides on every edge without repeats', () => {
    const cells = gridCells(10, 20, opts(2, 4, 3, 2, 8, 6));
    expect(cells).toHaveLength(6);
    expect(cells[0]).toEqual({ x: 10, y: 20, width: 6, height: 8 });
    expect(cells[2]).toEqual({ x: 26, y: 20, width: 6, height: 8 });
    expect(cells[3]).toEqual({ x: 10, y: 32, width: 6, height: 8 });
    const g = gridGuides(cells);
    expect(g.filter((x) => x.axis === 'x').map((x) => x.position)).toEqual([10, 16, 18, 24, 26, 32]);
    expect(g.filter((x) => x.axis === 'y').map((x) => x.position)).toEqual([20, 28, 32, 40]);
    // no gutter: shared edges give one guide
    expect(gridGuides(gridCells(0, 0, opts(2, 0, 2, 0, 5, 5))).map((x) => x.position)).toEqual([0, 5, 10, 0, 5, 10]);
  });
});

describe('Split Into Grid', () => {
  it('replaces the path with rows × columns of rectangles in its place, keeping its look; one undo step', () => {
    const { e, s, a, b, c } = setup();
    s.setSelection([a.id]);
    const steps = s.history.entries().past.length;
    // 2 rows, gutter 10 → 45 high; 4 columns, gutter 0 → 50 wide
    const ids = splitIntoGrid(e, { rows: fitTrack(100, 2, 10), cols: fitTrack(200, 4, 0), addGuides: false });
    expect(ids).toHaveLength(8);
    expect(s.doc.nodes[a.id]).toBeUndefined();
    expect(s.selection).toEqual(ids);
    expect(s.history.entries().past.length).toBe(steps + 1);
    expect(validateDocument(s.doc)).toEqual([]);
    const boxes = ids.map((id) => worldBox(s.doc, id));
    expect(boxes[0]).toEqual({ x: 40, y: 30, w: 50, h: 45 });
    expect(boxes[3]).toEqual({ x: 190, y: 30, w: 50, h: 45 });
    expect(boxes[4]).toEqual({ x: 40, y: 85, w: 50, h: 45 });
    for (const id of ids) {
      const n = s.doc.nodes[id] as PathNode;
      expect(n.shape).toMatchObject({ kind: 'rect' });
      expect(n.fills[0].paint).toEqual(a.fills[0].paint);
      expect(n.strokes[0].width).toBe(3);
      expect(n.opacity).toBe(0.5);
    }
    // stacking: the grid sits where A was, between C (behind) and B (in front)
    const order = (s.doc.nodes[s.doc.rootId] as GroupNode).children;
    expect(order[0]).toBe(c.id);
    expect(order.slice(1, 9)).toEqual(ids);
    expect(order[9]).toBe(b.id);
    s.undo();
    expect(s.doc.nodes[a.id]).toBeDefined();
    expect((s.doc.nodes[s.doc.rootId] as GroupNode).children).toEqual([c.id, a.id, b.id]);
  });

  it('sizes given explicitly can make the grid larger than the path; Add Guides adds a guide on every edge', () => {
    const { e, s, a } = setup();
    s.setSelection([a.id]);
    const guides0 = s.doc.guides.length;
    const ids = splitIntoGrid(e, opts(1, 0, 2, 20, 100, 150, true));
    expect(ids.map((id) => worldBox(s.doc, id))).toEqual([{ x: 40, y: 30, w: 150, h: 100 }, { x: 210, y: 30, w: 150, h: 100 }]);
    const added = s.doc.guides.slice(guides0) as Array<{ axis: string; position: number }>;
    expect(added.filter((g) => g.axis === 'x').map((g) => g.position)).toEqual([40, 190, 210, 360]);
    expect(added.filter((g) => g.axis === 'y').map((g) => g.position)).toEqual([30, 130]);
  });

  it('several paths: each is split within its own bounds with the same counts and gutters', () => {
    const { e, s, a, b } = setup();
    s.setSelection([a.id, b.id]);
    expect(splitGridTargets(e)).toHaveLength(2);
    const ids = splitIntoGrid(e, opts(2, 0, 2, 0, 1, 1));
    expect(ids).toHaveLength(8);
    const boxes = ids.map((id) => worldBox(s.doc, id));
    expect(boxes.slice(0, 4)).toEqual([{ x: 40, y: 30, w: 100, h: 50 }, { x: 140, y: 30, w: 100, h: 50 }, { x: 40, y: 80, w: 100, h: 50 }, { x: 140, y: 80, w: 100, h: 50 }]);
    // the ellipse's bounds: 280..360 × 190..250
    expect(boxes[4]).toEqual({ x: 280, y: 190, w: 40, h: 30 });
    expect(boxes[7]).toEqual({ x: 320, y: 220, w: 40, h: 30 });
  });

  it('inside a moved and scaled group the cells land on the path’s world bounds', () => {
    const { e, s, a } = setup();
    const { doc: d1, groupId } = groupNodes(s.doc, [a.id]);
    s.execute('t', () => updateNode<GroupNode>(d1, groupId, { transform: [2, 0, 0, 2, 10, 5] }));
    s.setSelection([a.id]);
    const [t] = splitGridTargets(e);
    expect(t.bounds).toMatchObject({ x: 90, y: 65, width: 400, height: 200 });
    const ids = splitIntoGrid(e, { rows: fitTrack(200, 2, 0), cols: fitTrack(400, 1, 0), addGuides: false });
    expect(ids.map((id) => s.doc.nodes[id].parent)).toEqual([groupId, groupId]);
    expect(ids.map((id) => worldBox(s.doc, id))).toEqual([{ x: 90, y: 65, w: 400, h: 100 }, { x: 90, y: 165, w: 400, h: 100 }]);
  });

  it('splitDoc is pure (the preview): the given document is unchanged', () => {
    const { e, s, a } = setup();
    s.setSelection([a.id]);
    const before = s.doc;
    const r = splitDoc(before, splitGridTargets(e), opts(2, 0, 2, 0, 50, 100));
    expect(r.ids).toHaveLength(4);
    expect(before.nodes[a.id]).toBeDefined();
    expect(s.doc).toBe(before);
  });

  it('the command needs a selected path; bad options throw and change nothing', () => {
    const { e, s, a } = setup();
    const cmd = COMMANDS.find((c) => c.id === 'object.splitGrid')!;
    s.setSelection([]);
    expect(isEnabled(e, cmd)).not.toBe(true);
    s.setSelection([a.id]);
    expect(isEnabled(e, cmd)).toBe(true);
    const before = s.doc;
    expect(() => splitIntoGrid(e, opts(2, 0, 2, 0, -5, 10))).toThrow('splitGrid.errorSize');
    expect(() => splitIntoGrid(e, { rows: fitTrack(100, 2, 200), cols: fitTrack(200, 2, 0), addGuides: false })).toThrow('splitGrid.errorSize');
    expect(s.doc).toBe(before);
  });
});
