// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { EditorEngine } from '../../src/app/engine';
import { RenderResources } from '../../src/engine/render/resources';
import { monoMeasurer } from '../../src/engine/text/layout';
import { createDocument, createShape, createPath, makeFill, makeStroke, solid, rgba } from '../../src/core/document/factory';
import { insertNode, updateNode, validateDocument } from '../../src/core/document/tree';
import { makeLive, setLive, expandLive, releaseLive } from '../../src/app/ops/live';
import { ungroupSelection } from '../../src/app/ops/layers';
import { worldBounds, liveViewOf } from '../../src/engine/render/bounds';
import { checkDocumentSchema, checkNodeSchema } from '../../src/core/serialization/schema';
import { readPackage, writePackage } from '../../src/core/serialization/format';
import { migrate } from '../../src/core/serialization/migrations';
import { exportSvg } from '../../src/engine/render/svgExport';
import { hitTest } from '../../src/tools/common';
import { parseSvgPathData } from '../../src/core/geometry/svgPath';
import type { FormativeDocument, GroupNode, PathNode } from '../../src/core/document/types';

const red = makeFill(solid(rgba(255, 0, 0)));
function setup(...shapes: PathNode[]) {
  const e = new EditorEngine();
  let doc = createDocument({ width: 600, height: 400 });
  for (const s of shapes) doc = insertNode(doc, s);
  const s = e.openDocument(doc, new RenderResources(monoMeasurer));
  return { e, s };
}
const square = (x: number, y: number, w = 20) => createShape({ kind: 'rect', x, y, width: w, height: w, radius: 0 }, { fills: [red], strokes: [] });
const box = (doc: FormativeDocument, id: string) => {
  const r = worldBounds(doc, id, monoMeasurer, false)!;
  return [r.x, r.y, r.width, r.height].map((v) => Math.round(v * 1000) / 1000 + 0);
};
const ok = (d: FormativeDocument) => {
  expect(validateDocument(d)).toEqual([]);
  expect(checkDocumentSchema(d)).toEqual([]);
};
const svgPaths = async (doc: FormativeDocument) =>
  (await exportSvg(doc, { measurer: monoMeasurer, rasters: new RenderResources(monoMeasurer).rasters, assetBytes: () => undefined }, { region: { x: 0, y: 0, width: 600, height: 400 }, backgrounds: false, adjustments: 'omit' })).svg.match(/<path /g)?.length ?? 0;

describe('live Repeat (VEC-24)', () => {
  it('grid: copies follow the source, the parameters and undo', async () => {
    const a = square(10, 10);
    const { e, s } = setup(a);
    e.select([a.id]);
    const g = makeLive(e, { kind: 'repeatGrid', cols: 3, rows: 2, gapX: 10, gapY: 5 });
    ok(s.doc);
    expect((s.doc.nodes[g] as GroupNode).children).toEqual([a.id]); // only the source is stored
    expect(box(s.doc, g)).toEqual([10, 10, 80, 45]); // 3×20 + 2×10, 2×20 + 5
    expect(await svgPaths(s.doc)).toBe(6);
    // edit the source: every copy follows (and the tile grows)
    s.execute('grow', (d) => updateNode<PathNode>(d, a.id, { geometry: parseSvgPathData('M10 10H40V40H10Z') }));
    expect(box(s.doc, g)).toEqual([10, 10, 3 * 30 + 20, 2 * 30 + 5]);
    // change the parameters (one undo step per field)
    setLive(e, g, { kind: 'repeatGrid', cols: 4, rows: 1, gapX: 0, gapY: 0 });
    expect(box(s.doc, g)).toEqual([10, 10, 120, 30]);
    s.undo();
    expect(box(s.doc, g)).toEqual([10, 10, 110, 65]);
    s.undo();
    expect(box(s.doc, g)).toEqual([10, 10, 80, 45]);
  });

  it('radial: copies are rotated about a centre below the source; hit-testing finds them', () => {
    const a = square(90, 0);
    const { e, s } = setup(a);
    e.select([a.id]);
    const g = makeLive(e, { kind: 'repeatRadial', count: 4, radius: 90, angle: 360 });
    // centre (100, 100): four squares around it → symmetric bounds
    expect(box(s.doc, g)).toEqual([0, 0, 200, 200]);
    expect(hitTest(s, { x: 195, y: 100 })).toBe(g); // the copy rotated 90°
    expect(hitTest(s, { x: 100, y: 100 })).toBeNull(); // the empty centre
  });

  it('expand → ordinary objects with fresh ids; release → only the sources; ungroup keeps the copies', () => {
    const a = square(10, 10);
    const { e, s } = setup(a);
    e.select([a.id]);
    const g = makeLive(e, { kind: 'repeatGrid', cols: 5, rows: 1, gapX: 0, gapY: 0 });
    const before = box(s.doc, g);
    e.select([g]);
    expandLive(e);
    ok(s.doc);
    const exp = s.doc.nodes[g] as GroupNode;
    expect(exp.live).toBeNull();
    expect(exp.children).toHaveLength(5);
    expect(exp.children.every((c) => !c.includes('~') && s.doc.nodes[c].type === 'path')).toBe(true);
    expect(box(s.doc, g)).toEqual(before);
    s.undo();
    e.select([g]);
    releaseLive(e);
    expect((s.doc.nodes[g] as GroupNode).children).toEqual([a.id]);
    expect(box(s.doc, g)).toEqual([10, 10, 20, 20]);
    s.undo();
    e.select([g]);
    ungroupSelection(e);
    ok(s.doc);
    expect(Object.values(s.doc.nodes).filter((n) => n.type === 'path')).toHaveLength(5);
  });
});

describe('live Blend (VEC-24)', () => {
  it('steps are recomputed from the two paths: shape, colour and count', async () => {
    const a = square(0, 0);
    const b = { ...square(200, 0), fills: [makeFill(solid(rgba(0, 0, 255)))] };
    const { e, s } = setup(a, b);
    e.select([a.id, b.id]);
    const g = makeLive(e, { kind: 'blend', steps: 3 });
    ok(s.doc);
    let v = liveViewOf(s.doc, s.doc.nodes[g] as GroupNode, monoMeasurer)!;
    expect(v.status).toBe('ok');
    expect(v.group.children).toHaveLength(5);
    expect(v.group.children[0]).toBe(a.id);
    expect(v.group.children[4]).toBe(b.id);
    const mid = v.doc.nodes[v.group.children[2]] as PathNode;
    expect(box(v.doc, mid.id)).toEqual([100, 0, 20, 20]); // halfway
    expect(mid.fills[0].paint).toEqual({ type: 'solid', color: { r: 127.5, g: 0, b: 127.5, a: 1 } });
    expect(await svgPaths(s.doc)).toBe(5);
    // recolour the end path: the steps follow
    s.execute('c', (d) => updateNode<PathNode>(d, b.id, { fills: [makeFill(solid(rgba(255, 255, 0)))] }));
    v = liveViewOf(s.doc, s.doc.nodes[g] as GroupNode, monoMeasurer)!;
    expect((v.doc.nodes[v.group.children[2]] as PathNode).fills[0].paint).toEqual({ type: 'solid', color: { r: 255, g: 127.5, b: 0, a: 1 } });
    setLive(e, g, { kind: 'blend', steps: 9 });
    v = liveViewOf(s.doc, s.doc.nodes[g] as GroupNode, monoMeasurer)!;
    expect(v.group.children).toHaveLength(11);
    // turn the end square into a circle (different anchors): still blendable, steps morph between them
    s.execute('circle', (d) => updateNode<PathNode>(d, b.id, { shape: null, geometry: createShape({ kind: 'ellipse', cx: 210, cy: 10, rx: 10, ry: 10 }).geometry }));
    v = liveViewOf(s.doc, s.doc.nodes[g] as GroupNode, monoMeasurer)!;
    expect(v.status).toBe('ok');
    const m = box(v.doc, v.group.children[5]);
    expect(m[0]).toBeGreaterThan(95);
    expect(m[2]).toBeLessThan(20); // rounder (smaller box) than the square, as with the expanded Blend
  });

  it('a group that cannot be blended shows only the originals and says why', () => {
    const a = square(0, 0);
    const b = createPath(parseSvgPathData('M100 0L150 50'), { fills: [], strokes: [makeStroke(solid(rgba(0, 0, 0)), 2)] });
    const { e, s } = setup(a, b);
    e.select([a.id, b.id]);
    expect(() => makeLive(e, { kind: 'blend', steps: 3 })).toThrow('error.blendSubpaths');
    // a document can still contain such a group (e.g. after editing a source)
    const g = makeLive(e, { kind: 'repeatGrid', cols: 2, rows: 1, gapX: 0, gapY: 0 });
    s.execute('x', (d) => ({ ...d, nodes: { ...d.nodes, [g]: { ...(d.nodes[g] as GroupNode), live: { kind: 'blend', steps: 3 } } } }));
    const v = liveViewOf(s.doc, s.doc.nodes[g] as GroupNode, monoMeasurer)!;
    expect(v.status).toBe('blendSubpaths');
    expect(v.group.children).toEqual([a.id, b.id]);
  });
});

describe('live groups in the native format (v3)', () => {
  it('save → load keeps the generator; out-of-range parameters are rejected', async () => {
    const a = square(10, 10);
    const { e, s } = setup(a);
    e.select([a.id]);
    const g = makeLive(e, { kind: 'repeatRadial', count: 12, radius: 80, angle: 270 });
    const bytes = await writePackage({ doc: s.doc, rasters: () => undefined, assets: () => undefined, appVersion: 'test' });
    const pkg = await readPackage(bytes);
    expect(pkg.doc).toEqual(s.doc);
    expect((pkg.doc.nodes[g] as GroupNode).live).toEqual({ kind: 'repeatRadial', count: 12, radius: 80, angle: 270 });
    const grp = s.doc.nodes[g] as GroupNode;
    for (const live of [{ kind: 'repeatGrid', cols: 100, rows: 100, gapX: 0, gapY: 0 }, { kind: 'blend', steps: 0 }, { kind: 'spiral' }, { kind: 'repeatRadial', count: 5, radius: Infinity, angle: 0 }])
      expect(checkNodeSchema({ ...grp, live } as unknown as GroupNode).length).toBeGreaterThan(0);
  });

  it('v2 documents migrate to v3 unchanged', () => {
    const v2 = { ...createDocument({ width: 10, height: 10 }), formatVersion: 2 } as Record<string, unknown>;
    const m = migrate(v2, 2);
    expect(m.applied).toEqual([2]);
    expect({ ...m.doc, formatVersion: 2 }).toEqual(v2);
    expect(m.doc.formatVersion).toBe(3);
  });

  it('a 50 × 50 live grid (2500 copies) builds its view quickly', () => {
    const a = square(0, 0, 4);
    const { e, s } = setup(a);
    e.select([a.id]);
    const g = makeLive(e, { kind: 'repeatGrid', cols: 50, rows: 50, gapX: 1, gapY: 1 });
    const t0 = performance.now();
    const v = liveViewOf(s.doc, s.doc.nodes[g] as GroupNode, monoMeasurer)!;
    const ms = performance.now() - t0;
    expect(v.generated).toBe(2499);
    expect(box(s.doc, g)).toEqual([0, 0, 50 * 4 + 49, 50 * 4 + 49]);
    expect(ms).toBeLessThan(500);
  });
});
