/**
 * Calligraphic brushes (takeover §10, format v17): the area an elliptical nib
 * sweeps along a path, how the editor paints, hits, bounds, outlines and
 * exports a brushed stroke, the Stroke panel's operation, and the file format.
 */
import { describe, expect, it } from 'vitest';
import { calligraphicOutline, nibMatrix, ROUNDNESS_MIN } from '../../src/core/geometry/calligraphic';
import { corner, flattenGeometry, geometryBounds, pointInGeometry, type PathGeometry } from '../../src/core/geometry/path';
import { apply } from '../../src/core/geometry/matrix';
import { EditorEngine } from '../../src/app/engine';
import { RenderResources } from '../../src/engine/render/resources';
import { monoMeasurer } from '../../src/engine/text/layout';
import { createDocument, createPath, makeStroke, solid, rgba } from '../../src/core/document/factory';
import { insertNode, validateDocument } from '../../src/core/document/tree';
import { outlineStrokeOp, paintedBounds, setStrokePatch } from '../../src/app/ops/vector';
import { worldBounds } from '../../src/engine/render/bounds';
import { hitNode } from '../../src/tools/common';
import { exportSvg } from '../../src/engine/render/svgExport';
import { exportPdf } from '../../src/features/pdfExport';
import { unzlibSync } from 'fflate';
import { RasterStore } from '../../src/engine/raster/surface';
import { checkDocumentSchema } from '../../src/core/serialization/schema';
import { migrate } from '../../src/core/serialization/migrations';
import { FORMAT_VERSION, type PathNode, type Stroke } from '../../src/core/document/types';

const line = (x1: number, y1: number, x2: number, y2: number): PathGeometry => ({ fillRule: 'nonzero', subpaths: [{ closed: false, points: [corner(x1, y1), corner(x2, y2)] }] });

/** the area a geometry covers (its outline is one simple ring per sub-path here) */
function area(g: PathGeometry): number {
  let a = 0;
  for (const pl of flattenGeometry(g, 0.01)) {
    const p = pl.points;
    let s = 0;
    for (let i = 0; i < p.length; i++) {
      const q = p[(i + 1) % p.length];
      s += p[i].x * q.y - q.x * p[i].y;
    }
    a += s / 2;
  }
  return Math.abs(a);
}

const near = (b: { x: number; y: number; width: number; height: number } | null, x: number, y: number, w: number, h: number, tol = 0.15) => {
  expect(b).not.toBeNull();
  expect(b!.x).toBeCloseTo(x, 0);
  expect(Math.abs(b!.x - x)).toBeLessThan(tol);
  expect(Math.abs(b!.y - y)).toBeLessThan(tol);
  expect(Math.abs(b!.width - w)).toBeLessThan(tol);
  expect(Math.abs(b!.height - h)).toBeLessThan(tol);
};

describe('the calligraphic nib', () => {
  it('the nib matrix turns the x axis counter-clockwise on screen (y down) and squashes the other axis', () => {
    const A = nibMatrix(90, 0.5);
    const long = apply(A, { x: 1, y: 0 }), short = apply(A, { x: 0, y: 1 });
    expect(long.x).toBeCloseTo(0, 12);
    expect(long.y).toBeCloseTo(-1, 12); // straight up on screen
    expect(Math.hypot(short.x, short.y)).toBeCloseTo(0.5, 12);
    // roundness is kept above the minimum so the map stays invertible
    const flat = nibMatrix(0, 0);
    expect(flat[3]).toBeCloseTo(ROUNDNESS_MIN, 12);
  });

  it('a flat horizontal nib draws a horizontal line thin and a vertical one wide, with the nib at each end', () => {
    // nib 20 long, 4 wide (roundness 0.2), lying along x
    const h = calligraphicOutline(line(0, 0, 100, 0), 20, { angle: 0, roundness: 0.2 });
    near(geometryBounds(h), -10, -2, 120, 4);
    const v = calligraphicOutline(line(0, 0, 0, 100), 20, { angle: 0, roundness: 0.2 });
    near(geometryBounds(v), -10, -2, 20, 104);
    // turned upright, the same nib draws the horizontal line wide
    const up = calligraphicOutline(line(0, 0, 100, 0), 20, { angle: 90, roundness: 0.2 });
    near(geometryBounds(up), -2, -10, 104, 20);
  });

  it('at an angle the band is as thick as the ellipse is tall: √(a²sin²θ + b²cos²θ) each side', () => {
    const g = calligraphicOutline(line(0, 0, 100, 0), 20, { angle: 45, roundness: 0.2 });
    const half = Math.sqrt(100 * 0.5 + 4 * 0.5);
    const b = geometryBounds(g)!;
    expect(b.height / 2).toBeCloseTo(half, 1);
    // the area swept: the band plus one whole nib (two half-nibs at the ends)
    expect(area(g)).toBeCloseTo(100 * 2 * half + Math.PI * 10 * 2, 0);
  });

  it('a round nib is an ordinary round-capped stroke; no width or a degenerate nib paints nothing', () => {
    const g = calligraphicOutline(line(0, 0, 100, 0), 20, { angle: 30, roundness: 1 });
    near(geometryBounds(g), -10, -10, 120, 20);
    expect(area(g)).toBeCloseTo(100 * 20 + Math.PI * 100, -1);
    expect(calligraphicOutline(line(0, 0, 100, 0), 0, { angle: 0, roundness: 0.5 }).subpaths).toEqual([]);
  });

  it('a closed path is painted all the way round: a ring that is thin where the path runs along the nib', () => {
    const square: PathGeometry = { fillRule: 'nonzero', subpaths: [{ closed: true, points: [corner(0, 0), corner(100, 0), corner(100, 100), corner(0, 100)] }] };
    const g = calligraphicOutline(square, 20, { angle: 0, roundness: 0.1 });
    // left and right sides are 20 wide, top and bottom 2 thick
    near(geometryBounds(g), -10, -1, 120, 102);
    expect(pointInGeometry(g, { x: 50, y: 50 })).toBe(false); // the hole
    expect(pointInGeometry(g, { x: 50, y: 0.5 })).toBe(true);
    expect(pointInGeometry(g, { x: 50, y: 3 })).toBe(false);
    expect(pointInGeometry(g, { x: 108, y: 50 })).toBe(true);
  });
});

function engineWithLine(stroke: Partial<Stroke>) {
  const e = new EditorEngine();
  const p = createPath(line(100, 100, 300, 100), { fills: [], strokes: [{ ...makeStroke(solid(rgba(0, 0, 0)), 40), ...stroke }] });
  const s = e.openDocument(insertNode(createDocument({ width: 400, height: 300 }), p), new RenderResources(monoMeasurer));
  return { e, s, id: p.id };
}

describe('calligraphic strokes in the editor', () => {
  it('hit testing follows the nib: a thin stroke is only hit near its line, a wide one far from it', () => {
    const flat = engineWithLine({ brush: { type: 'calligraphic', angle: 0, roundness: 0.1 } });
    const n = flat.s.doc.nodes[flat.id] as PathNode;
    expect(hitNode(flat.s, n, { x: 200, y: 101.5 }, 0.5)).toBe(true);
    expect(hitNode(flat.s, n, { x: 200, y: 110 }, 0.5)).toBe(false); // a plain 40 px stroke would cover this
    expect(hitNode(flat.s, n, { x: 318, y: 100 }, 0.5)).toBe(true); // the nib at the end
    const upright = engineWithLine({ brush: { type: 'calligraphic', angle: 90, roundness: 0.1 } });
    expect(hitNode(upright.s, upright.s.doc.nodes[upright.id] as PathNode, { x: 200, y: 118 }, 0.5)).toBe(true);
  });

  it('painted bounds (Use Preview Bounds) are the swept area; paint bounds cover it whatever the alignment', () => {
    const { s, id } = engineWithLine({ brush: { type: 'calligraphic', angle: 0, roundness: 0.1 }, align: 'inside' });
    near(paintedBounds(s, s.doc, id), 80, 98, 240, 4);
    const pb = worldBounds(s.doc, id, s.res.measurer, true)!;
    expect(pb.x).toBeLessThanOrEqual(80);
    expect(pb.x + pb.width).toBeGreaterThanOrEqual(320);
  });

  it('the Brush field sets and clears the nib as undo steps; Outline Stroke fills exactly the swept area', () => {
    const { e, s, id } = engineWithLine({});
    s.setSelection([id]);
    const steps = () => s.history.entries().past.length;
    const n0 = steps();
    setStrokePatch(e, { brush: { type: 'calligraphic', angle: 45, roundness: 0.3 } }, 0, null);
    expect((s.doc.nodes[id] as PathNode).strokes[0].brush).toEqual({ type: 'calligraphic', angle: 45, roundness: 0.3 });
    expect(steps()).toBe(n0 + 1);
    // scrubbing the angle merges into one step
    setStrokePatch(e, { brush: { type: 'calligraphic', angle: 50, roundness: 0.3 } }, 0, 'brush');
    setStrokePatch(e, { brush: { type: 'calligraphic', angle: 60, roundness: 0.3 } }, 0, 'brush');
    expect(steps()).toBe(n0 + 2);
    expect(validateDocument(s.doc)).toEqual([]);
    expect(checkDocumentSchema(s.doc)).toEqual([]);
    const expected = calligraphicOutline(line(100, 100, 300, 100), 40, { angle: 60, roundness: 0.3 });
    outlineStrokeOp(e);
    const out = s.doc.nodes[s.selection[0]] as PathNode;
    expect(out.strokes.filter((x) => x.enabled)).toEqual([]);
    expect(out.fills).toHaveLength(1);
    const a = geometryBounds(out.geometry)!, b = geometryBounds(expected)!;
    for (const k of ['x', 'y', 'width', 'height'] as const) expect(a[k]).toBeCloseTo(b[k], 6);
    s.undo();
    s.undo();
    s.undo();
    expect((s.doc.nodes[id] as PathNode).strokes[0].brush ?? null).toBeNull();
  });

  it('SVG export writes a brushed stroke as a filled outline in the stroke colour, and says so', async () => {
    const { s } = engineWithLine({ brush: { type: 'calligraphic', angle: 0, roundness: 0.1 }, opacity: 0.5 });
    const out = await exportSvg(s.doc, { measurer: monoMeasurer, rasters: new RasterStore(), assetBytes: () => undefined }, { region: { x: 0, y: 0, width: 400, height: 300 }, backgrounds: false, adjustments: 'omit' });
    expect(out.svg).toMatch(/<path d="M[^"]+" fill="rgb\(0,0,0\)" fill-opacity="0\.5"\/>/);
    expect(out.svg).not.toContain('stroke-width="40"');
    expect(out.report.join(' ')).toContain('Calligraphic');
  });

  it('PDF export writes a brushed stroke as a filled vector outline (not an image), with its opacity', async () => {
    const { s } = engineWithLine({ brush: { type: 'calligraphic', angle: 90, roundness: 0.1 }, paint: solid(rgba(0, 0, 255)), opacity: 0.5 });
    const { bytes, report } = await exportPdf(s, {});
    const text = Buffer.from(bytes).toString('latin1');
    expect(text).not.toContain('/Subtype /Image');
    const m = /stream\n([\s\S]*?)\nendstream/.exec(text)!;
    const ops = new TextDecoder().decode(unzlibSync(Uint8Array.from(m[1], (c) => c.charCodeAt(0))));
    expect(ops).toContain('0 0 1 rg');
    expect(ops).toMatch(/\/\w+ gs/);
    expect(ops).toMatch(/\nf\n/);
    expect(ops).not.toMatch(/\sS\n/); // nothing stroked
    expect(report.join(' ')).not.toContain('images');
  });
});

describe('format v17', () => {
  it('the schema checks the brush type, angle and roundness; v16 files migrate unchanged', () => {
    expect(FORMAT_VERSION).toBeGreaterThanOrEqual(17);
    const doc = (brush: unknown) => insertNode(createDocument({ width: 50, height: 50 }), createPath(line(0, 0, 10, 0), { strokes: [{ ...makeStroke(solid(rgba(0, 0, 0)), 1), brush } as Stroke] }));
    expect(checkDocumentSchema(doc({ type: 'calligraphic', angle: -180, roundness: 0.01 }))).toEqual([]);
    expect(checkDocumentSchema(doc(null))).toEqual([]);
    expect(checkDocumentSchema(doc({ type: 'scatter', angle: 0, roundness: 1 })).join()).toContain('brush.type');
    expect(checkDocumentSchema(doc({ type: 'calligraphic', angle: 200, roundness: 1 })).join()).toContain('brush.angle');
    expect(checkDocumentSchema(doc({ type: 'calligraphic', angle: 0, roundness: 0 })).join()).toContain('brush.roundness');
    expect(checkDocumentSchema(doc({ type: 'calligraphic', angle: 0, roundness: 2 })).join()).toContain('brush.roundness');
    const raw = { ...createDocument({ width: 10, height: 10 }), formatVersion: 16 };
    const m = migrate(raw as never, 16);
    expect(m.applied[0]).toBe(16);
    expect({ ...m.doc, formatVersion: 16 }).toEqual(raw);
  });
});
