// @vitest-environment happy-dom
/**
 * Copy / cut / paste of a pixel selection (bug found 2026-12-12: the pixels
 * only went to the system clipboard, so Edit ▸ Paste and Ctrl/⌘+V pasted
 * nothing when that was unavailable — which it is from the menu and shortcut path).
 */
import { describe, expect, it } from 'vitest';
import { EditorEngine } from '../../src/app/engine';
import { RenderResources } from '../../src/engine/render/resources';
import { monoMeasurer } from '../../src/engine/text/layout';
import { createDocument } from '../../src/core/document/factory';
import { worldMatrix } from '../../src/core/document/tree';
import { copySelection, hasInternalClip, pasteFromSystem, pasteInternal } from '../../src/app/ops/clipboard';
import { newRasterLayer } from '../../src/app/ops/raster';
import { SelectionMask } from '../../src/core/selections/selectionMask';
import type { RasterNode } from '../../src/core/document/types';

function setup() {
  const e = new EditorEngine();
  const s = e.openDocument(createDocument({ width: 200, height: 100 }), new RenderResources(monoMeasurer));
  const id = newRasterLayer(e);
  const surf = s.res.rasters.get((s.doc.nodes[id] as RasterNode).rasterId)!;
  // a red block at x 20..80, y 20..60
  const red = new Uint8ClampedArray(60 * 40 * 4);
  for (let i = 0; i < red.length; i += 4) red.set([220, 20, 20, 255], i);
  surf.writeRect(20, 20, 60, 40, red);
  s.rasterSelection = SelectionMask.fromBounds({ x: 40, y: 30, width: 20, height: 20 }).all();
  return { e, s, id, surf };
}
const rasters = (s: ReturnType<typeof setup>['s']) => Object.values(s.doc.nodes).filter((n): n is RasterNode => n.type === 'raster');
const alphaAt = (s: ReturnType<typeof setup>['s'], n: RasterNode, x: number, y: number) => s.res.rasters.get(n.rasterId)!.readRect(x, y, 1, 1)[3];

describe('pixel clipboard', () => {
  it('Copy + Paste in Place: a new pixel layer with just the selected pixels, at the same spot; one undo step', async () => {
    const { e, s, id } = setup();
    const r = await copySelection(e);
    expect(r?.png?.length).toBeGreaterThan(0); // still offered to the system clipboard
    expect(hasInternalClip()).toBe(true);
    const [pasted] = pasteInternal(e, true);
    const n = s.doc.nodes[pasted] as RasterNode;
    expect(n.type).toBe('raster');
    expect([n.width, n.height]).toEqual([20, 20]);
    const m = worldMatrix(s.doc, pasted);
    expect([m[4], m[5]]).toEqual([40, 30]);
    expect(Array.from(s.res.rasters.get(n.rasterId)!.readRect(10, 10, 1, 1))).toEqual([220, 20, 20, 255]);
    expect(n.mask).toBeNull();
    expect(s.selection).toEqual([pasted]);
    expect(s.rasterSelection).toBeNull(); // dropped, as in Photoshop
    // the original layer is untouched
    expect(alphaAt(s, s.doc.nodes[id] as RasterNode, 45, 35)).toBe(255);
    s.undo();
    expect(rasters(s)).toHaveLength(1);
    expect(s.rasterSelection?.sample(45, 35)).toBe(255);
  });

  it('Cut leaves a hole; Paste centres the pixels in the view', async () => {
    const { e, s, id } = setup();
    e.ui.viewportSize = { width: 400, height: 200 };
    await copySelection(e, true);
    expect(alphaAt(s, s.doc.nodes[id] as RasterNode, 45, 35)).toBe(0);
    expect(alphaAt(s, s.doc.nodes[id] as RasterNode, 30, 35)).toBe(255);
    const [pasted] = pasteInternal(e, false);
    const m = worldMatrix(s.doc, pasted);
    const c = s.screenToWorld({ x: 200, y: 100 });
    expect(m[4] + 10).toBeCloseTo(c.x, 6);
    expect(m[5] + 10).toBeCloseTo(c.y, 6);
  });

  it('a system paste of our own PNG pastes the internal copy (in place when asked)', async () => {
    const { e, s } = setup();
    const r = await copySelection(e);
    const file = new File([r!.png! as BlobPart], 'image.png', { type: 'image/png' });
    const data = { files: [file], getData: () => '' } as unknown as DataTransfer;
    await pasteFromSystem(e, data, true);
    const pasted = s.selection[0];
    expect(s.doc.nodes[pasted].type).toBe('raster');
    const m = worldMatrix(s.doc, pasted);
    expect([m[4], m[5]]).toEqual([40, 30]);
  });

  it('an empty system paste does nothing (no stray document)', async () => {
    const e = new EditorEngine();
    await pasteFromSystem(e, { files: [], getData: () => '' } as unknown as DataTransfer);
    expect(e.active()).toBeFalsy();
  });
});
