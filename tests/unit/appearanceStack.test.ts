/**
 * The Appearance stack (spec 1.2, format v20): fills and strokes drawn in one
 * interleaved order, each with its own blend mode and vector effects; the
 * order and the per-paint settings survive undo, files, graphic styles,
 * scaling, and SVG / PDF export (the SVG checked in librsvg).
 */
import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { unzlibSync } from 'fflate';
import { EditorEngine } from '../../src/app/engine';
import { RenderResources } from '../../src/engine/render/resources';
import { monoMeasurer } from '../../src/engine/text/layout';
import { createDocument, createPath, makeFill, makeStroke, solid, rgba } from '../../src/core/document/factory';
import { insertNode } from '../../src/core/document/tree';
import { corner, geometryBounds, type SubPath } from '../../src/core/geometry/path';
import { exportSvg } from '../../src/engine/render/svgExport';
import { exportPdf } from '../../src/features/pdfExport';
import { RasterStore } from '../../src/engine/raster/surface';
import { checkDocumentSchema } from '../../src/core/serialization/schema';
import { migrate } from '../../src/core/serialization/migrations';
import { FORMAT_VERSION, type AppearanceRef, type Fill, type PathNode, type Stroke } from '../../src/core/document/types';
import { isDefaultOrder, movedOrder, paintStack, refOf, renamedOrder, storedOrder } from '../../src/core/document/appearance';
import { displayGeometry, paintGeometry } from '../../src/core/document/pathEffects';
import { addPaintEffect, duplicatePaint, movePaintEffect, movePaintLayer, setPaintBlend, updatePaintEffect } from '../../src/app/ops/appearance';
import { applyGraphicStyle, newGraphicStyle } from '../../src/app/ops/graphicStyles';
import { keepStyleSize } from '../../src/core/document/styleScale';
import { worldBounds } from '../../src/engine/render/bounds';
import { has, parsePng } from '../helpers/images';

const square: SubPath = { closed: true, points: [corner(50, 50), corner(150, 50), corner(150, 150), corner(50, 150)] };
const RED = rgba(220, 30, 30);
const GREEN = rgba(30, 180, 30);
const BLUE = rgba(30, 30, 220);
const order = (n: { fills: Fill[]; strokes: Stroke[]; appearance?: AppearanceRef[] }) => paintStack(n).map((l) => `${l.kind}:${l.paint.id}`);

/** a square with one red fill, a wide blue stroke and a narrower green one (ids f, wide, narrow) */
function setup() {
  const e = new EditorEngine();
  const fill = { ...makeFill(solid(RED)), id: 'f' };
  const wide = { ...makeStroke(solid(BLUE), 40), id: 'wide' };
  const narrow = { ...makeStroke(solid(GREEN), 20), id: 'narrow' };
  const p = createPath({ fillRule: 'nonzero', subpaths: [square] }, { fills: [fill], strokes: [wide, narrow] });
  const s = e.openDocument(insertNode(createDocument({ width: 200, height: 200 }), p), new RenderResources(monoMeasurer));
  s.setSelection([p.id]);
  return { e, s, id: p.id, node: () => s.doc.nodes[p.id] as PathNode };
}

describe('reading a stack', () => {
  const f = (id: string) => ({ ...makeFill(solid(RED)), id });
  const st = (id: string) => ({ ...makeStroke(solid(BLUE), 1), id });

  it('without a stored order: every fill, then every stroke, in array order (as before v20)', () => {
    expect(order({ fills: [f('a'), f('b')], strokes: [st('x'), st('y')] })).toEqual(['fill:a', 'fill:b', 'stroke:x', 'stroke:y']);
  });

  it('a stored order interleaves fills and strokes', () => {
    const n = { fills: [f('a'), f('b')], strokes: [st('x'), st('y')], appearance: [{ kind: 'stroke', id: 'y' }, { kind: 'fill', id: 'b' }, { kind: 'stroke', id: 'x' }, { kind: 'fill', id: 'a' }] as AppearanceRef[] };
    expect(order(n)).toEqual(['stroke:y', 'fill:b', 'stroke:x', 'fill:a']);
  });

  it('never loses or repeats a paint: unknown and repeated ids are skipped, a new fill goes above the topmost listed fill, a new stroke on top', () => {
    const n = {
      fills: [f('a'), f('new')],
      strokes: [st('x'), st('newS')],
      appearance: [{ kind: 'fill', id: 'a' }, { kind: 'fill', id: 'gone' }, { kind: 'stroke', id: 'x' }, { kind: 'fill', id: 'a' }, { kind: 'stroke', id: 'a' }] as AppearanceRef[],
    };
    expect(order(n)).toEqual(['fill:a', 'fill:new', 'stroke:x', 'stroke:newS']);
    // no fill listed: missing fills go to the bottom
    expect(order({ fills: [f('a')], strokes: [st('x')], appearance: [{ kind: 'stroke', id: 'x' }] })).toEqual(['fill:a', 'stroke:x']);
  });

  it('the default order is stored as nothing; a move gives an order back, and moving back gives nothing again', () => {
    const n = { fills: [f('a')], strokes: [st('x'), st('y')] };
    expect(isDefaultOrder(n, paintStack(n).map(refOf))).toBe(true);
    expect(storedOrder(n, paintStack(n).map(refOf))).toBeUndefined();
    const moved = movedOrder(n, 0, 2);
    expect(moved).toEqual([{ kind: 'stroke', id: 'x' }, { kind: 'stroke', id: 'y' }, { kind: 'fill', id: 'a' }]);
    expect(movedOrder({ ...n, appearance: moved }, 2, 0)).toBeUndefined();
  });

  it('renaming the paints (fresh ids for a copy) keeps the order', () => {
    const n = { fills: [f('a')], strokes: [st('x')], appearance: [{ kind: 'stroke', id: 'x' }, { kind: 'fill', id: 'a' }] as AppearanceRef[] };
    expect(renamedOrder(n, [{ id: 'A2' }], [{ id: 'X2' }])).toEqual([{ kind: 'stroke', id: 'X2' }, { kind: 'fill', id: 'A2' }]);
    expect(renamedOrder({ fills: n.fills, strokes: n.strokes }, [{ id: 'A2' }], [{ id: 'X2' }])).toBeUndefined();
  });
});

describe('editing the stack', () => {
  it('moving a layer is one undo step; undo and redo restore the exact order', () => {
    const { e, s, id, node } = setup();
    const before = order(node());
    const steps = s.history.entries().past.length;
    movePaintLayer(e, id, 0, 2); // the fill to the top
    expect(order(node())).toEqual(['stroke:wide', 'stroke:narrow', 'fill:f']);
    expect(s.history.entries().past.length).toBe(steps + 1);
    s.undo();
    expect(order(node())).toEqual(before);
    expect(node().appearance).toBeUndefined();
    s.redo();
    expect(order(node())).toEqual(['stroke:wide', 'stroke:narrow', 'fill:f']);
  });

  it('a vector effect on one stroke changes only that stroke’s outline', () => {
    const { e, id, node } = setup();
    const base = displayGeometry(node());
    addPaintEffect(e, id, { kind: 'stroke', id: 'wide' }, 'roughen', { type: 'roughen', size: 8, detail: 10, smooth: false, seed: 7 });
    const n = node();
    const wide = n.strokes.find((x) => x.id === 'wide')!;
    expect(paintGeometry(n, wide)).not.toEqual(base);
    expect(paintGeometry(n, n.strokes.find((x) => x.id === 'narrow')!)).toBe(displayGeometry(n));
    expect(paintGeometry(n, n.fills[0])).toBe(displayGeometry(n));
    expect(n.pathEffects).toBeUndefined();
    // the object's drawn bounds include the roughened outline
    const wb = worldBounds(e.active()!.doc, id, monoMeasurer, true)!;
    const rough = geometryBounds(paintGeometry(n, wide))!;
    expect(wb.x).toBeLessThanOrEqual(rough.x - 20 + 1e-6);
    // edit, reorder and remove
    const fxId = wide.pathEffects![0].id;
    updatePaintEffect(e, id, { kind: 'stroke', id: 'wide' }, fxId, { size: 12 });
    expect((node().strokes[0].pathEffects![0] as { size: number }).size).toBe(12);
    addPaintEffect(e, id, { kind: 'stroke', id: 'wide' }, 'zigZag');
    movePaintEffect(e, id, { kind: 'stroke', id: 'wide' }, fxId, 1);
    expect(node().strokes[0].pathEffects!.map((x) => x.type)).toEqual(['zigZag', 'roughen']);
    updatePaintEffect(e, id, { kind: 'stroke', id: 'wide' }, fxId, null);
    updatePaintEffect(e, id, { kind: 'stroke', id: 'wide' }, node().strokes[0].pathEffects![0].id, null);
    expect(node().strokes[0].pathEffects).toBeUndefined();
  });

  it('blend mode per paint: normal removes the field; duplicate goes just above its source', () => {
    const { e, id, node } = setup();
    setPaintBlend(e, id, { kind: 'stroke', id: 'narrow' }, 'multiply');
    expect(node().strokes[1].blendMode).toBe('multiply');
    setPaintBlend(e, id, { kind: 'stroke', id: 'narrow' }, 'normal');
    expect('blendMode' in node().strokes[1]).toBe(false);
    const copy = duplicatePaint(e, id, { kind: 'fill', id: 'f' });
    expect(order(node())).toEqual(['fill:f', `fill:${copy}`, 'stroke:wide', 'stroke:narrow']);
    const copy2 = duplicatePaint(e, id, { kind: 'stroke', id: 'wide' });
    expect(order(node())).toEqual(['fill:f', `fill:${copy}`, 'stroke:wide', `stroke:${copy2}`, 'stroke:narrow']);
  });

  it('a graphic style keeps the order and the per-paint settings (with fresh ids)', () => {
    const { e, s, id, node } = setup();
    movePaintLayer(e, id, 0, 1); // fill between the strokes
    setPaintBlend(e, id, { kind: 'fill', id: 'f' }, 'multiply');
    addPaintEffect(e, id, { kind: 'stroke', id: 'narrow' }, 'zigZag');
    const styleId = newGraphicStyle(e, 'Stack');
    const other = createPath({ fillRule: 'nonzero', subpaths: [square] }, {});
    s.execute('test', (d) => insertNode(d, other));
    s.setSelection([other.id]);
    applyGraphicStyle(e, styleId);
    const o = s.doc.nodes[other.id] as PathNode;
    expect(paintStack(o).map((l) => l.kind)).toEqual(['stroke', 'fill', 'stroke']);
    expect(o.fills[0].id).not.toBe('f');
    expect(o.fills[0].blendMode).toBe('multiply');
    expect(paintStack(o)[2].paint.pathEffects![0].type).toBe('zigZag');
    expect(paintStack(node()).map((l) => l.kind)).toEqual(['stroke', 'fill', 'stroke']);
  });

  it('Scale Strokes & Effects scales a paint’s own vector effects', () => {
    const { e, s, id } = setup();
    addPaintEffect(e, id, { kind: 'stroke', id: 'wide' }, 'zigZag', { type: 'zigZag', size: 10, ridges: 4, smooth: false });
    addPaintEffect(e, id, { kind: 'fill', id: 'f' }, 'roundCorners', { type: 'roundCorners', radius: 6 });
    const base = s.doc;
    const scaled = keepStyleSize(base, base, id, 2).nodes[id] as PathNode;
    expect((scaled.strokes[0].pathEffects![0] as { size: number }).size).toBe(20);
    expect(scaled.strokes[0].width).toBe(80);
    expect((scaled.fills[0].pathEffects![0] as { radius: number }).radius).toBe(12);
  });
});

describe('files', () => {
  it('v20 is current; a v19 file migrates unchanged (absent means the old order)', () => {
    expect(FORMAT_VERSION).toBe(20);
    const { applied, doc } = migrate({ formatVersion: 19, nodes: {} }, 19);
    expect(applied).toEqual([19]);
    expect(doc.formatVersion).toBe(20);
  });

  it('the schema accepts a stack, per-paint blend modes and effects, and refuses what the renderer could not draw', () => {
    const { e, id, s } = setup();
    movePaintLayer(e, id, 0, 2);
    setPaintBlend(e, id, { kind: 'stroke', id: 'wide' }, 'screen');
    addPaintEffect(e, id, { kind: 'stroke', id: 'wide' }, 'roughen');
    const json = JSON.parse(JSON.stringify(s.doc));
    expect(checkDocumentSchema(json)).toEqual([]);
    const bad = (mut: (n: Record<string, unknown> & { strokes: Array<Record<string, unknown>> }) => void) => {
      const d = JSON.parse(JSON.stringify(json));
      mut(d.nodes[id]);
      return checkDocumentSchema(d);
    };
    // only the 16 modes Canvas, SVG and PDF all draw are allowed on a single paint
    expect(bad((n) => (n.strokes[0].blendMode = 'dissolve')).join()).toContain('blendMode');
    expect(bad((n) => (n.appearance = [{ kind: 'gradient', id: 'f' }])).join()).toContain('appearance');
    expect(bad((n) => (n.appearance = 'fill')).join()).toContain('appearance');
    expect(bad((n) => (n.strokes[0].pathEffects = [{ id: 'v', enabled: true, type: 'explode' }])).join()).toContain('pathEffects');
  });
});

describe('export', () => {
  const opts = { region: { x: 0, y: 0, width: 200, height: 200 }, backgrounds: false, adjustments: 'omit' } as const;
  const src = { measurer: monoMeasurer, rasters: new RasterStore(), assetBytes: () => undefined };
  const colourOrder = (svg: string) => [...svg.matchAll(/(?:fill|stroke)="(rgb\([^)]+\))"/g)].map((m) => m[1]);

  it('SVG writes one element per paint, bottom to top, blend modes as mix-blend-mode in an isolated object', async () => {
    const { e, s, id } = setup();
    expect(colourOrder((await exportSvg(s.doc, src, opts)).svg)).toEqual(['rgb(220,30,30)', 'rgb(30,30,220)', 'rgb(30,180,30)']);
    movePaintLayer(e, id, 0, 2);
    setPaintBlend(e, id, { kind: 'fill', id: 'f' }, 'multiply');
    const out = (await exportSvg(s.doc, src, opts)).svg;
    expect(colourOrder(out)).toEqual(['rgb(30,30,220)', 'rgb(30,180,30)', 'rgb(220,30,30)']);
    expect(out).toContain('style="mix-blend-mode:multiply"');
    expect(out).toContain('isolation:isolate');
  });

  it('SVG: a paint’s own vector effect is written as its outline, the other paints keep the plain path', async () => {
    const { e, s, id } = setup();
    addPaintEffect(e, id, { kind: 'stroke', id: 'wide' }, 'zigZag', { type: 'zigZag', size: 6, ridges: 5, smooth: false });
    const { svg, report } = await exportSvg(s.doc, src, opts);
    const ds = [...svg.matchAll(/<path d="([^"]+)"/g)].map((m) => m[1]);
    expect(ds).toHaveLength(3);
    expect(ds[0]).toBe(ds[2]); // fill and the narrow stroke: the square
    expect(ds[1]).not.toBe(ds[0]); // the wide stroke: zig-zagged
    expect(ds[1].length).toBeGreaterThan(ds[0].length * 4);
    expect(report.join(' ')).toContain('individual fills and strokes');
  });

  it.skipIf(!has('rsvg-convert'))('SVG opened in librsvg: reordering changes the pixels as drawn', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'formative-stack-'));
    const raster = async (doc: unknown, name: string) => {
      const file = join(dir, `${name}.svg`);
      writeFileSync(file, (await exportSvg(doc as never, src, opts)).svg);
      return parsePng(execFileSync('rsvg-convert', ['-f', 'png', file], { maxBuffer: 1 << 26 }));
    };
    const px = (img: ReturnType<typeof parsePng>, x: number, y: number) => Array.from(img.data.subarray((y * img.width + x) * 4, (y * img.width + x) * 4 + 3));
    const near = (a: number[], b: { r: number; g: number; b: number }) => Math.abs(a[0] - b.r) + Math.abs(a[1] - b.g) + Math.abs(a[2] - b.b) < 12;
    const { e, s, id } = setup();
    // default: fill, wide blue, narrow green on top → on the edge: green; 15 px out: blue; inside: red
    let img = await raster(s.doc, 'default');
    expect(near(px(img, 100, 50), GREEN)).toBe(true);
    expect(near(px(img, 100, 35), BLUE)).toBe(true);
    expect(near(px(img, 100, 100), RED)).toBe(true);
    // the fill on top: it covers the inner half of both strokes; the outer half stays (green on blue)
    movePaintLayer(e, id, 0, 2);
    img = await raster(s.doc, 'fillTop');
    expect(near(px(img, 100, 55), RED)).toBe(true);
    expect(near(px(img, 100, 45), GREEN)).toBe(true);
    expect(near(px(img, 100, 35), BLUE)).toBe(true);
    // the wide stroke on top: it hides the narrow one
    movePaintLayer(e, id, 0, 2);
    img = await raster(s.doc, 'wideTop');
    expect(paintStack(s.doc.nodes[id] as PathNode).map((l) => l.paint.id)).toEqual(['narrow', 'f', 'wide']);
    expect(near(px(img, 100, 50), BLUE)).toBe(true);
    expect(near(px(img, 100, 45), BLUE)).toBe(true);
    expect(near(px(img, 100, 75), RED)).toBe(true);
  });

  it('PDF writes the paints as vectors, bottom to top', async () => {
    const { e, s, id } = setup();
    movePaintLayer(e, id, 0, 2);
    const ops = async () => {
      const text = Buffer.from((await exportPdf(s, {})).bytes).toString('latin1');
      const m = /stream\n([\s\S]*?)\nendstream/.exec(text)!;
      return { text, ops: new TextDecoder().decode(unzlibSync(Uint8Array.from(m[1], (c) => c.charCodeAt(0)))) };
    };
    const a = await ops();
    expect(a.text).not.toContain('/Subtype /Image');
    const iBlue = a.ops.indexOf('0.1176 0.1176 0.8627 RG');
    const iGreen = a.ops.indexOf('0.1176 0.7059 0.1176 RG');
    const iRed = a.ops.indexOf('0.8627 0.1176 0.1176 rg');
    expect(iBlue).toBeGreaterThan(-1);
    expect(iBlue).toBeLessThan(iGreen);
    expect(iGreen).toBeLessThan(iRed);
    // (an object whose fill or stroke has its own blend mode is drawn as an image: needs a canvas, checked in appearanceStack.spec.ts)
  });
});
