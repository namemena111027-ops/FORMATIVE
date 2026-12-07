// @vitest-environment happy-dom
/**
 * Object ▸ Create Trim Marks (takeover §15): eight hairlines just outside the
 * corners of the selection's geometric bounds, or of the current artboard when
 * nothing is selected; one undo step; sizes in points at the document's ppi;
 * the marks land where they should inside a transformed group.
 */
import { describe, expect, it } from 'vitest';
import { EditorEngine } from '../../src/app/engine';
import { RenderResources } from '../../src/engine/render/resources';
import { monoMeasurer } from '../../src/engine/text/layout';
import { createDocument, createShape, makeStroke, solid, rgba } from '../../src/core/document/factory';
import { groupNodes, insertNode, updateNode, validateDocument, worldMatrix } from '../../src/core/document/tree';
import type { FormativeDocument, GroupNode, PathNode } from '../../src/core/document/types';
import { apply } from '../../src/core/geometry/matrix';
import { TRIM_LENGTH_PT, TRIM_OFFSET_PT, TRIM_STROKE_PT, createTrimMarks, trimMarkLines } from '../../src/app/ops/trimMarks';
import { COMMANDS } from '../../src/app/commands';

function setup(opts: { ppi?: number; noArtboards?: boolean } = {}) {
  const e = new EditorEngine();
  let doc: FormativeDocument = createDocument({ width: 400, height: 300, ppi: opts.ppi });
  // a thick stroke: the marks follow the geometric bounds, not the painted ones
  const a = createShape({ kind: 'rect', x: 50, y: 40, width: 100, height: 60, radius: 0 }, { name: 'A', strokes: [makeStroke(solid(rgba(0, 0, 0)), 10)] });
  const b = createShape({ kind: 'ellipse', cx: 250, cy: 150, rx: 30, ry: 20 }, { name: 'B' });
  doc = [a, b].reduce((d, n) => insertNode(d, n), doc);
  if (opts.noArtboards) doc = { ...doc, artboards: [] };
  const s = e.openDocument(doc, new RenderResources(monoMeasurer));
  return { e, s, a, b };
}

/** the marks' end points in world coordinates, rounded */
function worldLines(doc: FormativeDocument, groupId: string) {
  const g = doc.nodes[groupId] as GroupNode;
  return g.children.map((id) => {
    const n = doc.nodes[id] as PathNode;
    const m = worldMatrix(doc, id);
    return n.geometry.subpaths[0].points.map((p) => {
      const q = apply(m, p);
      return [Math.round(q.x * 1000) / 1000, Math.round(q.y * 1000) / 1000];
    });
  });
}

describe('trim mark geometry', () => {
  it('eight lines of the given length, starting the given offset out from each corner, on the lines of the edges', () => {
    const r = { x: 10, y: 20, width: 100, height: 50 };
    const lines = trimMarkLines(r, 18, 9);
    expect(lines).toHaveLength(8);
    for (const [p, q] of lines) {
      expect(Math.hypot(q.x - p.x, q.y - p.y)).toBeCloseTo(18, 9);
      // horizontal or vertical, and on the line of an edge
      if (p.y === q.y) expect([20, 70]).toContain(p.y);
      else {
        expect(p.x).toBe(q.x);
        expect([10, 110]).toContain(p.x);
      }
      // never inside the rectangle (grown by the offset)
      for (const v of [p, q]) expect(v.x <= 10 - 9 || v.x >= 110 + 9 || v.y <= 20 - 9 || v.y >= 70 + 9).toBe(true);
    }
    // the top-left pair
    expect(lines[0]).toEqual([{ x: 10 - 27, y: 20 }, { x: 10 - 9, y: 20 }]);
    expect(lines[1]).toEqual([{ x: 10, y: 20 - 27 }, { x: 10, y: 20 - 9 }]);
  });
});

describe('Create Trim Marks', () => {
  it('around the selection, as one undo step: a "Trim Marks" group of eight open black hairlines, selected', () => {
    const { e, s, a } = setup();
    s.setSelection([a.id]);
    const before = s.history.entries().past.length;
    const id = createTrimMarks(e);
    expect(s.history.entries().past.length).toBe(before + 1);
    const g = s.doc.nodes[id] as GroupNode;
    expect(g.type).toBe('group');
    expect(g.name).toBe('Trim Marks');
    expect(g.children).toHaveLength(8);
    expect(s.selection).toEqual([id]);
    for (const c of g.children) {
      const n = s.doc.nodes[c] as PathNode;
      expect(n.type).toBe('path');
      expect(n.fills).toEqual([]);
      expect(n.strokes).toHaveLength(1);
      expect(n.strokes[0].paint).toEqual({ type: 'solid', color: { r: 0, g: 0, b: 0, a: 1 } });
      expect(n.strokes[0].width).toBeCloseTo(TRIM_STROKE_PT, 9);
      expect(n.geometry.subpaths).toHaveLength(1);
      expect(n.geometry.subpaths[0].closed).toBe(false);
      expect(n.geometry.subpaths[0].points).toHaveLength(2);
    }
    // the rectangle's geometric bounds (50, 40, 100 × 60), ignoring its 10 px stroke; 72 ppi: 1 pt = 1 px
    const expected = trimMarkLines({ x: 50, y: 40, width: 100, height: 60 }, TRIM_LENGTH_PT, TRIM_OFFSET_PT).map(([p, q]) => [[p.x, p.y], [q.x, q.y]]);
    expect(worldLines(s.doc, id)).toEqual(expected);
    expect(() => validateDocument(s.doc)).not.toThrow();
    // above the selected object
    const root = s.doc.nodes[s.doc.rootId] as GroupNode;
    expect(root.children.indexOf(id)).toBe(root.children.indexOf(a.id) + 1);
    s.undo();
    expect(s.doc.nodes[id]).toBeUndefined();
    expect(Object.values(s.doc.nodes).filter((n) => n.name === 'Trim Mark')).toHaveLength(0);
  });

  it('around the union of several selected objects', () => {
    const { e, s, a, b } = setup();
    s.setSelection([a.id, b.id]);
    const id = createTrimMarks(e);
    const xs = worldLines(s.doc, id).flat();
    // union: x 50…280, y 40…170
    const expected = trimMarkLines({ x: 50, y: 40, width: 230, height: 130 }, 18, 9).flatMap(([p, q]) => [[p.x, p.y], [q.x, q.y]]);
    expect(xs).toEqual(expected);
  });

  it('nothing selected: around the current artboard', () => {
    const { e, s } = setup();
    s.setSelection([]);
    const id = createTrimMarks(e);
    const ab = s.doc.artboards[0];
    const expected = trimMarkLines({ x: ab.x, y: ab.y, width: ab.width, height: ab.height }, 18, 9).flatMap(([p, q]) => [[p.x, p.y], [q.x, q.y]]);
    expect(worldLines(s.doc, id).flat()).toEqual(expected);
  });

  it('sizes are in points: at 300 ppi the lines are 75 px long, 37.5 px out, 1.25 px wide', () => {
    const { e, s, a } = setup({ ppi: 300 });
    s.setSelection([a.id]);
    const id = createTrimMarks(e);
    const g = s.doc.nodes[id] as GroupNode;
    const first = s.doc.nodes[g.children[0]] as PathNode;
    expect(first.strokes[0].width).toBeCloseTo(1.25, 9);
    const [[x1], [x2]] = worldLines(s.doc, id)[0];
    expect(x2 - x1).toBeCloseTo(75, 6);
    const ax = (s.doc.nodes[a.id] as PathNode).shape as { x: number };
    expect(ax.x - x2).toBeCloseTo(37.5, 6);
  });

  it('inside a scaled and moved group: the marks still sit around the object on the page', () => {
    const { e, s, a } = setup();
    let doc = s.doc;
    const r = groupNodes(doc, [a.id], 'G');
    doc = updateNode<GroupNode>(r.doc, r.groupId, { transform: [2, 0, 0, 2, 30, 5] });
    s.execute('setup', () => doc);
    s.setSelection([a.id]);
    const id = createTrimMarks(e);
    expect(s.doc.nodes[id].parent).toBe(r.groupId);
    // the rectangle on the page: x 130…330, y 85…205
    const expected = trimMarkLines({ x: 130, y: 85, width: 200, height: 120 }, 18, 9).map(([p, q]) => [[p.x, p.y], [q.x, q.y]]);
    expect(worldLines(s.doc, id)).toEqual(expected);
  });

  it('with nothing selected and no artboard there is nothing to mark', () => {
    const { e, s } = setup({ noArtboards: true });
    s.setSelection([]);
    expect(() => createTrimMarks(e)).toThrow('error.trimMarksNothing');
  });

  it('is an Object menu command without a shortcut', () => {
    const c = COMMANDS.find((x) => x.id === 'object.createTrimMarks');
    expect(c?.menu).toBe('object');
    expect(c?.shortcut).toBeUndefined();
  });
});
