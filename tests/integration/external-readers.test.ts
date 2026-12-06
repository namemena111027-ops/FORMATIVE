/**
 * §14.6 / §87: exported files must open correctly in software we did not write.
 * The PDF is rasterized with Poppler (pdftoppm) and the SVG with librsvg
 * (rsvg-convert); colours are then checked at known points against values
 * computed by hand from the document. Tests are skipped (with the reason
 * printed) only when the external tool is not installed; CI installs both.
 */
import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { has, parsePng, parsePpm, px, type Img } from '../helpers/images';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exportPdf } from '../../src/features/pdfExport';
import { exportSvg } from '../../src/engine/render/svgExport';
import { DocSession } from '../../src/app/session';
import { RenderResources } from '../../src/engine/render/resources';
import { monoMeasurer } from '../../src/engine/text/layout';
import { createDocument, createGroup, createPath, createShape, makeFill, makeStroke, solid, rgba } from '../../src/core/document/factory';
import { insertNode, updateNode } from '../../src/core/document/tree';
import { rectSubPath } from '../../src/core/geometry/shapes';
import type { FormativeDocument } from '../../src/core/document/types';

const near = (got: number[], want: number[], tol = 3) => {
  const ok = got.every((v, k) => Math.abs(v - want[k]) <= tol);
  if (!ok) throw new Error(`colour ${JSON.stringify(got)} ≠ expected ${JSON.stringify(want)} (±${tol})`);
};

/**
 * 200×240 px at 72 ppi (so 1 px = 1 pt) on white:
 *  - red rect                      (10,10)–(90,90)
 *  - yellow rect                   (110,10)–(190,90), cyan rect (150,10)–(190,90) in Multiply → green
 *  - black rect at 50 % opacity    (10,110)–(90,190) → mid grey
 *  - blue even-odd frame           outer (110,110)–(190,190), hole (130,130)–(170,170)
 *  - black dashed line             y = 215, x 10→190, width 8, dash [20 20] → on 10–30, off 30–50, on 50–70 …
 */
function referenceDocument(): FormativeDocument {
  let doc = createDocument({ width: 200, height: 240, ppi: 72 });
  const add = (n: ReturnType<typeof createShape>, patch: Record<string, unknown> = {}) => {
    doc = insertNode(doc, n);
    if (Object.keys(patch).length) doc = updateNode(doc, n.id, patch);
  };
  const rect = (x: number, y: number, w: number, h: number, c: ReturnType<typeof rgba>) =>
    createShape({ kind: 'rect', x, y, width: w, height: h, radius: 0 }, { fills: [makeFill(solid(c))], strokes: [] });
  add(rect(10, 10, 80, 80, rgba(255, 0, 0)));
  add(rect(110, 10, 80, 80, rgba(255, 255, 0)));
  add(rect(150, 10, 40, 80, rgba(0, 255, 255)), { blendMode: 'multiply' });
  add(rect(10, 110, 80, 80, rgba(0, 0, 0)), { opacity: 0.5 });
  const frame = createPath(
    { subpaths: [rectSubPath(110, 110, 80, 80), rectSubPath(130, 130, 40, 40)], fillRule: 'evenodd' },
    { fills: [makeFill(solid(rgba(0, 0, 255)))], strokes: [] },
  );
  add(frame);
  const line = createPath(
    { subpaths: [{ closed: false, points: [10, 190].map((x) => ({ x, y: 215, inX: x, inY: 215, outX: x, outY: 215, kind: 'corner' as const })) }], fillRule: 'nonzero' },
    { fills: [], strokes: [makeStroke(solid(rgba(0, 0, 0)), 8, { dash: [20, 20] })] },
  );
  add(line);
  return doc;
}

function checkReference(img: Img) {
  expect(img.width).toBe(200);
  expect(img.height).toBe(240);
  near(px(img, 50, 50), [255, 0, 0]);
  near(px(img, 130, 50), [255, 255, 0]);
  near(px(img, 170, 50), [0, 255, 0]); // multiply(yellow, cyan)
  near(px(img, 50, 150), [128, 128, 128], 4); // 50 % black over white
  near(px(img, 120, 150), [0, 0, 255]); // frame
  near(px(img, 150, 150), [255, 255, 255]); // even-odd hole
  near(px(img, 20, 215), [0, 0, 0]); // dash on
  near(px(img, 40, 215), [255, 255, 255]); // dash gap
  near(px(img, 60, 215), [0, 0, 0]); // dash on
  near(px(img, 100, 100), [255, 255, 255]); // background
}

const dir = mkdtempSync(join(tmpdir(), 'formative-ext-'));

describe('Exported PDF opened in Poppler (pdftoppm)', () => {
  it.skipIf(!has('pdftoppm'))('renders the reference document with the expected colours', async () => {
    const doc = referenceDocument();
    const { bytes, report } = await exportPdf(new DocSession(doc, new RenderResources(monoMeasurer)));
    expect(report).toEqual([]); // everything in this document is a true PDF vector
    const file = join(dir, 'reference.pdf');
    writeFileSync(file, bytes);
    // pdfinfo-equivalent sanity: poppler must parse without errors (stderr captured)
    execFileSync('pdftoppm', ['-r', '72', '-singlefile', file, join(dir, 'pdf')], { stdio: ['ignore', 'ignore', 'pipe'] });
    checkReference(parsePpm(readFileSync(join(dir, 'pdf.ppm'))));
  });
});

describe('Exported SVG opened in librsvg (rsvg-convert)', () => {
  it.skipIf(!has('rsvg-convert'))('renders the reference document with the expected colours', async () => {
    const doc = referenceDocument();
    const s = new DocSession(doc, new RenderResources(monoMeasurer));
    const ab = doc.artboards[0];
    const { svg, report } = await exportSvg(doc, { measurer: monoMeasurer, rasters: s.res.rasters, assetBytes: () => undefined }, { region: { x: ab.x, y: ab.y, width: ab.width, height: ab.height }, backgrounds: true, adjustments: 'omit' });
    expect(report).toEqual([]);
    const file = join(dir, 'reference.svg');
    writeFileSync(file, svg);
    const png = execFileSync('rsvg-convert', ['-f', 'png', file], { maxBuffer: 64 * 1024 * 1024 });
    checkReference(parsePng(png));
  });
});

describe('Exported opacity masks opened in librsvg (rsvg-convert)', () => {
  /**
   * 200×240 on white:
   *  - red (220,30,30) rect, local (0,0)–(100,50) scaled 2× and moved down 20 → world (0,20)–(200,120);
   *    opacity mask (Clip): a rect local (0,0)–(50,50) with a white → black gradient along x
   *    → world x 0…100 fades from opaque to clear, x > 100 hidden
   *  - green (30,160,60) rect world (0,140)–(200,220); opacity mask without Clip, inverted:
   *    a black rect over the left half → left shown, right hidden
   * Expected colours computed by hand: red · a + white · (1 − a), a = mask luminance / 255.
   */
  it.skipIf(!has('rsvg-convert'))('fades, clips and inverts as computed', async () => {
    let doc = createDocument({ width: 200, height: 240, ppi: 72 });
    const red = createPath({ fillRule: 'nonzero', subpaths: [rectSubPath(0, 0, 100, 50)] }, { fills: [makeFill(solid(rgba(220, 30, 30)))], strokes: [], transform: [2, 0, 0, 2, 0, 20] });
    const green = createPath({ fillRule: 'nonzero', subpaths: [rectSubPath(0, 140, 200, 80)] }, { fills: [makeFill(solid(rgba(30, 160, 60)))], strokes: [] });
    doc = insertNode(insertNode(doc, red), green);
    const fade = createPath({ fillRule: 'nonzero', subpaths: [rectSubPath(0, 0, 50, 50)] }, { fills: [makeFill({ type: 'linear', x1: 0, y1: 0, x2: 50, y2: 0, stops: [{ offset: 0, color: rgba(255, 255, 255) }, { offset: 1, color: rgba(0, 0, 0) }] })], strokes: [] });
    const dark = createPath({ fillRule: 'nonzero', subpaths: [rectSubPath(0, 140, 100, 80)] }, { fills: [makeFill(solid(rgba(0, 0, 0)))], strokes: [] });
    const mask = (art: ReturnType<typeof createPath>, clip: boolean, inverted: boolean) => {
      const root = { ...createGroup('Opacity Mask'), children: [art.id] };
      return { rootId: root.id, nodes: { [root.id]: root, [art.id]: { ...art, parent: root.id } }, enabled: true, clip, inverted };
    };
    doc = updateNode(doc, red.id, { opacityMask: mask(fade, true, false) });
    doc = updateNode(doc, green.id, { opacityMask: mask(dark, false, true) });
    const s = new DocSession(doc, new RenderResources(monoMeasurer));
    const { svg, report } = await exportSvg(doc, { measurer: monoMeasurer, rasters: s.res.rasters, assetBytes: () => undefined }, { region: { x: 0, y: 0, width: 200, height: 240 }, backgrounds: true, adjustments: 'omit' });
    expect(report).toEqual(['Opacity masks were exported as SVG luminance masks.']);
    const file = join(dir, 'opacity-mask.svg');
    writeFileSync(file, svg);
    const img = parsePng(execFileSync('rsvg-convert', ['-f', 'png', file], { maxBuffer: 64 * 1024 * 1024 }));
    const over = (c: number[], a: number) => c.map((v) => v * a + 255 * (1 - a));
    // gradient position t = x / 100 (world), luminance 255 (1 − t)
    near(px(img, 10, 70), over([220, 30, 30], 0.9), 4);
    near(px(img, 50, 70), over([220, 30, 30], 0.5), 4);
    near(px(img, 90, 70), over([220, 30, 30], 0.1), 4);
    near(px(img, 150, 70), [255, 255, 255]); // Clip: outside the mask artwork hidden
    near(px(img, 50, 180), [30, 160, 60]); // inverted black: shown
    near(px(img, 150, 180), [255, 255, 255]); // no Clip → white outside, inverted → hidden
  });
});
