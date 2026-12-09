// @vitest-environment happy-dom
/**
 * Stroke arrowheads (takeover §9, format v11): where the heads go, how the
 * line is shortened under them, Outline Stroke, bounds, hit testing, SVG
 * export, the schema and the v10 → v11 migration.
 */
import { describe, expect, it } from 'vitest';
import { strokeWithArrowheads, ARROW_SHAPES, type ArrowStroke } from '../../src/core/geometry/arrowheads';
import { corner, geometryBounds, pointInGeometry, subPathLength, type PathGeometry } from '../../src/core/geometry/path';
import { smooth } from '../../src/core/geometry/path';
import { EditorEngine } from '../../src/app/engine';
import { RenderResources } from '../../src/engine/render/resources';
import { monoMeasurer } from '../../src/engine/text/layout';
import { createDocument, createPath, makeStroke, solid, rgba } from '../../src/core/document/factory';
import { insertNode } from '../../src/core/document/tree';
import { outlineStrokeOp } from '../../src/app/ops/vector';
import { worldBounds } from '../../src/engine/render/bounds';
import { hitNode } from '../../src/tools/common';
import { exportSvg } from '../../src/engine/render/svgExport';
import { RasterStore } from '../../src/engine/raster/surface';
import { checkDocumentSchema } from '../../src/core/serialization/schema';
import { migrate } from '../../src/core/serialization/migrations';
import { FORMAT_VERSION, type PathNode, type Stroke } from '../../src/core/document/types';

const line = (x1: number, y1: number, x2: number, y2: number): PathGeometry => ({ fillRule: 'nonzero', subpaths: [{ closed: false, points: [corner(x1, y1), corner(x2, y2)] }] });
const st = (o: Partial<ArrowStroke>): ArrowStroke => ({ width: 2, ...o });

describe('arrowhead geometry', () => {
  it('extend (default): the triangle tip goes 4 widths beyond the end, its base 1 width behind it; the line is not shortened', () => {
    const g = line(0, 0, 100, 0);
    const { line: l, heads } = strokeWithArrowheads(g, st({ arrowEnd: { shape: 'triangle', scale: 1 } }));
    expect(l.subpaths[0]).toBe(g.subpaths[0]);
    expect(geometryBounds(heads)).toEqual({ x: 98, y: -5, width: 10, height: 10 }); // tip at 108, 5 wide per unit of 2
    expect(pointInGeometry(heads, { x: 107, y: 0 })).toBe(true);
    expect(pointInGeometry(heads, { x: 109, y: 0 })).toBe(false);
  });

  it('tip at end: the tip is on the end point and the line stops 4 widths before it, inside the head', () => {
    const { line: l, heads } = strokeWithArrowheads(line(0, 0, 100, 0), st({ arrowEnd: { shape: 'triangle', scale: 1 }, arrowPlacement: 'atEnd' }));
    expect(geometryBounds(heads)).toEqual({ x: 90, y: -5, width: 10, height: 10 });
    const p = l.subpaths[0].points;
    expect(p[0]).toMatchObject({ x: 0, y: 0 });
    expect(p[p.length - 1].x).toBeCloseTo(92, 6);
    // where the line stops the head is 2 units (4 px) wide each side: the 1 px half-width of the line is covered
    expect(pointInGeometry(heads, { x: 92.1, y: 1.9 })).toBe(true);
  });

  it('the start head points backwards; scale doubles the size; both ends shorten one line', () => {
    const { line: l, heads } = strokeWithArrowheads(line(0, 0, 100, 0), st({ arrowStart: { shape: 'triangle', scale: 2 }, arrowEnd: { shape: 'bar', scale: 1 }, arrowPlacement: 'atEnd' }));
    const b = geometryBounds(heads)!;
    expect(b.x).toBeCloseTo(0, 9); // start tip at 0, base at 20 (5 units × 2 × 2)
    expect(pointInGeometry(heads, { x: 19, y: 0 })).toBe(true);
    expect(pointInGeometry(heads, { x: 21, y: 0 })).toBe(false);
    expect(pointInGeometry(heads, { x: 99.5, y: 5.5 })).toBe(true); // bar: 1 unit thick, 3 units each side
    expect(subPathLength(l.subpaths[0])).toBeCloseTo(100 - 16 - 1, 6);
    expect(l.subpaths[0].points[0].x).toBeCloseTo(16, 6);
  });

  it('every shape covers the end of the line it sits on, in both placements', () => {
    for (const shape of ARROW_SHAPES)
      for (const arrowPlacement of ['extend', 'atEnd'] as const) {
        const { line: l, heads } = strokeWithArrowheads(line(0, 0, 100, 0), st({ arrowEnd: { shape, scale: 1 }, arrowPlacement }));
        const pts = l.subpaths[0].points;
        const end = pts[pts.length - 1];
        // the corners of the line's butt end lie inside the head
        expect(pointInGeometry(heads, { x: end.x - 0.01, y: 0.99 }), `${shape} ${arrowPlacement}`).toBe(true);
        expect(pointInGeometry(heads, { x: end.x - 0.01, y: -0.99 }), `${shape} ${arrowPlacement}`).toBe(true);
      }
  });

  it('closed subpaths get none; a path shorter than the heads keeps only the heads', () => {
    const sq: PathGeometry = { fillRule: 'nonzero', subpaths: [{ closed: true, points: [corner(0, 0), corner(10, 0), corner(10, 10)] }] };
    const r = strokeWithArrowheads(sq, st({ arrowEnd: { shape: 'circle', scale: 1 } }));
    expect(r.heads.subpaths).toEqual([]);
    expect(r.line).toEqual(sq);
    const short = strokeWithArrowheads(line(0, 0, 10, 0), st({ arrowStart: { shape: 'triangle', scale: 1 }, arrowEnd: { shape: 'triangle', scale: 1 }, arrowPlacement: 'atEnd' }));
    expect(short.line.subpaths).toEqual([]);
    expect(short.heads.subpaths.length).toBe(2);
  });

  it('on a curve the head points along the chord from where the line stops to the end', () => {
    // a quarter circle from (0,0) to (50,50), ending downwards
    const g: PathGeometry = { fillRule: 'nonzero', subpaths: [{ closed: false, points: [smooth(0, 0, 0, 0, 27.6, 0), smooth(50, 50, 50, 22.4, 50, 50)] }] };
    const extend = strokeWithArrowheads(g, st({ arrowEnd: { shape: 'triangle', scale: 1 } }));
    expect(pointInGeometry(extend.heads, { x: 50, y: 57.5 })).toBe(true); // straight down past the end: tip at y 58
    const atEnd = strokeWithArrowheads(g, st({ arrowEnd: { shape: 'triangle', scale: 1 }, arrowPlacement: 'atEnd' }));
    const b = geometryBounds(atEnd.heads)!;
    expect(b.y + b.height).toBeCloseTo(50, 1); // tip at the end point
    expect(b.x + b.width).toBeLessThan(55); // leans along the chord, not straight down from the tangent
  });
});

function engineWithLine(stroke: Partial<Stroke>) {
  const e = new EditorEngine();
  const doc = createDocument({ width: 300, height: 200 });
  const p = createPath(line(50, 100, 250, 100), { name: 'L', fills: [], strokes: [makeStroke(solid(rgba(0, 0, 0)), 4, stroke)] });
  const s = e.openDocument(insertNode(doc, p), new RenderResources(monoMeasurer));
  return { e, s, id: p.id };
}

describe('arrowheads in the editor', () => {
  it('paint bounds and hit testing include the heads', () => {
    const { s, id } = engineWithLine({ arrowEnd: { shape: 'triangle', scale: 1 } });
    const n = s.doc.nodes[id] as PathNode;
    const b = worldBounds(s.doc, id, s.res.measurer, true)!;
    expect(b.x + b.width).toBeGreaterThanOrEqual(250 + 16); // the tip is 4 × 4 beyond the end
    expect(hitNode(s, n, { x: 264, y: 100 }, 0.5)).toBe(true);
    expect(hitNode(s, n, { x: 250, y: 107 }, 0.5)).toBe(true); // a wing of the head (8 wide each side there), far from the line
    expect(hitNode(s, n, { x: 270, y: 100 }, 0.5)).toBe(false);
  });

  it('Outline Stroke turns the line and its heads into one filled shape, in one undo step', () => {
    const { e, s, id } = engineWithLine({ arrowStart: { shape: 'circle', scale: 1 }, arrowEnd: { shape: 'open', scale: 1 } });
    s.setSelection([id]);
    const before = s.history.entries().past.length;
    outlineStrokeOp(e);
    expect(s.history.entries().past.length).toBe(before + 1);
    const out = s.doc.nodes[s.selection[0]] as PathNode;
    expect(out.strokes.filter((x) => x.enabled)).toEqual([]);
    expect(out.fills.length).toBe(1);
    expect(pointInGeometry(out.geometry, { x: 150, y: 101 })).toBe(true); // the line
    // the start circle is centred on the end of the path (radius 2 units = 8)
    expect(pointInGeometry(out.geometry, { x: 43, y: 100 })).toBe(true);
    expect(pointInGeometry(out.geometry, { x: 50, y: 107 })).toBe(true);
    expect(pointInGeometry(out.geometry, { x: 50, y: 109 })).toBe(false);
    // the chevron at the other end: tip 1 unit beyond the end (x 254), arms back to x 238, 12.8 to each side
    expect(pointInGeometry(out.geometry, { x: 244.75, y: 95.2 })).toBe(true);
    expect(pointInGeometry(out.geometry, { x: 240, y: 100 - 6 })).toBe(false); // inside the notch: empty
  });

  it('SVG export draws the heads as filled shapes in the stroke colour and the shortened line as a stroke', async () => {
    const { s } = engineWithLine({ arrowEnd: { shape: 'square', scale: 1 }, arrowPlacement: 'atEnd' });
    const out = await exportSvg(s.doc, { measurer: monoMeasurer, rasters: new RasterStore(), assetBytes: () => undefined }, { region: { x: 0, y: 0, width: 300, height: 200 }, backgrounds: false, adjustments: 'omit' });
    // a square 4 units (16) a side with its front on the end of the path; the line stops at its centre
    expect(out.svg).toContain('<path d="M250 92L250 108L234 108L234 92Z" fill="rgb(0,0,0)"/>');
    expect(out.svg).toContain('<path d="M50 100L242 100" fill="none" stroke="rgb(0,0,0)" stroke-width="4"');
    expect(out.report.join(' ')).toContain('Arrowheads');
  });
});

describe('format v11', () => {
  it('the schema checks arrowhead shapes, scales and placement; v10 files migrate unchanged', () => {
    expect(FORMAT_VERSION).toBeGreaterThanOrEqual(11);
    const doc = (o: Record<string, unknown>) => insertNode(createDocument({ width: 50, height: 50 }), createPath(line(0, 0, 10, 0), { strokes: [{ ...makeStroke(solid(rgba(0, 0, 0)), 1), ...o } as Stroke] }));
    expect(checkDocumentSchema(doc({ arrowStart: { shape: 'diamond', scale: 1.5 }, arrowEnd: null, arrowPlacement: 'atEnd' }))).toEqual([]);
    expect(checkDocumentSchema(doc({}))).toEqual([]);
    expect(checkDocumentSchema(doc({ arrowEnd: { shape: 'harpoon', scale: 1 } })).length).toBeGreaterThan(0);
    expect(checkDocumentSchema(doc({ arrowEnd: { shape: 'triangle', scale: 0 } })).length).toBeGreaterThan(0);
    expect(checkDocumentSchema(doc({ arrowPlacement: 'middle' })).length).toBeGreaterThan(0);
    const v10 = { ...createDocument({ width: 10, height: 10 }), formatVersion: 10 } as Record<string, unknown>;
    const m = migrate(v10, 10);
    expect(m.applied[0]).toBe(10); // later migrations follow as the format grows
    expect({ ...m.doc, formatVersion: 10 }).toEqual(v10);
  });
});
