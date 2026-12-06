// @vitest-environment happy-dom
/** Vector effects on paths in the document: undo, drawn outline, bounds, hit test, export, Expand Appearance, file format v6. */
import { describe, expect, it } from 'vitest';
import { unzlibSync, unzipSync, zipSync, strToU8, strFromU8 } from 'fflate';
import { EditorEngine } from '../../src/app/engine';
import { RenderResources } from '../../src/engine/render/resources';
import { monoMeasurer } from '../../src/engine/text/layout';
import { createDocument, createShape, makeFill, solid, rgba } from '../../src/core/document/factory';
import { insertNode } from '../../src/core/document/tree';
import { compose, scaling, translate } from '../../src/core/geometry/matrix';
import { getSegment, segmentCount, signedArea, transformGeometry, type PathGeometry } from '../../src/core/geometry/path';
import { flattenCubic } from '../../src/core/geometry/bezier';
import { addPathEffect, updatePathEffect, movePathEffect, expandAppearance } from '../../src/app/ops/pathEffects';
import { displayGeometry } from '../../src/core/document/pathEffects';
import { worldBounds } from '../../src/engine/render/bounds';
import { hitNode } from '../../src/tools/common';
import { exportSvg } from '../../src/engine/render/svgExport';
import { exportPdf } from '../../src/features/pdfExport';
import { RasterStore } from '../../src/engine/raster/surface';
import { readPackage, writePackage } from '../../src/core/serialization/format';
import { checkDocumentSchema } from '../../src/core/serialization/schema';
import { migrate } from '../../src/core/serialization/migrations';
import { FORMAT_VERSION, type PathNode } from '../../src/core/document/types';

function scene(transform = translate(50, 50)) {
  let doc = createDocument({ width: 300, height: 200 });
  const sq = createShape({ kind: 'rect', x: 0, y: 0, width: 100, height: 100, radius: 0 }, { fills: [makeFill(solid(rgba(0, 0, 255)))] });
  sq.transform = transform;
  doc = insertNode(doc, sq);
  const e = new EditorEngine();
  const s = e.openDocument(doc, new RenderResources(monoMeasurer));
  s.setSelection([sq.id]);
  const node = () => s.doc.nodes[sq.id] as PathNode;
  return { e, s, id: sq.id, node };
}
function area(g: PathGeometry): number {
  let a = 0;
  for (const sp of g.subpaths) {
    const pts: Array<{ x: number; y: number }> = [];
    for (let i = 0; i < segmentCount(sp); i++) for (const p of flattenCubic(getSegment(sp, i), 0.01, [], i === 0)) pts.push(p);
    a += signedArea(pts);
  }
  return Math.abs(a);
}

describe('vector effects in the document', () => {
  it('adding, editing (coalesced), reordering and removing are undo steps; the anchors are not changed', () => {
    const { e, s, id, node } = scene();
    const before = node().geometry;
    const past = s.history.entries().past.length;
    const [fx] = addPathEffect(e, 'roundCorners');
    expect(s.history.entries().past.length).toBe(past + 1);
    expect(node().pathEffects).toMatchObject([{ id: fx, type: 'roundCorners', radius: 10, enabled: true }]);
    expect(node().geometry).toBe(before);
    expect(node().shape).not.toBeNull(); // still a live rectangle
    updatePathEffect(e, id, fx, { radius: 20 });
    updatePathEffect(e, id, fx, { radius: 25 });
    expect(s.history.entries().past.length).toBe(past + 2);
    // switching it off and on again are steps of their own
    updatePathEffect(e, id, fx, { enabled: false });
    updatePathEffect(e, id, fx, { enabled: true });
    expect(s.history.entries().past.length).toBe(past + 4);
    s.undo();
    expect(node().pathEffects![0]).toMatchObject({ enabled: false, radius: 25 });
    s.redo();
    const [z] = addPathEffect(e, 'zigZag');
    movePathEffect(e, id, z, -1);
    expect(node().pathEffects!.map((x) => x.type)).toEqual(['zigZag', 'roundCorners']);
    updatePathEffect(e, id, z, null);
    updatePathEffect(e, id, fx, null);
    expect(node().pathEffects).toBeUndefined();
    expect(() => updatePathEffect(e, id, fx, { enabled: false })).toThrow('error.noVectorEffect');
    s.undo();
    expect(node().pathEffects).toHaveLength(1);
    // nothing selected that is a path
    s.setSelection([]);
    expect(() => addPathEffect(e, 'roughen')).toThrow('error.needPath');
  });

  it('edits of one value in a row merge (a slider drag); another value is a new undo step', () => {
    const { e, s, id, node } = scene();
    const [fx] = addPathEffect(e, 'transform');
    const past = s.history.entries().past.length;
    updatePathEffect(e, id, fx, { moveX: 10 });
    updatePathEffect(e, id, fx, { moveX: 40 });
    expect(s.history.entries().past.length).toBe(past + 1);
    updatePathEffect(e, id, fx, { copies: 2 });
    expect(s.history.entries().past.length).toBe(past + 2);
    s.undo();
    expect(node().pathEffects![0]).toMatchObject({ moveX: 40, copies: 0 });
  });

  it('effect sizes are in the parent units: a 50-unit square scaled 2× gets corners of the given radius, not twice it', () => {
    let doc = createDocument({ width: 300, height: 200 });
    const q = createShape({ kind: 'rect', x: 0, y: 0, width: 50, height: 50, radius: 0 }, { fills: [makeFill(solid(rgba(0, 0, 0)))] });
    q.transform = compose(translate(50, 50), scaling(2, 2)); // 100 × 100 on the page
    doc = insertNode(doc, q);
    const e = new EditorEngine();
    const s = e.openDocument(doc, new RenderResources(monoMeasurer));
    s.setSelection([q.id]);
    const node = () => s.doc.nodes[q.id] as PathNode;
    addPathEffect(e, 'roundCorners', { type: 'roundCorners', radius: 10 });
    const world = transformGeometry(displayGeometry(node()), node().transform);
    expect(area(world)).toBeCloseTo(10000 - (4 - Math.PI) * 100, 0);
    // moving the object does not recompute the effect
    const g1 = displayGeometry(node());
    expect(displayGeometry({ ...node(), transform: compose(translate(-500, 20), scaling(2, 2)) })).toBe(g1);
    // scaling it again does
    expect(displayGeometry({ ...node(), transform: scaling(3, 3) })).not.toBe(g1);
  });

  it('the drawn outline is what bounds (with paint), hit testing and SVG / PDF export use', async () => {
    const { e, s, id, node } = scene();
    const geomBounds = worldBounds(s.doc, id, monoMeasurer, false)!;
    addPathEffect(e, 'zigZag', { type: 'zigZag', size: 10, ridges: 3, smooth: false });
    // geometric bounds (selection box) stay on the anchors; the visual bounds include the ridges
    expect(worldBounds(s.doc, id, monoMeasurer, false)).toEqual(geomBounds);
    const vb = worldBounds(s.doc, id, monoMeasurer, true)!;
    expect(vb.x).toBeLessThan(geomBounds.x - 9);
    expect(vb.width).toBeGreaterThan(geomBounds.width + 18);
    // a ridge tip outside the square is hit; the original top side between two ridges is not filled any more
    const g = transformGeometry(displayGeometry(node()), node().transform);
    const tip = g.subpaths[0].points.reduce((a, p) => (p.y < a.y ? p : a));
    expect(tip.y).toBeCloseTo(40, 3);
    expect(hitNode(s, node(), { x: tip.x, y: tip.y + 1 }, 0.5)).toBe(true);
    // on the top side the first and last ridges point out and the middle one in: just inside the old edge
    // half way along is now outside the shape, just outside it a quarter of the way along is inside
    expect(hitNode(s, node(), { x: 50 + 50, y: 50 + 0.5 }, 0.1)).toBe(false);
    expect(hitNode(s, node(), { x: 50 + 25, y: 50 - 5 }, 0.1)).toBe(true);
    const svg = (await exportSvg(s.doc, { measurer: monoMeasurer, rasters: new RasterStore(), assetBytes: () => undefined }, { region: { x: 0, y: 0, width: 300, height: 200 }, backgrounds: false, adjustments: 'omit' })).svg;
    const d = /<path d="([^"]+)"/.exec(svg)![1];
    expect(d.match(/L/g)!.length).toBeGreaterThanOrEqual(4 + 4 * 3 - 1);
    const { bytes } = await exportPdf(s, {});
    const text = Buffer.from(bytes).toString('latin1');
    const m = /stream\n([\s\S]*?)\nendstream/.exec(text)!;
    const ops = new TextDecoder().decode(unzlibSync(Uint8Array.from(m[1], (c) => c.charCodeAt(0))));
    expect(ops.match(/ l\n/g)!.length).toBeGreaterThanOrEqual(4 + 4 * 3 - 1);
  });

  it('Expand Appearance makes the drawn outline the anchors, in one undo step', () => {
    const { e, s, id, node } = scene();
    expect(() => expandAppearance(e)).toThrow('error.noVectorEffect');
    addPathEffect(e, 'roundCorners', { type: 'roundCorners', radius: 10 });
    const drawn = displayGeometry(node());
    const past = s.history.entries().past.length;
    expandAppearance(e);
    expect(s.history.entries().past.length).toBe(past + 1);
    expect(node().pathEffects).toBeUndefined();
    expect(node().shape).toBeNull();
    expect(node().geometry).toEqual(drawn);
    expect(node().geometry.subpaths[0].points).toHaveLength(8);
    s.undo();
    expect(node().pathEffects).toHaveLength(1);
    expect(node().shape).not.toBeNull();
    void id;
  });

  it('format v6: vector effects round-trip through a package; the schema rejects unknown ones; v5 files migrate', async () => {
    const { e, s, node } = scene();
    addPathEffect(e, 'roughen', { type: 'roughen', size: 3, detail: 20, smooth: true, seed: 12345 });
    addPathEffect(e, 'puckerBloat', { type: 'puckerBloat', amount: -40 });
    expect(FORMAT_VERSION).toBeGreaterThanOrEqual(6);
    expect(checkDocumentSchema(s.doc)).toEqual([]);
    const bytes = await writePackage({ doc: s.doc, rasters: () => undefined, assets: () => undefined, appVersion: 'test' });
    const loaded = await readPackage(bytes);
    expect(loaded.doc.nodes[node().id]).toEqual(node());
    expect(displayGeometry(loaded.doc.nodes[node().id] as PathNode)).toEqual(displayGeometry(node()));
    // an unknown vector effect is refused, not dropped
    const files = unzipSync(bytes);
    const raw = JSON.parse(strFromU8(files['document.json']));
    raw.nodes[node().id].pathEffects[0].type = 'warp';
    files['document.json'] = strToU8(JSON.stringify(raw));
    await expect(readPackage(zipSync(files))).rejects.toMatchObject({ code: expect.stringMatching(/corrupt|invalid/) });
    const v5 = { ...createDocument({ width: 10, height: 10 }), formatVersion: 5 } as Record<string, unknown>;
    expect(migrate(v5, 5).applied[0]).toBe(5);
  });
});
