// @vitest-environment happy-dom
/**
 * Select ▸ Edit in Quick Mask Mode (Q): the selection becomes a one-channel mask over the canvas
 * (white = selected, black = masked) that every paint tool, Fill, filters and adjustments edit;
 * leaving the mode turns the mask back into the selection. Both switches are undo steps.
 */
import { describe, expect, it } from 'vitest';
import { EditorEngine } from '../../src/app/engine';
import { RenderResources } from '../../src/engine/render/resources';
import { monoMeasurer } from '../../src/engine/text/layout';
import { createDocument } from '../../src/core/document/factory';
import { newRasterLayer, paintTarget } from '../../src/app/ops/raster';
import { enterQuickMask, exitQuickMask, setPixelSelection, toggleQuickMask } from '../../src/app/ops/selection';
import { addLayerMask, applyAdjustmentNow, applyFilterNow, fillPixels } from '../../src/app/ops/layers';
import { SelectionMask } from '../../src/core/selections/selectionMask';
import { COMMANDS } from '../../src/app/commands';

const BLACK = { r: 0, g: 0, b: 0, a: 1 };
function setup() {
  const e = new EditorEngine();
  const s = e.openDocument(createDocument({ width: 100, height: 80 }), new RenderResources(monoMeasurer));
  return { e, s };
}
const rectSel = (s: ReturnType<typeof setup>['s'], x: number, y: number, w: number, h: number) =>
  SelectionMask.fromBounds({ x: 0, y: 0, width: s.doc.artboards[0].width, height: s.doc.artboards[0].height }).rect({ x, y, width: w, height: h });
const qmAt = (s: ReturnType<typeof setup>['s'], x: number, y: number) => {
  const q = s.quickMask!;
  return q.surface.readRect(x - q.x, y - q.y, 1, 1)[0];
};
const enabled = (e: EditorEngine, id: string) => COMMANDS.find((c) => c.id === id)!.enabled?.(e);

describe('Quick Mask', () => {
  it('turns the selection into a mask and back', () => {
    const { e, s } = setup();
    setPixelSelection(e, rectSel(s, 10, 10, 30, 20));
    enterQuickMask(e);
    expect(s.quickMask).not.toBeNull();
    expect(s.rasterSelection).toBeNull();
    expect(qmAt(s, 20, 20)).toBe(255);
    expect(qmAt(s, 5, 5)).toBe(0);
    expect(qmAt(s, 60, 50)).toBe(0);
    exitQuickMask(e);
    expect(s.quickMask).toBeNull();
    expect(s.rasterSelection!.sample(20, 20)).toBe(255);
    expect(s.rasterSelection!.sample(5, 5)).toBe(0);
    expect(s.rasterSelection!.sample(45, 20)).toBe(0);
  });

  it('starts fully selected without a selection, and leaves none when nothing was masked', () => {
    const { e, s } = setup();
    toggleQuickMask(e);
    expect(qmAt(s, 0, 0)).toBe(255);
    expect(qmAt(s, 99, 79)).toBe(255);
    toggleQuickMask(e);
    expect(s.quickMask).toBeNull();
    expect(s.rasterSelection).toBeNull();
  });

  it('paints through the paint target: Fill with black masks the area under a temporary selection', () => {
    const { e, s } = setup();
    newRasterLayer(e);
    setPixelSelection(e, rectSel(s, 10, 10, 40, 20));
    enterQuickMask(e);
    const t = paintTarget(s);
    expect(t.quickMask).toBe(true);
    expect(t.isMask).toBe(true);
    expect(t.surface).toBe(s.quickMask!.surface);
    // a selection made in Quick Mask only limits the painting
    setPixelSelection(e, rectSel(s, 10, 10, 20, 20));
    fillPixels(e, BLACK);
    expect(qmAt(s, 15, 15)).toBe(0);
    expect(qmAt(s, 40, 15)).toBe(255);
    exitQuickMask(e);
    const sel = s.rasterSelection!;
    expect(sel.sample(15, 15)).toBe(0);
    expect(sel.sample(40, 15)).toBe(255);
    // the raster layer was not touched
    const layer = s.doc.nodes[s.activeLayer!];
    expect(layer.type).toBe('raster');
  });

  it('undo and redo step through entering, painting and leaving', () => {
    const { e, s } = setup();
    const first = rectSel(s, 10, 10, 40, 20);
    setPixelSelection(e, first);
    enterQuickMask(e);
    fillPixels(e, BLACK); // no temporary selection: the whole mask goes black
    expect(qmAt(s, 20, 20)).toBe(0);
    exitQuickMask(e);
    expect(s.rasterSelection).toBeNull(); // all masked → nothing selected
    s.undo(); // back in Quick Mask
    expect(s.quickMask).not.toBeNull();
    expect(qmAt(s, 20, 20)).toBe(0);
    s.undo(); // the fill
    expect(qmAt(s, 20, 20)).toBe(255);
    s.undo(); // leaves Quick Mask: the original selection is back
    expect(s.quickMask).toBeNull();
    expect(s.rasterSelection).toBe(first);
    s.redo();
    s.redo();
    s.redo();
    expect(s.quickMask).toBeNull();
    expect(s.rasterSelection).toBeNull();
  });

  it('runs filters and adjustments on the mask as a gray image', () => {
    const { e, s } = setup();
    setPixelSelection(e, rectSel(s, 20, 20, 40, 30));
    enterQuickMask(e);
    expect(enabled(e, 'filter.gaussianBlur')).toBe(true);
    expect(enabled(e, 'image.adjust.invert')).toBe(true);
    applyFilterNow(e, 'gaussianBlur', { radius: 3 });
    // the hard edge at x = 20 is now soft
    const edge = qmAt(s, 20, 35);
    expect(edge).toBeGreaterThan(40);
    expect(edge).toBeLessThan(215);
    expect(qmAt(s, 40, 35)).toBe(255);
    applyAdjustmentNow(e, { kind: 'invert' });
    expect(qmAt(s, 40, 35)).toBe(0);
    expect(qmAt(s, 2, 2)).toBe(255);
    exitQuickMask(e);
    expect(s.rasterSelection!.sample(40, 35)).toBe(0);
    expect(s.rasterSelection!.sample(2, 2)).toBe(255);
  });

  it('keeps filters off a layer mask outside Quick Mask', () => {
    const { e } = setup();
    newRasterLayer(e);
    addLayerMask(e, 'reveal');
    expect(enabled(e, 'filter.gaussianBlur')).toBe('reason.maskTarget');
    expect(() => applyFilterNow(e, 'gaussianBlur', { radius: 2 })).toThrow('error.filterOnMask');
  });
});
