// @vitest-environment happy-dom
/**
 * Bugs found in the final QA round (each test failed before its fix):
 * - a width typed huge could not be brought back to a normal width (scale ratio limit);
 * - artboards could be made larger than a pixel layer can cover, so Layer ▸ New Pixel Layer failed;
 * - the Layers panel opacity fields read an emptied field as 0 %.
 */
import { describe, expect, it } from 'vitest';
import { EditorEngine } from '../../src/app/engine';
import { RenderResources } from '../../src/engine/render/resources';
import { monoMeasurer } from '../../src/engine/text/layout';
import { artboardSizeOk, createDocument, createShape, makeFill, MAX_ARTBOARD_PIXELS, solid, rgba } from '../../src/core/document/factory';
import { insertNode } from '../../src/core/document/tree';
import { worldBounds } from '../../src/engine/render/bounds';
import { setFrame } from '../../src/app/ops/vector';
import { addArtboard, updateArtboard } from '../../src/app/ops/document';
import { newRasterLayer } from '../../src/app/ops/raster';
import { Surface } from '../../src/engine/raster/surface';
import { percentOf } from '../../src/components/panels/LayersPanel';
import type { FormativeDocument } from '../../src/core/document/types';

function scene() {
  let doc: FormativeDocument = createDocument({ width: 400, height: 300 });
  const r = createShape({ kind: 'rect', x: 10, y: 10, width: 100, height: 50, radius: 0 }, { fills: [makeFill(solid(rgba(200, 0, 0)))] });
  doc = insertNode(doc, r);
  const e = new EditorEngine();
  const s = e.openDocument(doc, new RenderResources(monoMeasurer));
  s.setSelection([r.id]);
  return { e, s, id: r.id, box: () => worldBounds(s.doc, r.id, monoMeasurer, false)! };
}

describe('W / H fields: any positive size can be reached from any other', () => {
  it('a width typed far too big comes back to a normal width', () => {
    const { e, box } = scene();
    setFrame(e, { width: 2.83e9 });
    expect(box().width).toBeCloseTo(2.83e9, -2);
    setFrame(e, { width: 113.4 });
    expect(box().width).toBeCloseTo(113.4, 6);
  });
  it('a zero or non-finite size is still refused', () => {
    const { e } = scene();
    expect(() => setFrame(e, { width: 0 })).toThrow('error.sizeZero');
    expect(() => setFrame(e, { width: Number.POSITIVE_INFINITY })).toThrow('error.sizeZero');
    expect(() => setFrame(e, { height: Number.NaN })).toThrow('error.sizeZero');
  });
});

describe('artboard size limit = the pixel layer limit', () => {
  it('the limit matches what a pixel surface can hold', () => {
    expect(MAX_ARTBOARD_PIXELS).toBe(16384 * 16384);
    expect(artboardSizeOk(16384, 16384)).toBe(true);
    expect(artboardSizeOk(16385, 16384)).toBe(false);
    expect(artboardSizeOk(1e9, 1)).toBe(false);
    expect(artboardSizeOk(Number.NaN, 10)).toBe(false);
    expect(() => new Surface(16385, 16384)).toThrow('error.imageTooLarge');
  });
  it('resizing or adding an artboard past it is refused and changes nothing', () => {
    const { e, s } = scene();
    const ab = s.doc.artboards[0];
    expect(() => updateArtboard(e, ab.id, { width: 1e9 })).toThrow('error.documentTooLarge');
    expect(() => updateArtboard(e, ab.id, { width: 20000, height: 20000 })).toThrow('error.documentTooLarge');
    expect(s.doc.artboards[0].width).toBe(400);
    expect(() => addArtboard(e, { x: 0, y: 0, width: 30000, height: 30000 })).toThrow('error.documentTooLarge');
    expect(s.doc.artboards).toHaveLength(1);
    updateArtboard(e, ab.id, { width: 16384, height: 16384 });
    expect(s.doc.artboards[0].width).toBe(16384);
    // and a pixel layer can then be made for it
    expect(() => newRasterLayer(e)).not.toThrow();
  });
  it('moving or renaming an artboard is not affected by the size check', () => {
    const { e, s } = scene();
    const ab = s.doc.artboards[0];
    updateArtboard(e, ab.id, { x: 50, name: 'Cover' });
    expect(s.doc.artboards[0]).toMatchObject({ x: 50, name: 'Cover' });
  });
});

describe('Layers panel opacity fields', () => {
  it('an emptied or unfinished field is not 0 %', () => {
    expect(percentOf('')).toBeNull();
    expect(percentOf('  ')).toBeNull();
    expect(percentOf('-')).toBeNull();
    expect(percentOf('abc')).toBeNull();
  });
  it('numbers are percentages, kept within 0–100', () => {
    expect(percentOf('0')).toBe(0);
    expect(percentOf('40')).toBe(0.4);
    expect(percentOf('12.5')).toBe(0.125);
    expect(percentOf('250')).toBe(1);
    expect(percentOf('-5')).toBe(0);
  });
});

describe('undo steps of typed values', () => {
  it('changes that would merge (same key, quick succession) are separate after endCoalescing', () => {
    const { e, s, box } = scene();
    setFrame(e, { width: 120 });
    setFrame(e, { width: 130 });
    s.undo();
    expect(box().width).toBeCloseTo(100, 6); // merged: one step back to the start
    setFrame(e, { width: 120 });
    s.endCoalescing();
    setFrame(e, { width: 130 });
    s.undo();
    expect(box().width).toBeCloseTo(120, 6);
  });
});
