// @vitest-environment happy-dom
/**
 * Tints of global swatches (takeover §9.6, format v19): a linked paint at
 * 0–100 % of its swatch, mixed with white; a slider drag is one undo step;
 * a new swatch colour keeps every paint's tint; unlinking and deleting keep
 * the colour drawn; a hand-picked colour ends the link; the schema checks the
 * range and v18 files migrate unchanged.
 */
import { describe, expect, it } from 'vitest';
import { EditorEngine } from '../../src/app/engine';
import { RenderResources } from '../../src/engine/render/resources';
import { monoMeasurer } from '../../src/engine/text/layout';
import { createDocument, createShape, makeFill, makeStroke, solid, rgba } from '../../src/core/document/factory';
import { insertNode } from '../../src/core/document/tree';
import { addSwatch, applySwatch, deleteSwatch, keepLinkIfSameColor, linkedTint, setSwatchTint, tintedColor, updateSwatch } from '../../src/app/ops/swatches';
import { readPackage, writePackage } from '../../src/core/serialization/format';
import { checkDocumentSchema } from '../../src/core/serialization/schema';
import { migrate } from '../../src/core/serialization/migrations';
import { FORMAT_VERSION, type PathNode } from '../../src/core/document/types';

const BRAND = rgba(0, 100, 200);

function scene() {
  let doc = createDocument({ width: 300, height: 200 });
  const ids: string[] = [];
  for (let i = 0; i < 3; i++) {
    const r = createShape({ kind: 'rect', x: i * 60, y: 0, width: 50, height: 50, radius: 0 }, { fills: [makeFill(solid(rgba(128, 128, 128)))], strokes: [makeStroke(solid(rgba(0, 0, 0)), 2)] });
    doc = insertNode(doc, r);
    ids.push(r.id);
  }
  const e = new EditorEngine();
  const s = e.openDocument(doc, new RenderResources(monoMeasurer));
  const fill = (id: string) => (s.doc.nodes[id] as PathNode).fills[0].paint;
  const stroke = (id: string) => (s.doc.nodes[id] as PathNode).strokes[0].paint;
  return { e, s, ids, fill, stroke };
}

describe('swatch tints', () => {
  it('a tint mixes each channel with white; 100 % is the colour, 0 % is white; alpha stays', () => {
    expect(tintedColor(BRAND, undefined)).toEqual(BRAND);
    expect(tintedColor(BRAND, 100)).toEqual(BRAND);
    expect(tintedColor(BRAND, 0)).toEqual(rgba(255, 255, 255));
    expect(tintedColor(BRAND, 50)).toEqual(rgba(128, 178, 228));
    expect(tintedColor({ r: 0, g: 0, b: 0, a: 0.5 }, 40)).toEqual({ r: 153, g: 153, b: 153, a: 0.5 });
    expect(tintedColor(BRAND, 140)).toEqual(BRAND);
  });

  it('the slider tints the selected linked fills (each its own swatch), one undo step per drag; unlinked paths are left alone', () => {
    const { e, s, ids, fill, stroke } = scene();
    const a = addSwatch(e, BRAND, { name: 'Brand', global: true });
    const b = addSwatch(e, rgba(200, 0, 0), { name: 'Red', global: true });
    s.setSelection([ids[0]]);
    applySwatch(e, a, 'fill');
    s.setSelection([ids[1]]);
    applySwatch(e, b, 'fill');
    s.setSelection(ids);
    expect(linkedTint(s.doc, ids[0], 'fill')).toMatchObject({ swatch: { id: a }, tint: 100 });
    expect(linkedTint(s.doc, ids[2], 'fill')).toBeNull();
    expect(linkedTint(s.doc, ids[0], 'stroke')).toBeNull();
    const n0 = s.history.entries().past.length;
    // a drag: 80, 60, 50
    for (const v of [80, 60, 50]) expect(setSwatchTint(e, 'fill', v)).toEqual([ids[0], ids[1]]);
    expect(s.history.entries().past.length).toBe(n0 + 1);
    expect(fill(ids[0])).toEqual({ type: 'solid', color: rgba(128, 178, 228), swatchId: a, tint: 50 });
    expect(fill(ids[1])).toEqual({ type: 'solid', color: rgba(228, 128, 128), swatchId: b, tint: 50 });
    expect(fill(ids[2])).toEqual(solid(rgba(128, 128, 128)));
    expect(e.state.fill).toEqual(rgba(128, 178, 228));
    // nothing to tint for the strokes
    expect(setSwatchTint(e, 'stroke', 30)).toEqual([]);
    // the same drag back to 100 %: no tint stored; one undo puts back the start
    setSwatchTint(e, 'fill', 100);
    expect(fill(ids[0])).toEqual({ type: 'solid', color: BRAND, swatchId: a });
    expect(s.history.entries().past.length).toBe(n0 + 1);
    setSwatchTint(e, 'fill', 50);
    s.undo();
    expect(fill(ids[0])).toEqual({ type: 'solid', color: BRAND, swatchId: a });
    expect(stroke(ids[0])).toEqual(solid(rgba(0, 0, 0)));
  });

  it('a new swatch colour keeps each tint; unlinking and deleting keep the colour drawn; a hand-picked colour ends the link', () => {
    const { e, s, ids, fill, stroke } = scene();
    const a = addSwatch(e, BRAND, { name: 'Brand', global: true });
    s.setSelection([ids[0], ids[1]]);
    applySwatch(e, a, 'fill');
    applySwatch(e, a, 'stroke');
    s.setSelection([ids[0]]);
    setSwatchTint(e, 'fill', 20);
    setSwatchTint(e, 'stroke', 60);
    updateSwatch(e, a, { color: rgba(250, 0, 0) });
    expect(fill(ids[0])).toEqual({ type: 'solid', color: rgba(254, 204, 204), swatchId: a, tint: 20 });
    expect(stroke(ids[0])).toEqual({ type: 'solid', color: rgba(252, 102, 102), swatchId: a, tint: 60 });
    expect(fill(ids[1])).toEqual({ type: 'solid', color: rgba(250, 0, 0), swatchId: a });
    // the link survives storing the same tinted colour, not another one
    expect(keepLinkIfSameColor(s.doc, fill(ids[0]))).toBe(fill(ids[0]));
    expect(keepLinkIfSameColor(s.doc, { type: 'solid', color: rgba(254, 204, 205), swatchId: a, tint: 20 })).toEqual({ type: 'solid', color: rgba(254, 204, 205) });
    // global off: plain colours as drawn
    updateSwatch(e, a, { global: false });
    expect(fill(ids[0])).toEqual({ type: 'solid', color: rgba(254, 204, 204) });
    s.undo();
    deleteSwatch(e, a);
    expect(stroke(ids[0])).toEqual({ type: 'solid', color: rgba(252, 102, 102) });
  });

  it('format v19: the schema checks the tint range; a file keeps its tints; v18 files migrate unchanged', async () => {
    const { e, s, ids } = scene();
    const a = addSwatch(e, BRAND, { name: 'Brand', global: true });
    s.setSelection([ids[0]]);
    applySwatch(e, a, 'fill');
    setSwatchTint(e, 'fill', 35.25);
    expect(FORMAT_VERSION).toBeGreaterThanOrEqual(19);
    expect(checkDocumentSchema(s.doc)).toEqual([]);
    const bad = { ...s.doc, nodes: { ...s.doc.nodes, [ids[0]]: { ...s.doc.nodes[ids[0]], fills: [{ ...(s.doc.nodes[ids[0]] as PathNode).fills[0], paint: { type: 'solid', color: BRAND, swatchId: a, tint: 140 } }] } } };
    expect(checkDocumentSchema(bad).join(' ')).toMatch(/tint/);
    const back = await readPackage(await writePackage({ doc: s.doc, rasters: () => undefined, assets: () => undefined, appVersion: 'test' }));
    expect((back.doc.nodes[ids[0]] as PathNode).fills[0].paint).toEqual({ type: 'solid', color: tintedColor(BRAND, 35.3), swatchId: a, tint: 35.3 });
    const v18 = { ...JSON.parse(JSON.stringify(s.doc)), formatVersion: 18 };
    const m = migrate(v18, 18);
    expect(m.applied).toContain(18);
    expect(m.doc).toMatchObject({ formatVersion: FORMAT_VERSION, nodes: v18.nodes });
  });
});
