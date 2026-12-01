// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { EditorEngine } from '../../src/app/engine';
import { RenderResources } from '../../src/engine/render/resources';
import { monoMeasurer } from '../../src/engine/text/layout';
import { createDocument, createShape, createRaster, makeFill, solid, rgba } from '../../src/core/document/factory';
import { insertNode, validateDocument } from '../../src/core/document/tree';
import { createSymbol, placeSymbol, redefineSymbol, breakSymbolLink, deleteSymbol } from '../../src/app/ops/symbols';
import { worldBounds } from '../../src/engine/render/bounds';
import { checkDocumentSchema } from '../../src/core/serialization/schema';
import { readPackage, writePackage } from '../../src/core/serialization/format';
import { migrate } from '../../src/core/serialization/migrations';
import { FORMAT_VERSION } from '../../src/core/document/types';
import { exportSvg } from '../../src/engine/render/svgExport';
import { hitTest } from '../../src/tools/common';
import { Surface } from '../../src/engine/raster/surface';
import type { FormativeDocument } from '../../src/core/document/types';

function setup() {
  const a = createShape({ kind: 'rect', x: 20, y: 30, width: 40, height: 20, radius: 0 }, { name: 'A', fills: [makeFill(solid(rgba(255, 0, 0)))], strokes: [] });
  const b = createShape({ kind: 'ellipse', cx: 80, cy: 40, rx: 10, ry: 10 }, { name: 'B', fills: [makeFill(solid(rgba(0, 0, 255)))], strokes: [] });
  const e = new EditorEngine();
  const s = e.openDocument(insertNode(insertNode(createDocument({ width: 400, height: 300 }), a), b), new RenderResources(monoMeasurer));
  return { e, s, a, b };
}
const box = (s: ReturnType<typeof setup>['s'], id: string) => {
  const r = worldBounds(s.doc, id, monoMeasurer, false)!;
  return [r.x, r.y, r.width, r.height].map((v) => Math.round(v * 1000) / 1000);
};
const ok = (d: FormativeDocument) => {
  expect(validateDocument(d)).toEqual([]);
  expect(checkDocumentSchema(d)).toEqual([]);
};

describe('symbols (VEC-23)', () => {
  it('create: the selection becomes one instance at the same place; undo restores it', () => {
    const { e, s, a, b } = setup();
    e.select([a.id, b.id]);
    const before = [box(s, a.id), box(s, b.id)];
    const inst = createSymbol(e, 'Logo');
    ok(s.doc);
    expect(Object.values(s.doc.symbols)).toHaveLength(1);
    expect(s.doc.nodes[a.id]).toBeUndefined();
    expect(s.doc.nodes[inst].type).toBe('symbol');
    expect(box(s, inst)).toEqual([20, 30, 70, 20]); // union of A (20..60) and B (70..90 × 30..50)
    s.undo();
    expect([box(s, a.id), box(s, b.id)]).toEqual(before);
    expect(Object.keys(s.doc.symbols)).toHaveLength(0);
  });

  it('place more instances; redefining the symbol updates every instance; break link and delete keep the artwork', () => {
    const { e, s, a, b } = setup();
    e.select([a.id, b.id]);
    const i1 = createSymbol(e, 'Logo');
    const symId = (s.doc.nodes[i1] as unknown as { symbolId: string }).symbolId;
    const i2 = placeSymbol(e, symId);
    s.execute('move', (d) => ({ ...d, nodes: { ...d.nodes, [i2]: { ...d.nodes[i2], transform: [2, 0, 0, 2, 100, 150] } } }));
    expect(box(s, i2)).toEqual([100, 150, 140, 40]); // twice the size
    // redefine with a single 10×10 square
    const sq = createShape({ kind: 'rect', x: 300, y: 200, width: 10, height: 10, radius: 0 }, { fills: [makeFill(solid(rgba(0, 0, 0)))], strokes: [] });
    s.execute('add', (d) => insertNode(d, sq));
    e.select([sq.id]);
    const i3 = redefineSymbol(e, symId);
    ok(s.doc);
    expect(box(s, i1)).toEqual([20, 30, 10, 10]);
    expect(box(s, i2)).toEqual([100, 150, 20, 20]);
    expect(box(s, i3)).toEqual([300, 200, 10, 10]);
    // redefine is one undo step: undo brings the old content back in every instance, redo re-applies it
    s.undo();
    expect(box(s, i1)).toEqual([20, 30, 70, 20]);
    expect(box(s, i2)).toEqual([100, 150, 140, 40]);
    s.redo();
    expect(box(s, i1)).toEqual([20, 30, 10, 10]);
    // break the link of one instance: it becomes an independent group; the others stay linked
    e.select([i2]);
    const [g] = breakSymbolLink(e);
    ok(s.doc);
    expect(s.doc.nodes[g].type).toBe('group');
    expect(box(s, g)).toEqual([100, 150, 20, 20]);
    expect(s.doc.nodes[i1].type).toBe('symbol');
    // delete the symbol: remaining instances become groups, nothing disappears
    deleteSymbol(e, symId);
    ok(s.doc);
    expect(Object.keys(s.doc.symbols)).toHaveLength(0);
    expect(Object.values(s.doc.nodes).filter((n) => n.type === 'symbol')).toHaveLength(0);
    expect(Object.values(s.doc.nodes).filter((n) => n.type === 'path')).toHaveLength(3);
  });

  it('instances are hit-tested on their content and export to SVG as ordinary objects', async () => {
    const { e, s, a, b } = setup();
    e.select([a.id, b.id]);
    const inst = createSymbol(e);
    expect(hitTest(s, { x: 30, y: 40 })).toBe(inst); // inside A
    expect(hitTest(s, { x: 65, y: 70 })).toBeNull(); // away from the symbol's content
    const r = await exportSvg(s.doc, { measurer: monoMeasurer, rasters: s.res.rasters, assetBytes: () => undefined }, { region: { x: 0, y: 0, width: 400, height: 300 }, backgrounds: true, adjustments: 'omit' });
    expect(r.svg.match(/<path /g)?.length).toBe(2);
    expect(r.svg).toContain('rgb(255,0,0)');
  });

  it('saves and reopens with the definition, including pixels inside it', async () => {
    const { e, s, a } = setup();
    const surf = new Surface(8, 8);
    surf.fromBuffer({ width: 8, height: 8, channels: 4, data: new Uint8ClampedArray(8 * 8 * 4).fill(200) });
    s.res.rasters.set('rx', surf);
    const r = createRaster('rx', 8, 8, { transform: [1, 0, 0, 1, 5, 5] });
    s.execute('add', (d) => insertNode({ ...d, rasters: { ...d.rasters, rx: { id: 'rx', width: 8, height: 8, channels: 4 } } }, r));
    e.select([a.id, r.id]);
    createSymbol(e);
    ok(s.doc);
    const bytes = await writePackage({ doc: s.doc, rasters: (id) => s.res.rasters.get(id), assets: () => undefined, appVersion: 'test' });
    const pkg = await readPackage(bytes);
    expect(pkg.doc).toEqual(s.doc);
    expect(pkg.rasters.get('rx')!.getPixel(3, 3)).toEqual([200, 200, 200, 200]);
  });

  it('format v1 documents migrate (v1 → v2 → current) with no symbols', () => {
    const v1 = { ...createDocument({ width: 10, height: 10 }), formatVersion: 1 } as Record<string, unknown>;
    delete v1.symbols;
    const m = migrate(v1, 1);
    expect(m.applied).toEqual(Array.from({ length: FORMAT_VERSION - 1 }, (_, i) => i + 1)); // every step up to the current version
    expect(m.doc.formatVersion).toBe(FORMAT_VERSION);
    expect(m.doc.symbols).toEqual({});
    expect(checkDocumentSchema(m.doc)).toEqual([]);
  });
});
