// @vitest-environment happy-dom
/** Artboard options (size presets, orientation, Fit to Artwork Bounds / Selected Art) and document bleed (format v5, PDF boxes). */
import { describe, expect, it } from 'vitest';
import { unzlibSync } from 'fflate';
import { EditorEngine } from '../../src/app/engine';
import { COMMANDS, isEnabled } from '../../src/app/commands';
import { RenderResources } from '../../src/engine/render/resources';
import { monoMeasurer } from '../../src/engine/text/layout';
import { createDocument, createShape, makeFill, solid, rgba } from '../../src/core/document/factory';
import { insertNode, updateNode } from '../../src/core/document/tree';
import { activateArtboard, applyArtboardPreset, fitArtboard, imageSize, matchPreset, moveArtboard, newArtboard, orientationOf, presetSize, renameArtboard, setArtboardOrientation, setBleed } from '../../src/app/ops/document';
import { exportPdf } from '../../src/features/pdfExport';
import { migrate } from '../../src/core/serialization/migrations';
import { checkDocumentSchema } from '../../src/core/serialization/schema';
import { FORMAT_VERSION, type FormativeDocument } from '../../src/core/document/types';
import { FIT_MARGIN, fitRectView } from '../../src/app/viewportOps';

function scene(rects: Array<[number, number, number, number]>, opts: { secondArtboard?: boolean } = {}) {
  let doc: FormativeDocument = createDocument({ width: 400, height: 300 });
  if (opts.secondArtboard) doc = { ...doc, artboards: [...doc.artboards, { id: 'ab2', name: 'B', x: 600, y: 0, width: 200, height: 200, background: null }] };
  const ids: string[] = [];
  for (const [x, y, w, h] of rects) {
    const r = createShape({ kind: 'rect', x, y, width: w, height: h, radius: 0 }, { fills: [makeFill(solid(rgba(200, 0, 0)))], strokes: [] });
    doc = insertNode(doc, r);
    ids.push(r.id);
  }
  const e = new EditorEngine();
  const s = e.openDocument(doc, new RenderResources(monoMeasurer));
  s.artboardId = s.doc.artboards[0].id;
  const ab = (i = 0) => s.doc.artboards[i];
  return { e, s, ids, ab };
}

async function pdfText(doc: FormativeDocument, bleed?: boolean) {
  const e = new EditorEngine();
  const s = e.openDocument(doc, new RenderResources(monoMeasurer));
  const { bytes } = await exportPdf(s, { bleed });
  const text = Buffer.from(bytes).toString('latin1');
  const m = /stream\n([\s\S]*?)\nendstream/.exec(text)!;
  return { text, ops: new TextDecoder().decode(unzlibSync(Uint8Array.from(m[1], (c) => c.charCodeAt(0)))) };
}

describe('artboard size presets and orientation', () => {
  it('converts presets at the document ppi and recognises either orientation', () => {
    const { s } = scene([]);
    expect(presetSize(s.doc, 'a4')).toEqual({ width: 595, height: 842 }); // 210 × 297 mm at 72 ppi
    expect(presetSize(s.doc, 'letter')).toEqual({ width: 612, height: 792 });
    expect(presetSize(s.doc, 'tabloid')).toEqual({ width: 792, height: 1224 });
    expect(presetSize({ ...s.doc, ppi: 300 }, 'a5')).toEqual({ width: 1748, height: 2480 });
    expect(matchPreset(s.doc, { width: 842, height: 595 })).toBe('a4');
    expect(matchPreset(s.doc, { width: 612, height: 1008 })).toBe('legal');
    expect(matchPreset(s.doc, { width: 400, height: 300 })).toBeNull();
    expect(() => presetSize(s.doc, 'nope')).toThrow('error.unknownPreset');
  });

  it('applies a preset in the current orientation, keeps the top-left corner, one undo step', () => {
    const { e, s, ab } = scene([]);
    const id = ab().id;
    expect(orientationOf(ab())).toBe('landscape');
    applyArtboardPreset(e, id, 'a4');
    expect([ab().x, ab().y, ab().width, ab().height]).toEqual([0, 0, 842, 595]);
    setArtboardOrientation(e, id, 'portrait');
    expect([ab().width, ab().height]).toEqual([595, 842]);
    setArtboardOrientation(e, id, 'portrait'); // already portrait: nothing happens
    expect(s.history.entries().past.length).toBe(2);
    applyArtboardPreset(e, id, 'letter');
    expect([ab().width, ab().height]).toEqual([612, 792]);
    s.undo();
    expect([ab().width, ab().height]).toEqual([595, 842]);
    s.undo();
    s.undo();
    expect([ab().width, ab().height]).toEqual([400, 300]);
  });

  it('a square artboard has no orientation to change', () => {
    const { e, s, ab } = scene([]);
    s.execute('square', (d) => ({ ...d, artboards: d.artboards.map((a) => ({ ...a, width: 500, height: 500 })) }));
    const before = s.history.entries().past.length;
    setArtboardOrientation(e, ab().id, 'landscape');
    expect(orientationOf(ab())).toBeNull();
    expect(s.history.entries().past.length).toBe(before);
  });
});

describe('Fit to Artwork Bounds / Fit to Selected Art', () => {
  it('fits the active artboard to the visible objects overlapping it, rounded outward to whole pixels', () => {
    const { e, s, ids, ab } = scene([[20.4, 30.6, 100, 50], [350, 250, 120.2, 90], [650, 50, 40, 40], [10, 10, 5, 5]], { secondArtboard: true });
    s.execute('hide', (d) => updateNode(d, ids[3], { visible: false }));
    fitArtboard(e, 'artwork');
    // union of A and B (C is on the other artboard, D is hidden)
    expect([ab().x, ab().y, ab().width, ab().height]).toEqual([20, 30, 451, 310]);
    expect(ab(1)).toMatchObject({ x: 600, y: 0, width: 200, height: 200 });
    s.undo();
    expect([ab().x, ab().y, ab().width, ab().height]).toEqual([0, 0, 400, 300]);
  });

  it('fits to the selection; errors when there is nothing to fit', () => {
    const { e, s, ids, ab } = scene([[50, 60, 70, 80], [200, 100, 10, 10]]);
    expect(() => fitArtboard(e, 'selection')).toThrow('error.nothingSelected');
    const cmd = COMMANDS.find((c) => c.id === 'object.artboard.fitSelection')!;
    expect(isEnabled(e, cmd)).toBe('reason.noSelection');
    s.setSelection([ids[0]]);
    expect(isEnabled(e, cmd)).toBe(true);
    fitArtboard(e, 'selection');
    expect([ab().x, ab().y, ab().width, ab().height]).toEqual([50, 60, 70, 80]);
    const empty = scene([]);
    expect(() => fitArtboard(empty.e, 'artwork')).toThrow('error.noArtworkOnArtboard');
  });
});

describe('document bleed (format v5)', () => {
  it('is validated, undoable and scaled by Image Size', () => {
    const { e, s } = scene([]);
    expect(s.doc.bleed).toEqual({ top: 0, right: 0, bottom: 0, left: 0 });
    expect(() => setBleed(e, { top: -1 })).toThrow('error.invalidNumber');
    expect(() => setBleed(e, { left: Number.NaN })).toThrow('error.invalidNumber');
    setBleed(e, { top: 9, right: 9, bottom: 9, left: 9 });
    setBleed(e, { left: 18 });
    expect(s.doc.bleed).toEqual({ top: 9, right: 9, bottom: 9, left: 18 });
    imageSize(e, 2, 'bilinear');
    expect(s.doc.bleed).toEqual({ top: 18, right: 18, bottom: 18, left: 36 });
    s.undo();
    s.undo();
    expect(s.doc.bleed).toEqual({ top: 0, right: 0, bottom: 0, left: 0 });
  });

  it('older files migrate to zero bleed; the schema requires it and rejects negative values', () => {
    const v4 = { ...createDocument({ width: 10, height: 10 }), formatVersion: 4 } as Record<string, unknown>;
    delete v4.bleed;
    const m = migrate(v4, 4);
    // every migration from v4 up to the current version runs, starting with the one that adds the bleed
    expect(m.applied).toEqual(Array.from({ length: FORMAT_VERSION - 4 }, (_, i) => 4 + i));
    expect(m.doc.bleed).toEqual({ top: 0, right: 0, bottom: 0, left: 0 });
    const doc = createDocument({ width: 10, height: 10 });
    expect(checkDocumentSchema(doc)).toEqual([]);
    expect(checkDocumentSchema({ ...doc, bleed: { ...doc.bleed, top: -2 } }).length).toBeGreaterThan(0);
    const { bleed: _, ...noBleed } = doc;
    expect(checkDocumentSchema(noBleed).length).toBeGreaterThan(0);
  });

  it('PDF: the page grows by the bleed, the artboard is the trim box, the background runs into the bleed', async () => {
    // 400 × 300 px at 72 ppi; bleed 9 px = 9 pt
    let doc = createDocument({ width: 400, height: 300 });
    doc = { ...doc, bleed: { top: 9, right: 9, bottom: 9, left: 18 } };
    const withBleed = await pdfText(doc);
    expect(withBleed.text).toContain('/MediaBox [0 0 427 318]');
    expect(withBleed.text).toContain('/BleedBox [0 0 427 318]');
    expect(withBleed.text).toContain('/TrimBox [18 9 418 309]');
    // world → page: x + 18, flipped y with the top bleed
    expect(withBleed.ops).toContain('1 0 0 -1 18 309 cm');
    expect(withBleed.ops).toContain('-18 -9 427 318 re f');
    const off = await pdfText(doc, false);
    expect(off.text).toContain('/MediaBox [0 0 400 300]');
    expect(off.text).not.toContain('/TrimBox');
    const none = await pdfText(createDocument({ width: 400, height: 300 }));
    expect(none.text).not.toContain('/BleedBox');
  });
});

describe('Artboards panel', () => {
  it('New: the size of the active artboard, to the right of all artboards, with an unused name', () => {
    const { e, s } = scene([], { secondArtboard: true });
    s.artboardId = s.doc.artboards[1].id; // 200 × 200 at x 600
    const id = newArtboard(e);
    const a = s.doc.artboards.find((x) => x.id === id)!;
    expect([a.x, a.y, a.width, a.height]).toEqual([880, 0, 200, 200]);
    expect(a.name).toBe('Artboard 3');
    expect(s.artboardId).toBe(id);
    renameArtboard(e, s.doc.artboards[0].id, 'Artboard 4');
    const id2 = newArtboard(e);
    expect(s.doc.artboards.find((x) => x.id === id2)!.name).toBe('Artboard 5');
  });

  it('Move up / down changes the numbering and the PDF page order; one undo step each; no-op at the ends', async () => {
    const { e, s } = scene([], { secondArtboard: true });
    const [a, b] = s.doc.artboards.map((x) => x.id);
    const past = s.history.entries().past.length;
    moveArtboard(e, a, -1); // already first
    expect(s.history.entries().past.length).toBe(past);
    moveArtboard(e, a, 1);
    expect(s.doc.artboards.map((x) => x.id)).toEqual([b, a]);
    expect(s.history.entries().past.length).toBe(past + 1);
    // PDF: page 1 is now the 200 × 200 artboard
    const { bytes } = await exportPdf(s, {});
    const boxes = [...Buffer.from(bytes).toString('latin1').matchAll(/\/MediaBox \[0 0 (\d+) (\d+)\]/g)].map((m) => `${m[1]}x${m[2]}`);
    expect(boxes).toEqual(['200x200', '400x300']);
    s.undo();
    expect(s.doc.artboards.map((x) => x.id)).toEqual([a, b]);
    expect(() => moveArtboard(e, 'nope', 1)).toThrow('error.noArtboard');
  });

  it('rename trims and ignores an empty name; activating is a view setting, not an undo step', () => {
    const { e, s } = scene([], { secondArtboard: true });
    const [a, b] = s.doc.artboards.map((x) => x.id);
    renameArtboard(e, a, '  封面 Cover  ');
    expect(s.doc.artboards[0].name).toBe('封面 Cover');
    renameArtboard(e, a, '   ');
    expect(s.doc.artboards[0].name).toBe('封面 Cover');
    const past = s.history.entries().past.length;
    e.ui.viewportSize = { width: 1000, height: 800 };
    activateArtboard(e, b, true);
    expect(s.artboardId).toBe(b);
    expect(s.history.entries().past.length).toBe(past);
    // the 200 × 200 artboard at x 600 fills the view's height inside the fit margins, centred across
    const z = (800 - FIT_MARGIN.top - FIT_MARGIN.bottom) / 200;
    expect(s.viewport.zoom).toBeCloseTo(z, 5);
    expect(s.viewport.panX).toBe(Math.round(500 - 700 * z));
    expect(() => activateArtboard(e, 'nope')).toThrow('error.noArtboard');
  });
});

describe('fit to window with a scroll bar over the canvas edge', () => {
  const a3 = { x: 0, y: 0, width: 842, height: 1191 };
  it('the design canvas (fitted by height) stays centred across the whole canvas at 59.12 %', () => {
    const v = fitRectView(a3, { width: 1046, height: 732, coverRight: 17 });
    expect(v.zoom).toBeCloseTo(0.591184, 5);
    expect(v.panX).toBe(274);
    expect(v.panY).toBe(20);
  });
  it('a narrow canvas (fitted by width) keeps the side margin clear of the scroll bar', () => {
    const v = fitRectView(a3, { width: 379, height: 878, coverRight: 17 });
    expect(v.zoom).toBeCloseTo((379 - 17 - FIT_MARGIN.side * 2) / 842, 6);
    expect(v.panX).toBe(FIT_MARGIN.side);
    // the right edge ends side margin before the scroll bar
    expect(v.panX + 842 * v.zoom).toBeLessThanOrEqual(379 - 17 - FIT_MARGIN.side + 1e-9);
  });
  it('without a cover it centres as before', () => {
    const v = fitRectView(a3, { width: 379, height: 878 });
    expect(v.panX).toBe(Math.round(379 / 2 - 421 * v.zoom));
    expect(v.panX).toBe(FIT_MARGIN.side);
  });
});
