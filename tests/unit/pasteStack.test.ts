// @vitest-environment happy-dom
/** Paste in Front / Paste in Back stacking and Select All on Active Artboard. */
import { describe, expect, it } from 'vitest';
import { EditorEngine } from '../../src/app/engine';
import { RenderResources } from '../../src/engine/render/resources';
import { monoMeasurer } from '../../src/engine/text/layout';
import { createDocument, createShape, createGroup, makeFill, solid, rgba } from '../../src/core/document/factory';
import { insertNode, worldMatrix } from '../../src/core/document/tree';
import { copySelection, pasteInternal } from '../../src/app/ops/clipboard';
import { selectAllOnArtboard, currentArtboard } from '../../src/app/ops/selection';
import type { FormativeDocument, GroupNode, PathNode } from '../../src/core/document/types';

const rect = (x: number, y: number, name: string) => createShape({ kind: 'rect', x, y, width: 50, height: 50, radius: 0 }, { name, fills: [makeFill(solid(rgba(0, 0, 0)))], strokes: [] });

function setup() {
  const e = new EditorEngine();
  let d: FormativeDocument = createDocument({ width: 400, height: 300 });
  const layer = createGroup('Layer 1');
  d = insertNode(d, layer);
  const [a, b, c] = [rect(0, 0, 'A'), rect(100, 0, 'B'), rect(200, 0, 'C')];
  for (const n of [a, b, c]) d = insertNode(d, n, layer.id);
  const s = e.openDocument(d, new RenderResources(monoMeasurer));
  s.activeLayer = layer.id;
  return { e, s, layer, a, b, c };
}
const order = (s: ReturnType<typeof setup>['s'], layer: string) => (s.doc.nodes[layer] as GroupNode).children.map((id) => s.doc.nodes[id].name);

describe('Paste in Front / Back', () => {
  it('pastes directly above the front-most / below the back-most selected object, in place', async () => {
    const { e, s, layer, a, b } = setup();
    e.select([a.id]);
    await copySelection(e);
    e.select([b.id]);
    const [front] = pasteInternal(e, false, 'front');
    expect(order(s, layer.id)).toEqual(['A', 'B', 'A', 'C']);
    expect(worldMatrix(s.doc, front)).toEqual(worldMatrix(s.doc, a.id)); // same position as the original
    e.select([b.id]);
    pasteInternal(e, false, 'back');
    expect(order(s, layer.id)).toEqual(['A', 'A', 'B', 'A', 'C']);
    // one undo step each
    s.undo();
    s.undo();
    expect(order(s, layer.id)).toEqual(['A', 'B', 'C']);
  });
  it('with nothing selected: top / bottom of the active layer', async () => {
    const { e, s, layer, b } = setup();
    e.select([b.id]);
    await copySelection(e);
    e.select([]);
    pasteInternal(e, false, 'front');
    expect(order(s, layer.id)).toEqual(['A', 'B', 'C', 'B']);
    e.select([]);
    pasteInternal(e, false, 'back');
    expect(order(s, layer.id)).toEqual(['B', 'A', 'B', 'C', 'B']);
    const pasted = s.selection[0];
    expect((s.doc.nodes[pasted] as PathNode).name).toBe('B');
  });
});

describe('Select All on Active Artboard', () => {
  it('selects the top-level objects overlapping the targeted artboard only', () => {
    const e = new EditorEngine();
    let d: FormativeDocument = createDocument({ width: 400, height: 300 });
    d = { ...d, artboards: [...d.artboards, { ...d.artboards[0], id: 'ab2', name: 'Two', x: 500, y: 0 }] };
    const inFirst = rect(10, 10, 'in1');
    const straddle = rect(380, 10, 'both'); // 380..430 overlaps the first artboard only
    const inSecond = rect(600, 50, 'in2');
    const hidden = rect(20, 20, 'hidden');
    hidden.visible = false;
    const locked = rect(30, 30, 'locked');
    locked.locked = true;
    for (const n of [inFirst, straddle, inSecond, hidden, locked]) d = insertNode(d, n);
    const s = e.openDocument(d, new RenderResources(monoMeasurer));
    s.artboardId = d.artboards[0].id;
    expect(selectAllOnArtboard(e).sort()).toEqual([inFirst.id, straddle.id].sort());
    s.artboardId = 'ab2';
    expect(selectAllOnArtboard(e)).toEqual([inSecond.id]);
    // without a targeted artboard: the one under the selection
    s.artboardId = null;
    e.select([inSecond.id]);
    expect(currentArtboard(e)!.id).toBe('ab2');
  });
});
