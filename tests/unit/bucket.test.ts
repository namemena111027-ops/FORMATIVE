// @vitest-environment happy-dom
/** Paint Bucket and Magic Eraser (flood from the clicked pixel). */
import { describe, expect, it } from 'vitest';
import { EditorEngine } from '../../src/app/engine';
import { RenderResources } from '../../src/engine/render/resources';
import { monoMeasurer } from '../../src/engine/text/layout';
import { createDocument } from '../../src/core/document/factory';
import { newRasterLayer } from '../../src/app/ops/raster';
import { magicErase, paintBucket, type FloodOptions } from '../../src/app/ops/bucket';
import { SelectionMask } from '../../src/core/selections/selectionMask';
import type { RasterNode } from '../../src/core/document/types';

const OPTS: FloodOptions = { tolerance: 32, contiguous: true, allLayers: false, antialias: false };
const BLUE = { r: 0, g: 0, b: 255, a: 1 };

function setup() {
  const e = new EditorEngine();
  const s = e.openDocument(createDocument({ width: 200, height: 100 }), new RenderResources(monoMeasurer));
  const id = newRasterLayer(e);
  const surf = s.res.rasters.get((s.doc.nodes[id] as RasterNode).rasterId)!;
  // two red blocks with a gap between them: x 20..60 and x 100..140, y 20..60
  const red = new Uint8ClampedArray(40 * 40 * 4);
  for (let i = 0; i < red.length; i += 4) red.set([220, 20, 20, 255], i);
  surf.writeRect(20, 20, 40, 40, red);
  surf.writeRect(100, 20, 40, 40, red);
  return { e, s, id, surf };
}
const px = (surf: ReturnType<typeof setup>['surf'], x: number, y: number) => Array.from(surf.readRect(x, y, 1, 1));

describe('Paint Bucket', () => {
  it('fills the clicked block only (contiguous), in one undo step', () => {
    const { e, s, surf } = setup();
    expect(paintBucket(e, { x: 30, y: 30 }, BLUE, OPTS)).toBe(true);
    expect(px(surf, 40, 40)).toEqual([0, 0, 255, 255]);
    expect(px(surf, 120, 40)).toEqual([220, 20, 20, 255]); // the other block
    expect(px(surf, 80, 40)[3]).toBe(0); // the gap
    s.undo();
    expect(px(surf, 40, 40)).toEqual([220, 20, 20, 255]);
  });

  it('non-contiguous fills every similar pixel; a pixel selection limits the fill', () => {
    const { e, s, surf } = setup();
    paintBucket(e, { x: 30, y: 30 }, BLUE, { ...OPTS, contiguous: false });
    expect(px(surf, 120, 40)).toEqual([0, 0, 255, 255]);
    s.undo();
    s.rasterSelection = SelectionMask.fromBounds({ x: 20, y: 20, width: 20, height: 40 }).all();
    paintBucket(e, { x: 30, y: 30 }, BLUE, OPTS);
    expect(px(surf, 30, 40)).toEqual([0, 0, 255, 255]);
    expect(px(surf, 50, 40)).toEqual([220, 20, 20, 255]); // outside the selection
  });

  it('clicking an empty area fills the empty area around the blocks', () => {
    const { e, surf } = setup();
    paintBucket(e, { x: 5, y: 5 }, BLUE, OPTS);
    expect(px(surf, 80, 40)).toEqual([0, 0, 255, 255]);
    expect(px(surf, 30, 30)).toEqual([220, 20, 20, 255]);
  });
  // All Layers renders the document (needs a canvas): covered by the E2E test
});

describe('Magic Eraser', () => {
  it('erases the clicked block to transparency, in one undo step', () => {
    const { e, s, surf } = setup();
    expect(magicErase(e, { x: 30, y: 30 }, OPTS)).toBe(true);
    expect(px(surf, 40, 40)[3]).toBe(0);
    expect(px(surf, 120, 40)).toEqual([220, 20, 20, 255]);
    s.undo();
    expect(px(surf, 40, 40)).toEqual([220, 20, 20, 255]);
  });

  it('a click outside the layer does nothing', () => {
    const { e, s } = setup();
    const before = s.history.entries().past.length;
    expect(magicErase(e, { x: 500, y: 30 }, OPTS)).toBe(false);
    expect(s.history.entries().past.length).toBe(before);
  });
});
