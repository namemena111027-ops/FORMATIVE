/**
 * Dashes aligned to corners and path ends (takeover §9.1): whole repeats per
 * stretch, a dash centred on every corner (one piece across it), whole
 * dashes at open ends, dots for zero-length dashes, smooth closed paths.
 */
import { describe, expect, it } from 'vitest';
import { unzlibSync } from 'fflate';
import { alignedDashes, alignedDashesOfSubPath, hasAlignedDashes } from '../../src/core/geometry/dashAlign';
import { corner, subPathLength, type PathGeometry, type SubPath } from '../../src/core/geometry/path';
import { shapeToGeometry } from '../../src/core/geometry/shapes';
import { EditorEngine } from '../../src/app/engine';
import { RenderResources } from '../../src/engine/render/resources';
import { monoMeasurer } from '../../src/engine/text/layout';
import { createDocument, createPath, makeStroke, solid, rgba } from '../../src/core/document/factory';
import { insertNode } from '../../src/core/document/tree';
import { exportSvg } from '../../src/engine/render/svgExport';
import { exportPdf } from '../../src/features/pdfExport';
import { RasterStore } from '../../src/engine/raster/surface';
import { checkDocumentSchema } from '../../src/core/serialization/schema';
import { migrate } from '../../src/core/serialization/migrations';
import { FORMAT_VERSION, type Stroke } from '../../src/core/document/types';

const open = (...xy: Array<[number, number]>): SubPath => ({ closed: false, points: xy.map(([x, y]) => corner(x, y)) });
const square: SubPath = { closed: true, points: [corner(0, 0), corner(100, 0), corner(100, 100), corner(0, 100)] };
const has = (sp: SubPath, x: number, y: number) => sp.points.some((p) => Math.abs(p.x - x) < 1e-6 && Math.abs(p.y - y) < 1e-6);

describe('dashes aligned to corners and path ends', () => {
  it('a square: a dash centred on each corner, in one piece across it, and whole repeats along each side', () => {
    const d = alignedDashesOfSubPath(square, [10, 10]);
    // per side: four whole dashes between the half-dashes at the corners; plus the four corner dashes
    expect(d).toHaveLength(20);
    for (const [x, y] of [[0, 0], [100, 0], [100, 100], [0, 100]] as const) {
      const c = d.filter((sp) => has(sp, x, y));
      expect(c).toHaveLength(1);
      expect(subPathLength(c[0])).toBeCloseTo(10, 6);
      expect(c[0].points).toHaveLength(3); // the corner is an anchor of the dash
    }
    for (const sp of d) expect(subPathLength(sp)).toBeCloseTo(10, 6);
  });

  it('lengths are adjusted to fit: a pattern that does not divide the side is scaled, dashes and gaps alike', () => {
    const d = alignedDashesOfSubPath(square, [10, 13]);
    // 100 / 23 ≈ 4.3 → 4 repeats per side, scaled by 100 / 92
    const k = 100 / 92;
    expect(d).toHaveLength(4 * 3 + 4);
    for (const sp of d) expect(subPathLength(sp)).toBeCloseTo(10 * k, 6);
    expect(d.filter((sp) => has(sp, 100, 0))).toHaveLength(1);
  });

  it('an open path starts and ends with a whole dash; an inner corner gets a centred dash', () => {
    const d = alignedDashesOfSubPath(open([0, 0], [100, 0]), [10, 10]);
    expect(d[0].points[0]).toMatchObject({ x: 0, y: 0 });
    const last = d[d.length - 1];
    expect(last.points[last.points.length - 1]).toMatchObject({ x: 100, y: 0 });
    const lens = d.map(subPathLength);
    for (const l of lens) expect(l).toBeCloseTo(lens[0], 6);
    // the gaps are as long as the dashes
    expect(d[1].points[0].x - d[0].points[1].x).toBeCloseTo(lens[0], 6);
    const L = alignedDashesOfSubPath(open([0, 0], [100, 0], [100, 100]), [10, 10]);
    const atCorner = L.filter((sp) => has(sp, 100, 0));
    expect(atCorner).toHaveLength(1);
    expect(atCorner[0].points).toHaveLength(3);
    expect(L[0].points[0]).toMatchObject({ x: 0, y: 0 });
    expect(L[L.length - 1].points[L[L.length - 1].points.length - 1]).toMatchObject({ x: 100, y: 100 });
  });

  it('a smooth closed path (an ellipse) holds a whole number of equal repeats; an odd pattern repeats', () => {
    const g = shapeToGeometry({ kind: 'ellipse', cx: 0, cy: 0, rx: 80, ry: 50 });
    const total = subPathLength(g.subpaths[0]);
    const d = alignedDashes(g, [7]).subpaths;
    const n = Math.round(total / 14);
    expect(d).toHaveLength(n);
    const lens = d.map(subPathLength);
    for (const l of lens) expect(l).toBeCloseTo(total / n / 2, 1);
  });

  it('zero-length dashes are dots: tiny pieces of the path (canvas drops pieces of no length), one on each corner of a square', () => {
    const d = alignedDashesOfSubPath(square, [0, 20]);
    expect(d).toHaveLength(4 * 5);
    for (const sp of d) {
      expect(subPathLength(sp)).toBeGreaterThan(0.001);
      expect(subPathLength(sp)).toBeLessThan(0.003);
    }
    // on the corners: the piece runs through the corner anchor
    for (const [x, y] of [[0, 0], [100, 0], [100, 100], [0, 100]] as const) expect(d.filter((sp) => has(sp, x, y))).toHaveLength(1);
    // along the sides, every 20
    expect(d.some((sp) => Math.abs(sp.points[0].x - 40 + 0.001) < 1e-6 && sp.points[0].y === 0)).toBe(true);
    // an open path: dots at its very ends stay on it
    const o = alignedDashesOfSubPath(open([0, 0], [100, 0]), [0, 25]);
    expect(o[0].points[0]).toMatchObject({ x: 0, y: 0 });
    expect(o[o.length - 1].points[o[o.length - 1].points.length - 1]).toMatchObject({ x: 100, y: 0 });
  });

  it('no pattern: the path itself; a compound path dashes each sub-path', () => {
    expect(alignedDashesOfSubPath(square, [])).toEqual([square]);
    const g: PathGeometry = { fillRule: 'nonzero', subpaths: [square, open([0, 200], [100, 200])] };
    const d = alignedDashes(g, [10, 10]).subpaths;
    expect(d.length).toBe(20 + alignedDashesOfSubPath(g.subpaths[1], [10, 10]).length);
  });
});

function engineWithSquare(stroke: Partial<Stroke>) {
  const e = new EditorEngine();
  const p = createPath({ fillRule: 'nonzero', subpaths: [square] }, { fills: [], strokes: [{ ...makeStroke(solid(rgba(0, 0, 255)), 4), dash: [10, 10], ...stroke }] });
  const s = e.openDocument(insertNode(createDocument({ width: 200, height: 200 }), p), new RenderResources(monoMeasurer));
  return { e, s, id: p.id };
}

describe('aligned dashes in export and in files', () => {
  it('only a pattern with some length set to corners is aligned', () => {
    expect(hasAlignedDashes({ dash: [10, 10], dashAlign: 'corners' })).toBe(true);
    expect(hasAlignedDashes({ dash: [0, 10], dashAlign: 'corners' })).toBe(true);
    expect(hasAlignedDashes({ dash: [10, 10], dashAlign: 'exact' })).toBe(false);
    expect(hasAlignedDashes({ dash: [10, 10] })).toBe(false);
    expect(hasAlignedDashes({ dash: [], dashAlign: 'corners' })).toBe(false);
    expect(hasAlignedDashes({ dash: [0, 0], dashAlign: 'corners' })).toBe(false);
  });

  it('SVG export writes the dashes themselves, stroked solid, and says so; an exact pattern keeps its dash array', async () => {
    const opts = { region: { x: 0, y: 0, width: 200, height: 200 }, backgrounds: false, adjustments: 'omit' } as const;
    const src = { measurer: monoMeasurer, rasters: new RasterStore(), assetBytes: () => undefined };
    const aligned = await exportSvg(engineWithSquare({ dashAlign: 'corners', dashOffset: 3 }).s.doc, src, opts);
    expect(aligned.svg).not.toContain('stroke-dasharray');
    const d = /<path d="([^"]+)" fill="none" stroke="rgb\(0,0,255\)"/.exec(aligned.svg)![1];
    expect(d.match(/M/g)).toHaveLength(20);
    expect(aligned.report.join(' ')).toContain('aligned to corners');
    const exact = await exportSvg(engineWithSquare({ dashAlign: 'exact' }).s.doc, src, opts);
    expect(exact.svg).toContain('stroke-dasharray="10 10"');
  });

  it('PDF export strokes the dash segments with no dash operator', async () => {
    const { s } = engineWithSquare({ dashAlign: 'corners' });
    const { bytes } = await exportPdf(s, {});
    const text = Buffer.from(bytes).toString('latin1');
    expect(text).not.toContain('/Subtype /Image');
    const m = /stream\n([\s\S]*?)\nendstream/.exec(text)!;
    const ops = new TextDecoder().decode(unzlibSync(Uint8Array.from(m[1], (c) => c.charCodeAt(0))));
    expect(ops).toContain('0 0 1 RG');
    expect(ops).not.toMatch(/\] [\d.-]+ d\b/);
    expect(ops.match(/ m\n/g)!.length).toBeGreaterThanOrEqual(20);
    expect(ops).toMatch(/\nS\n/);
  });

  it('format v18: the schema checks the alignment; v17 files migrate unchanged', () => {
    expect(FORMAT_VERSION).toBeGreaterThanOrEqual(18);
    const doc = (dashAlign: unknown) => engineWithSquare({ dashAlign } as Partial<Stroke>).s.doc;
    expect(checkDocumentSchema(doc('corners'))).toEqual([]);
    expect(checkDocumentSchema(doc('exact'))).toEqual([]);
    expect(checkDocumentSchema(doc(undefined))).toEqual([]);
    expect(checkDocumentSchema(doc('middle')).join()).toContain('dashAlign');
    const raw = { ...createDocument({ width: 10, height: 10 }), formatVersion: 17 };
    const m = migrate(raw as never, 17);
    expect(m.applied[0]).toBe(17);
    expect({ ...m.doc, formatVersion: 17 }).toEqual(raw);
  });
});
