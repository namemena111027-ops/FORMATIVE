// @vitest-environment happy-dom
/**
 * Draw Normal / Draw Behind / Draw Inside (toolbar draw modes, Shift+D) and
 * the "Scale Corners" preference.
 */
import { describe, expect, it } from 'vitest';
import { EditorEngine } from '../../src/app/engine';
import { runCommand } from '../../src/app/commands';
import { canDrawInside } from '../../src/app/ops/drawMode';
import { setFrame } from '../../src/app/ops/vector';
import { RenderResources } from '../../src/engine/render/resources';
import { monoMeasurer } from '../../src/engine/text/layout';
import { createDocument, createGroup, createShape, makeFill, solid, rgba } from '../../src/core/document/factory';
import { insertNode, worldMatrix } from '../../src/core/document/tree';
import { transformWorld } from '../../src/core/document/styleScale';
import { scaling } from '../../src/core/geometry/matrix';
import { shapeToGeometry } from '../../src/core/geometry/shapes';
import type { FormativeDocument, GroupNode, PathNode } from '../../src/core/document/types';

const rect = (name: string, x: number, radius = 0) =>
  createShape({ kind: 'rect', x, y: 0, width: 40, height: 40, radius }, { name, fills: [makeFill(solid(rgba(200, 0, 0)))], strokes: [] });

function setup() {
  const e = new EditorEngine();
  let d: FormativeDocument = createDocument({ width: 400, height: 300 });
  const a = rect('A', 0);
  const b = rect('B', 50);
  d = insertNode(d, a);
  d = insertNode(d, b);
  const s = e.openDocument(d, new RenderResources(monoMeasurer));
  const layer = s.doc.nodes[a.id].parent!;
  const order = () => (s.doc.nodes[layer] as GroupNode).children;
  return { e, s, a, b, layer, order };
}

describe('draw modes', () => {
  it('Draw Normal puts a new object above the selected one', () => {
    const { e, s, a, b, order } = setup();
    s.setSelection([a.id]);
    const [id] = e.addNodes('add', [rect('N', 100)]);
    expect(order()).toEqual([a.id, id, b.id]);
    expect(s.doc.nodes[id].clipped).toBeFalsy();
  });

  it('Draw Behind puts it below the selected object, or at the bottom with nothing selected', () => {
    const { e, s, a, b, order } = setup();
    e.store.set({ drawMode: 'behind' });
    s.setSelection([b.id]);
    const [id] = e.addNodes('add', [rect('N', 100)]);
    expect(order()).toEqual([a.id, id, b.id]);
    // with nothing selected the reference is the last active object (here the one just drawn)
    s.setSelection([]);
    const [id2] = e.addNodes('add', [rect('M', 150)]);
    expect(order()).toEqual([a.id, id2, id, b.id]);
    // with nothing to refer to at all, it goes to the very bottom
    s.setSelection([]);
    s.activeLayer = null;
    const [id3] = e.addNodes('add', [rect('L', 200)]);
    expect((s.doc.nodes[s.doc.rootId] as GroupNode).children[0]).toBe(id3);
  });

  it('Draw Inside puts it above the selected object, clipped to it; one undo step removes it', () => {
    const { e, s, a, b, order } = setup();
    e.store.set({ drawMode: 'inside' });
    s.setSelection([a.id]);
    expect(canDrawInside(s)).toBe(true);
    const [id] = e.addNodes('add', [rect('N', 10)]);
    expect(order()).toEqual([a.id, id, b.id]);
    expect(s.doc.nodes[id].clipped).toBe(true);
    s.undo();
    expect(s.doc.nodes[id]).toBeUndefined();
    expect(order()).toEqual([a.id, b.id]);
  });

  it('Draw Inside needs exactly one unlocked, non-group object; otherwise it draws normally', () => {
    const { e, s, a, b, order } = setup();
    e.store.set({ drawMode: 'inside' });
    s.setSelection([a.id, b.id]);
    expect(canDrawInside(s)).toBe(false);
    s.setSelection([]);
    expect(canDrawInside(s)).toBe(false);
    // a group cannot hold the clip
    let d = s.doc;
    const g = createGroup('G');
    d = insertNode(d, g);
    s.execute('group', () => d);
    s.setSelection([g.id]);
    expect(canDrawInside(s)).toBe(false);
    // a locked object cannot either
    s.execute('lock', (doc) => ({ ...doc, nodes: { ...doc.nodes, [a.id]: { ...doc.nodes[a.id], locked: true } } }));
    s.setSelection([a.id]);
    expect(canDrawInside(s)).toBe(false);
    s.setSelection([b.id]);
    const [id] = e.addNodes('add', [rect('N', 10)]);
    expect(s.doc.nodes[id].clipped).toBe(true);
    expect(order().indexOf(id)).toBe(order().indexOf(b.id) + 1);
  });

  it('Shift+D cycles Normal → Behind → Inside (Inside only when it can apply)', () => {
    const { e, s, a } = setup();
    expect(e.state.drawMode).toBe('normal');
    s.setSelection([]);
    runCommand(e, 'object.drawModeNext');
    expect(e.state.drawMode).toBe('behind');
    runCommand(e, 'object.drawModeNext');
    expect(e.state.drawMode).toBe('normal');
    s.setSelection([a.id]);
    runCommand(e, 'object.drawModeNext');
    runCommand(e, 'object.drawModeNext');
    expect(e.state.drawMode).toBe('inside');
    runCommand(e, 'object.drawModeNext');
    expect(e.state.drawMode).toBe('normal');
  });
});

describe('Scale Corners preference', () => {
  const doc = () => {
    const r = rect('R', 0, 10);
    const d = insertNode(createDocument({ width: 400, height: 300 }), r);
    return { d, id: r.id };
  };

  it('on (default): corner radii grow with the rectangle', () => {
    const { d, id } = doc();
    const out = transformWorld(d, d, new Map([[id, worldMatrix(d, id)]]), scaling(2), true);
    const n = out.nodes[id] as PathNode;
    expect(n.shape?.kind === 'rect' && n.shape.radius).toBe(10);
    expect(n.transform[0]).toBeCloseTo(2);
  });

  it('off: radii keep their size on the page; the outline is rebuilt from the new radii', () => {
    const { d, id } = doc();
    const out = transformWorld(d, d, new Map([[id, worldMatrix(d, id)]]), scaling(2), true, false);
    const n = out.nodes[id] as PathNode;
    if (n.shape?.kind !== 'rect') throw new Error('not a live rectangle');
    // local radius 5 under a ×2 transform = 10 on the page, as before
    expect(n.shape.radius).toBeCloseTo(5);
    expect(n.geometry).toEqual(shapeToGeometry(n.shape));
    // shrinking: ×0.5 → local radius 20, still 10 on the page
    const small = transformWorld(d, d, new Map([[id, worldMatrix(d, id)]]), scaling(0.5), true, false).nodes[id] as PathNode;
    expect(small.shape?.kind === 'rect' && small.shape.radius).toBeCloseTo(20);
  });

  it('off: Properties W/H keeps the radius on the page; on: it scales', () => {
    for (const keep of [true, false]) {
      const e = new EditorEngine();
      const r = rect('R', 0, 10);
      const s = e.openDocument(insertNode(createDocument({ width: 400, height: 300 }), r), new RenderResources(monoMeasurer));
      e.store.set({ view: { ...e.state.view, scaleCorners: !keep } });
      s.setSelection([r.id]);
      setFrame(e, { width: 80, height: 80 });
      const n = s.doc.nodes[r.id] as PathNode;
      if (n.shape?.kind !== 'rect') throw new Error('not a live rectangle');
      const k = Math.hypot(n.transform[0], n.transform[1]) * n.shape.width;
      expect(k).toBeCloseTo(80);
      const onPage = n.shape.radius * Math.hypot(n.transform[0], n.transform[1]);
      expect(onPage).toBeCloseTo(keep ? 10 : 20);
    }
  });
});
