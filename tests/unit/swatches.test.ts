// @vitest-environment happy-dom
/** Global swatches (takeover §9.6): linked paints follow colour edits in one undo step; unlinking; format v7. */
import { describe, expect, it } from 'vitest';
import { EditorEngine } from '../../src/app/engine';
import { RenderResources } from '../../src/engine/render/resources';
import { monoMeasurer } from '../../src/engine/text/layout';
import { createDocument, createShape, makeFill, solid, rgba } from '../../src/core/document/factory';
import { insertNode } from '../../src/core/document/tree';
import { addSwatch, applySwatch, deleteSwatch, keepLinkIfSameColor, selectSwatchUsers, swatchUsers, updateSwatch } from '../../src/app/ops/swatches';
import { setFillPaint } from '../../src/app/ops/vector';
import { createSymbol } from '../../src/app/ops/symbols';
import { readPackage, writePackage } from '../../src/core/serialization/format';
import { checkDocumentSchema } from '../../src/core/serialization/schema';
import { migrate } from '../../src/core/serialization/migrations';
import { FORMAT_VERSION, type PathNode } from '../../src/core/document/types';

const RED = rgba(220, 30, 40), BLUE = rgba(20, 60, 230), GREEN = rgba(10, 170, 80);

function scene() {
  let doc = createDocument({ width: 300, height: 200 });
  const ids: string[] = [];
  for (let i = 0; i < 3; i++) {
    const r = createShape({ kind: 'rect', x: i * 60, y: 0, width: 50, height: 50, radius: 0 }, { fills: [makeFill(solid(rgba(128, 128, 128)))], strokes: [] });
    doc = insertNode(doc, r);
    ids.push(r.id);
  }
  const e = new EditorEngine();
  const s = e.openDocument(doc, new RenderResources(monoMeasurer));
  const node = (id: string) => s.doc.nodes[id] as PathNode;
  return { e, s, ids, node };
}

describe('global swatches', () => {
  it('a global swatch applied to fills and strokes recolours all of them when edited, in one undo step', () => {
    const { e, s, ids, node } = scene();
    const g = addSwatch(e, RED, { name: '品牌紅 Brand', global: true });
    expect(s.doc.swatches.at(-1)).toMatchObject({ id: g, name: '品牌紅 Brand', global: true });
    s.setSelection([ids[0], ids[1]]);
    applySwatch(e, g, 'fill');
    s.setSelection([ids[2]]);
    applySwatch(e, g, 'stroke'); // no stroke yet: a 1 px stroke is added
    expect(node(ids[2]).strokes).toHaveLength(1);
    expect(node(ids[2]).strokes[0]).toMatchObject({ width: 1, paint: { type: 'solid', color: RED, swatchId: g } });
    expect(node(ids[0]).fills[0].paint).toEqual({ type: 'solid', color: RED, swatchId: g });
    expect(swatchUsers(s.doc, g).sort()).toEqual(ids.slice().sort());
    const past = s.history.entries().past.length;
    updateSwatch(e, g, { color: BLUE });
    updateSwatch(e, g, { color: GREEN }); // a drag in the colour picker: still one step
    expect(s.history.entries().past.length).toBe(past + 1);
    expect(node(ids[0]).fills[0].paint).toEqual({ type: 'solid', color: GREEN, swatchId: g });
    expect(node(ids[1]).fills[0].paint).toMatchObject({ color: GREEN });
    expect(node(ids[2]).strokes[0].paint).toMatchObject({ color: GREEN });
    // the unlinked third fill is not touched
    expect(node(ids[2]).fills[0].paint).toMatchObject({ color: rgba(128, 128, 128) });
    s.undo();
    expect(node(ids[0]).fills[0].paint).toMatchObject({ color: RED });
    expect(s.doc.swatches.find((x) => x.id === g)!.color).toEqual(RED);
    // renaming is its own step and does not touch the objects
    const before = node(ids[0]);
    updateSwatch(e, g, { name: '  ' }); // empty: ignored
    expect(s.history.entries().past.length).toBe(past);
    updateSwatch(e, g, { name: 'Brand red' });
    expect(node(ids[0])).toBe(before);
  });

  it('a non-global swatch only paints: later edits do not reach the objects', () => {
    const { e, s, ids, node } = scene();
    const p = addSwatch(e, RED);
    s.setSelection([ids[0]]);
    applySwatch(e, p, 'fill');
    expect(node(ids[0]).fills[0].paint).toEqual({ type: 'solid', color: RED });
    updateSwatch(e, p, { color: BLUE });
    expect(node(ids[0]).fills[0].paint).toEqual({ type: 'solid', color: RED });
  });

  it('turning global off and deleting the swatch unlink the objects, which keep their colour', () => {
    const { e, s, ids, node } = scene();
    const g = addSwatch(e, RED, { global: true });
    s.setSelection(ids);
    applySwatch(e, g, 'fill');
    updateSwatch(e, g, { global: false });
    expect(node(ids[0]).fills[0].paint).toEqual({ type: 'solid', color: RED });
    updateSwatch(e, g, { color: BLUE });
    expect(node(ids[0]).fills[0].paint).toEqual({ type: 'solid', color: RED });
    s.undo();
    s.undo();
    expect(node(ids[0]).fills[0].paint).toMatchObject({ swatchId: g });
    deleteSwatch(e, g);
    expect(s.doc.swatches.some((x) => x.id === g)).toBe(false);
    expect(node(ids[1]).fills[0].paint).toEqual({ type: 'solid', color: RED });
    s.undo();
    expect(node(ids[1]).fills[0].paint).toMatchObject({ swatchId: g });
    expect(() => deleteSwatch(e, 'nope')).toThrow('error.noSwatch');
  });

  it('a colour picked by hand ends the link; Select Users selects the linked objects; symbol definitions follow too', () => {
    const { e, s, ids, node } = scene();
    const g = addSwatch(e, RED, { global: true });
    s.setSelection(ids);
    applySwatch(e, g, 'fill');
    s.setSelection([ids[1]]);
    setFillPaint(e, keepLinkIfSameColor(s.doc, { type: 'solid', color: BLUE, swatchId: g }));
    expect(node(ids[1]).fills[0].paint).toEqual({ type: 'solid', color: BLUE });
    expect(keepLinkIfSameColor(s.doc, { type: 'solid', color: RED, swatchId: g })).toEqual({ type: 'solid', color: RED, swatchId: g });
    expect(selectSwatchUsers(e, g).sort()).toEqual([ids[0], ids[2]].sort());
    expect(s.selection.slice().sort()).toEqual([ids[0], ids[2]].sort());
    // a symbol made from a linked object: its definition follows the swatch as well
    s.setSelection([ids[0]]);
    const symId = createSymbol(e);
    void symId;
    updateSwatch(e, g, { color: GREEN });
    const defs = Object.values(s.doc.symbols);
    const inDef = defs.flatMap((d) => Object.values(d.nodes)).filter((n): n is PathNode => n.type === 'path');
    expect(inDef.length).toBeGreaterThan(0);
    expect(inDef.every((n) => n.fills[0].paint.type === 'solid' && n.fills[0].paint.color.g === GREEN.g)).toBe(true);
  });

  it('format v7: swatches and links round-trip; the schema checks them; v6 files migrate', async () => {
    const { e, s, ids } = scene();
    const g = addSwatch(e, RED, { global: true, name: 'G' });
    s.setSelection([ids[0]]);
    applySwatch(e, g, 'fill');
    expect(FORMAT_VERSION).toBeGreaterThanOrEqual(7);
    expect(checkDocumentSchema(s.doc)).toEqual([]);
    const loaded = await readPackage(await writePackage({ doc: s.doc, rasters: () => undefined, assets: () => undefined, appVersion: 'test' }));
    expect(loaded.doc.swatches).toEqual(s.doc.swatches);
    expect(loaded.doc.nodes[ids[0]]).toEqual(s.doc.nodes[ids[0]]);
    expect(checkDocumentSchema({ ...s.doc, swatches: [{ id: 'x', name: 'x', color: RED, global: 'yes' }] }).length).toBeGreaterThan(0);
    const v6 = { ...createDocument({ width: 10, height: 10 }), formatVersion: 6 } as Record<string, unknown>;
    expect(migrate(v6, 6).applied[0]).toBe(6);
  });
});
