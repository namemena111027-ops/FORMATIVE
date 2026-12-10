// @vitest-environment happy-dom
/**
 * Spec 1.1 (Illustrator behaviour): Direct Selection + Delete that breaks the path
 * (the pure subpath split, the object-level result, the option that chooses it), and
 * the pen joining the end of another open path.
 */
import { describe, expect, it } from 'vitest';
import { EditorEngine } from '../../src/app/engine';
import { RenderResources } from '../../src/engine/render/resources';
import { monoMeasurer } from '../../src/engine/text/layout';
import { createDocument, createPath, makeFill, makeStroke, solid, rgba } from '../../src/core/document/factory';
import { insertNode, updateNode, worldMatrix } from '../../src/core/document/tree';
import { apply } from '../../src/core/geometry/matrix';
import type { ToolPointer } from '../../src/tools/types';
import { corner, deleteAnchorsSplitting, type PathPoint, type SubPath } from '../../src/core/geometry/path';
import { deleteSelectedAnchors, penTool } from '../../src/tools/pathTools';
import { anchorDeleteSplits, deleteSelection } from '../../src/app/ops/layers';
import type { FormativeDocument, PathNode } from '../../src/core/document/types';

const smooth = (x: number, y: number): PathPoint => ({ x, y, inX: x - 5, inY: y + 5, outX: x + 5, outY: y - 5, kind: 'smooth' });
const xy = (sp: SubPath) => sp.points.map((p) => [p.x, p.y]);

function engineWith(nodes: PathNode[]) {
  const e = new EditorEngine();
  let d: FormativeDocument = createDocument({ width: 400, height: 300 });
  for (const n of nodes) d = insertNode(d, n);
  const s = e.openDocument(d, new RenderResources(monoMeasurer));
  return { e, s };
}
const paths = (d: FormativeDocument) => Object.values(d.nodes).filter((n): n is PathNode => n.type === 'path');

describe('deleteAnchorsSplitting', () => {
  const open5: SubPath = { closed: false, points: [smooth(0, 0), smooth(10, 0), smooth(20, 0), smooth(30, 0), smooth(40, 0)] };

  it('breaks an open subpath at a middle anchor into two runs', () => {
    const r = deleteAnchorsSplitting(open5, [2]);
    expect(r.map(xy)).toEqual([[[0, 0], [10, 0]], [[30, 0], [40, 0]]]);
    expect(r.every((sp) => !sp.closed)).toBe(true);
    // the ends that lost a segment lose that handle; the original ends keep theirs
    const [a, b] = r;
    expect([a.points[1].outX, a.points[1].outY]).toEqual([10, 0]);
    expect([a.points[0].inX, a.points[0].inY]).toEqual([-5, 5]);
    expect([b.points[0].inX, b.points[0].inY]).toEqual([30, 0]);
    expect([b.points[1].outX, b.points[1].outY]).toEqual([45, -5]);
    // the handles on kept segments are untouched
    expect([a.points[0].outX, b.points[1].inX]).toEqual([5, 35]);
  });

  it('opens a closed subpath at the deleted anchor', () => {
    const square: SubPath = { closed: true, points: [corner(0, 0), corner(100, 0), corner(100, 100), corner(0, 100)] };
    const r = deleteAnchorsSplitting(square, [1]);
    expect(r).toHaveLength(1);
    expect(r[0].closed).toBe(false);
    expect(xy(r[0])).toEqual([[100, 100], [0, 100], [0, 0]]);
  });

  it('drops runs of a single anchor (no stray points) and an end anchor just shortens the path', () => {
    expect(deleteAnchorsSplitting(open5, [1, 3]).map(xy)).toEqual([]);
    expect(deleteAnchorsSplitting(open5, [0]).map(xy)).toEqual([[[10, 0], [20, 0], [30, 0], [40, 0]]]);
    expect(deleteAnchorsSplitting(open5, [4]).map(xy)).toEqual([[[0, 0], [10, 0], [20, 0], [30, 0]]]);
    const tri: SubPath = { closed: true, points: [corner(0, 0), corner(10, 0), corner(5, 9)] };
    expect(deleteAnchorsSplitting(tri, [0, 2]).map(xy)).toEqual([]);
    expect(deleteAnchorsSplitting(open5, []).map(xy)).toEqual([xy(open5)]);
  });
});

describe('Delete on selected anchors', () => {
  const line = () =>
    createPath(
      { subpaths: [{ closed: false, points: [corner(0, 0), corner(10, 0), corner(20, 0), corner(30, 0), corner(40, 0)] }], fillRule: 'nonzero' },
      { name: 'Line', fills: [makeFill(solid(rgba(255, 0, 0)))], strokes: [makeStroke(solid(rgba(0, 0, 255)), 3)] },
    );

  it('splits a one-subpath path into separate objects with the same style, in one undo step', () => {
    const n = line();
    const { s } = engineWith([n]);
    s.setSelection([n.id]);
    s.pathEdit = { nodeId: n.id, points: [{ sub: 0, index: 2 }] };
    const steps = s.history.entries().past.length;
    expect(deleteSelectedAnchors(s, true)).toBe(true);
    const ps = paths(s.doc);
    expect(ps.map((p) => xy(p.geometry.subpaths[0]))).toEqual([[[0, 0], [10, 0]], [[30, 0], [40, 0]]]);
    expect(ps[0].id).toBe(n.id);
    expect(ps[1].strokes).toEqual(ps[0].strokes);
    expect(ps[1].fills).toEqual(ps[0].fills);
    // the copy sits right above the original
    const root = s.doc.nodes[s.doc.nodes[n.id].parent!] as unknown as { children: string[] };
    expect(root.children.indexOf(ps[1].id)).toBe(root.children.indexOf(n.id) + 1);
    expect(s.selection).toEqual([n.id, ps[1].id]);
    expect(s.history.entries().past.length).toBe(steps + 1);
    s.undo();
    expect(paths(s.doc).map((p) => p.geometry)).toEqual([n.geometry]);
  });

  it('keeps the pieces of a compound path in the same object', () => {
    const n = createPath(
      {
        subpaths: [
          { closed: true, points: [corner(0, 0), corner(100, 0), corner(100, 100), corner(0, 100)] },
          { closed: true, points: [corner(20, 20), corner(80, 20), corner(80, 80), corner(20, 80)] },
        ],
        fillRule: 'evenodd',
      },
      { name: 'Compound' },
    );
    const { s } = engineWith([n]);
    s.setSelection([n.id]);
    s.pathEdit = { nodeId: n.id, points: [{ sub: 1, index: 0 }] };
    deleteSelectedAnchors(s, true);
    const ps = paths(s.doc);
    expect(ps).toHaveLength(1);
    expect(ps[0].geometry.subpaths.map((sp) => sp.closed)).toEqual([true, false]);
    expect(xy(ps[0].geometry.subpaths[1])).toEqual([[80, 20], [80, 80], [20, 80]]);
  });

  it('deletes the object when nothing drawable is left', () => {
    const n = line();
    const { s } = engineWith([n]);
    s.setSelection([n.id]);
    s.pathEdit = { nodeId: n.id, points: [{ sub: 0, index: 1 }, { sub: 0, index: 3 }] };
    deleteSelectedAnchors(s, true);
    expect(paths(s.doc)).toHaveLength(0);
    expect(s.selection).toEqual([]);
  });

  it('follows the keyboard preset until the option is set; the option wins once set', () => {
    const run = (setup: (e: EditorEngine) => void) => {
      const n = line();
      const { e, s } = engineWith([n]);
      setup(e);
      s.setSelection([n.id]);
      s.pathEdit = { nodeId: n.id, points: [{ sub: 0, index: 2 }] };
      deleteSelection(e);
      return { splits: anchorDeleteSplits(e), counts: paths(s.doc).map((p) => p.geometry.subpaths[0].points.length) };
    };
    expect(run(() => undefined)).toEqual({ splits: false, counts: [4] });
    expect(run((e) => e.store.set({ keymap: { preset: 'illustrator', overrides: {} } }))).toEqual({ splits: true, counts: [2, 2] });
    expect(run((e) => e.store.set((st) => ({ keymap: { preset: 'illustrator', overrides: {} }, options: { ...st.options, direct: { deleteSplits: false } } })))).toEqual({ splits: false, counts: [4] });
    expect(run((e) => e.store.set((st) => ({ options: { ...st.options, direct: { deleteSplits: true } } })))).toEqual({ splits: true, counts: [2, 2] });
  });
});

describe('Pen joins the end of another open path', () => {
  const open = (name: string, ...xy: number[]) => {
    const points: PathPoint[] = [];
    for (let i = 0; i < xy.length; i += 2) points.push(corner(xy[i], xy[i + 1]));
    return createPath({ subpaths: [{ closed: false, points }], fillRule: 'nonzero' }, { name, strokes: [makeStroke(solid(rgba(0, 0, 0)), 2)] });
  };
  function pen(nodes: PathNode[]) {
    const { e, s } = engineWith(nodes);
    e.setTool('pen');
    const ctx = e.toolContext();
    const at = (x: number, y: number, buttons = 1): ToolPointer => ({ world: { x, y }, screen: s.worldToScreen({ x, y }), button: 0, buttons, shift: false, alt: false, mod: false, pressure: 0.5, tiltX: 0, tiltY: 0, pointerType: 'mouse', time: 0 });
    const click = (x: number, y: number) => {
      penTool.down!(ctx, at(x, y));
      penTool.up!(ctx, at(x, y, 0));
    };
    const world = (id: string) => {
      const n = s.doc.nodes[id] as PathNode;
      const W = worldMatrix(s.doc, id);
      return n.geometry.subpaths.map((sp) => sp.points.map((p) => apply(W, p)).map((p) => [Math.round(p.x * 1e6) / 1e6, Math.round(p.y * 1e6) / 1e6]));
    };
    return { e, s, ctx, click, world };
  }

  it('keeps the other path where it is on the page when the two objects have different transforms', () => {
    const a = open('A', 0, 0, 100, 0);
    const { s, click, world } = pen([a]);
    s.doc = updateNode<PathNode>(s.doc, a.id, { transform: [2, 0, 0, 2, 50, 20] });
    click(50, 200);
    click(150, 200);
    const b = s.selection[0];
    // A's right end is at (250, 20) on the page
    click(250, 20);
    expect(paths(s.doc).map((p) => p.id)).toEqual([b]);
    expect(world(b)).toEqual([[[50, 200], [150, 200], [250, 20], [50, 20]]]);
  });

  it('joins another open subpath of the same compound path (indices shift correctly)', () => {
    const n = createPath(
      { subpaths: [{ closed: false, points: [corner(0, 0), corner(100, 0)] }, { closed: false, points: [corner(0, 100), corner(100, 100)] }], fillRule: 'nonzero' },
      { name: 'Two' },
    );
    const { s, click, world } = pen([n]);
    s.setSelection([n.id]);
    // continue the second subpath from its right end, then click the first subpath's right end
    click(100, 100);
    click(100, 0);
    expect(world(n.id)).toEqual([[[0, 100], [100, 100], [100, 0], [0, 0]]]);
  });

  it('ignores locked and hidden paths: the click adds an anchor instead', () => {
    const locked = { ...open('L', 300, 0, 300, 100), locked: true };
    const hidden = { ...open('H', 400, 0, 400, 100), visible: false };
    const { s, click, world } = pen([locked, hidden]);
    click(200, 50);
    click(300, 100);
    click(400, 100);
    const drawn = s.selection[0];
    expect(world(drawn)).toEqual([[[200, 50], [300, 100], [400, 100]]]);
    expect(paths(s.doc)).toHaveLength(3);
  });
});
