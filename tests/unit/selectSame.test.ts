// @vitest-environment happy-dom
/** Select ▸ Same / Reselect (Illustrator-style) and the Outline view hit test. */
import { describe, expect, it } from 'vitest';
import { EditorEngine } from '../../src/app/engine';
import { runCommand } from '../../src/app/commands';
import { RenderResources } from '../../src/engine/render/resources';
import { monoMeasurer } from '../../src/engine/text/layout';
import { createDocument, createGroup, createShape, createText, createSymbolInstance, makeFill, makeStroke, solid, rgba } from '../../src/core/document/factory';
import { insertNode } from '../../src/core/document/tree';
import { paintKey, sameKey, selectSame, reselect } from '../../src/app/ops/selectSame';
import { hitNode } from '../../src/tools/common';
import type { FormativeDocument, SceneNode } from '../../src/core/document/types';

const RED = solid(rgba(220, 30, 30));
const BLUE = solid(rgba(30, 30, 220));
const BLACK = solid(rgba(0, 0, 0));
const rect = (name: string, x: number, fill: typeof RED | null, stroke?: { paint: typeof RED; width: number }) =>
  createShape({ kind: 'rect', x, y: 0, width: 40, height: 40, radius: 0 }, { name, fills: fill ? [makeFill(fill)] : [], strokes: stroke ? [makeStroke(stroke.paint, stroke.width)] : [] });

function scene() {
  const a = rect('A', 0, RED, { paint: BLACK, width: 2 });
  const a2 = rect('A2', 300, RED, { paint: BLACK, width: 2 }); // same look as A, other place
  const b = rect('B', 50, RED); // no stroke
  const c = { ...rect('C', 100, BLUE, { paint: BLACK, width: 2 }), opacity: 0.5 };
  const d = createShape({ kind: 'ellipse', cx: 170, cy: 20, rx: 20, ry: 20 }, { name: 'D', fills: [makeFill(RED)], strokes: [makeStroke(BLACK, 4)] });
  const g = createGroup('G');
  const hidden = { ...rect('hidden', 200, RED), visible: false };
  const locked = { ...rect('locked', 250, RED), locked: true };
  const lockedGroup = { ...createGroup('LG'), locked: true };
  const inLocked = rect('inLocked', 350, RED);
  const t1 = createText('Hi', { name: 'T1', style: { color: rgba(220, 30, 30), fontFamily: 'Inter' } });
  const t2 = createText('Yo', { name: 'T2', style: { color: rgba(30, 30, 220), fontFamily: 'Inter' } });
  const t3 = createText('Ok', { name: 'T3', style: { color: rgba(30, 30, 220), fontFamily: 'Noto Sans TC' } });
  let doc: FormativeDocument = createDocument({ width: 600, height: 400 });
  for (const n of [a, a2, b, c, g, hidden, locked, lockedGroup, t1, t2, t3] as SceneNode[]) doc = insertNode(doc, n);
  doc = insertNode(doc, d, g.id);
  doc = insertNode(doc, inLocked, lockedGroup.id);
  const e = new EditorEngine();
  const s = e.openDocument(doc, new RenderResources(monoMeasurer));
  const id = (name: string) => Object.values(s.doc.nodes).find((n) => n.name === name)!.id;
  const names = (ids: string[]) => ids.map((i) => s.doc.nodes[i].name).sort();
  return { e, s, id, names };
}

describe('Select ▸ Same', () => {
  it('fill colour: every visible, unlocked object with that fill, inside groups too, text included', () => {
    const { e, id, names } = scene();
    e.select([id('A')]);
    expect(names(selectSame(e, 'fillColor'))).toEqual(['A', 'A2', 'B', 'D', 'T1']);
  });
  it('stroke colour, stroke weight, fill & stroke', () => {
    const { e, id, names } = scene();
    e.select([id('A')]);
    expect(names(selectSame(e, 'strokeColor'))).toEqual(['A', 'A2', 'C', 'D']);
    e.select([id('A')]);
    expect(names(selectSame(e, 'strokeWeight'))).toEqual(['A', 'A2', 'C']);
    e.select([id('A')]);
    expect(names(selectSame(e, 'fillAndStroke'))).toEqual(['A', 'A2']);
    // an object without a stroke has no stroke weight to compare
    e.select([id('B')]);
    expect(() => selectSame(e, 'strokeWeight')).toThrow('error.selectSameNoValue');
    // …but "no stroke" is a stroke colour (None), like Illustrator
    expect(names(selectSame(e, 'strokeColor'))).toEqual(['B', 'T1', 'T2', 'T3']);
  });
  it('opacity, blending mode, appearance, font family', () => {
    const { e, id, names } = scene();
    e.select([id('C')]);
    expect(names(selectSame(e, 'opacity'))).toEqual(['C']);
    e.select([id('C')]);
    expect(names(selectSame(e, 'blendingMode'))).toEqual(['A', 'A2', 'B', 'C', 'D', 'T1', 'T2', 'T3']);
    e.select([id('A')]);
    expect(names(selectSame(e, 'appearance'))).toEqual(['A', 'A2']);
    e.select([id('T2')]);
    expect(names(selectSame(e, 'fontFamily'))).toEqual(['T1', 'T2']);
    e.select([id('A')]);
    expect(() => selectSame(e, 'fontFamily')).toThrow('error.selectSameNoValue');
  });
  it('several references match any of them; a selected group stands for the objects inside it', () => {
    const { e, id, names } = scene();
    e.select([id('B'), id('C')]);
    // red (B) or blue (C); T2 and T3 are set in the same blue
    expect(names(selectSame(e, 'fillColor'))).toEqual(['A', 'A2', 'B', 'C', 'D', 'T1', 'T2', 'T3']);
    e.select([id('G')]);
    expect(names(selectSame(e, 'strokeWeight'))).toEqual(['D']);
  });
  it('needs a selection; Reselect repeats the last command for the current selection', () => {
    const { e, id, names } = scene();
    e.select([]);
    expect(() => selectSame(e, 'fillColor')).toThrow('error.selectSameNeedsObject');
    expect(() => reselect(e)).toThrow('error.nothingToReselect');
    e.select([id('A')]);
    selectSame(e, 'fillColor');
    e.select([id('T2')]);
    expect(names(reselect(e))).toEqual(['C', 'T2', 'T3']);
  });
  it('the menu commands run the same operations and do not change the document', () => {
    const { e, s, id, names } = scene();
    const rev = s.doc.rev;
    e.select([id('C')]);
    runCommand(e, 'select.same.fillColor');
    expect(names(s.selection)).toEqual(['C', 'T2', 'T3']);
    e.select([id('A')]);
    runCommand(e, 'select.reselect');
    expect(names(s.selection)).toEqual(['A', 'A2', 'B', 'D', 'T1']);
    expect(s.doc.rev).toBe(rev);
  });
  it('gradients compare by stops, not by their per-object coordinates; symbols by definition', () => {
    const stops = [{ offset: 0, color: rgba(0, 0, 0) }, { offset: 1, color: rgba(255, 255, 255) }];
    expect(paintKey({ type: 'linear', stops, x1: 0, y1: 0, x2: 10, y2: 0 })).toBe(paintKey({ type: 'linear', stops, x1: 5, y1: 5, x2: 90, y2: 40 }));
    expect(paintKey({ type: 'linear', stops, x1: 0, y1: 0, x2: 10, y2: 0 })).not.toBe(paintKey({ type: 'radial', stops, cx: 0, cy: 0, r: 5, fx: 0, fy: 0 }));
    expect(sameKey(createSymbolInstance('sym-1'), 'symbolInstance')).toBe('sym-1');
    expect(sameKey(rect('x', 0, RED), 'symbolInstance')).toBeNull();
  });
});

describe('Outline view hit test', () => {
  it('inside a filled shape hits in Preview but not in Outline; the path line hits in both', () => {
    const { s, id } = scene();
    const a = s.doc.nodes[id('A')];
    expect(hitNode(s, a, { x: 20, y: 20 }, 2)).toBe(true);
    expect(hitNode(s, a, { x: 0.5, y: 20 }, 2)).toBe(true);
    s.outlineView = true;
    expect(hitNode(s, a, { x: 20, y: 20 }, 2)).toBe(false);
    expect(hitNode(s, a, { x: 0.5, y: 20 }, 2)).toBe(true);
  });
  it('View ▸ Outline toggles per document window and is not part of the document', () => {
    const { e, s } = scene();
    const rev = s.doc.rev;
    runCommand(e, 'view.outline');
    expect(s.outlineView).toBe(true);
    runCommand(e, 'view.outline');
    expect(s.outlineView).toBe(false);
    expect(s.doc.rev).toBe(rev);
  });
});
