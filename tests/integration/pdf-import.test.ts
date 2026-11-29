/**
 * IO-15: PDF import. Inputs come from our own PDF export (round trip) and
 * from an independent producer (cairo, via rsvg-convert), plus damaged,
 * encrypted and non-PDF files. Every imported document must pass the schema
 * and the scene-graph invariants (i.e. it can be saved and reopened).
 */
import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exportPdf } from '../../src/features/pdfExport';
import { parsePdfToDocument, pdfToDocument, PdfError } from '../../src/features/pdfImport';
import { DocSession } from '../../src/app/session';
import { RenderResources } from '../../src/engine/render/resources';
import { monoMeasurer } from '../../src/engine/text/layout';
import { createDocument, createPath, createShape, makeFill, makeStroke, solid, rgba } from '../../src/core/document/factory';
import { insertNode, updateNode, validateDocument } from '../../src/core/document/tree';
import { rectSubPath, } from '../../src/core/geometry/shapes';
import { geometryBounds, transformGeometry } from '../../src/core/geometry/path';
import { worldMatrix } from '../../src/core/document/tree';
import { checkDocumentSchema } from '../../src/core/serialization/schema';
import { sha256Hex } from '../../src/core/serialization/hash';
import { has } from '../helpers/images';
import type { FormativeDocument, PathNode, TextNode } from '../../src/core/document/types';

const dir = mkdtempSync(join(tmpdir(), 'formative-pdfimp-'));

function pathsOf(d: FormativeDocument) {
  return Object.values(d.nodes).filter((n): n is PathNode => n.type === 'path');
}
function worldBox(d: FormativeDocument, n: PathNode) {
  return geometryBounds(transformGeometry(n.geometry, worldMatrix(d, n.id)))!;
}
async function valid(bytes: Uint8Array, name = 'x.pdf') {
  const r = await pdfToDocument(bytes, name, monoMeasurer, sha256Hex);
  expect(checkDocumentSchema(r.doc)).toEqual([]);
  expect(validateDocument(r.doc)).toEqual([]);
  return r;
}

async function referencePdf(): Promise<Uint8Array> {
  let doc = createDocument({ width: 200, height: 240, ppi: 72 });
  const rect = (x: number, y: number, w: number, h: number, c: ReturnType<typeof rgba>) => createShape({ kind: 'rect', x, y, width: w, height: h, radius: 0 }, { fills: [makeFill(solid(c))], strokes: [] });
  const red = rect(10, 10, 80, 80, rgba(255, 0, 0));
  const cyan = rect(150, 10, 40, 80, rgba(0, 255, 255));
  const grey = rect(10, 110, 80, 80, rgba(0, 0, 0));
  doc = insertNode(insertNode(insertNode(doc, red), cyan), grey);
  doc = updateNode(doc, cyan.id, { blendMode: 'multiply' });
  doc = updateNode(doc, grey.id, { opacity: 0.5 });
  const frame = createPath({ subpaths: [rectSubPath(110, 110, 80, 80), rectSubPath(130, 130, 40, 40)], fillRule: 'evenodd' }, { fills: [makeFill(solid(rgba(0, 0, 255)))], strokes: [] });
  const curve = createPath({ fillRule: 'nonzero', subpaths: [{ closed: false, points: [{ x: 10, y: 215, inX: 10, inY: 215, outX: 60, outY: 195, kind: 'corner' }, { x: 190, y: 215, inX: 140, inY: 235, outX: 190, outY: 215, kind: 'corner' }] }] }, { fills: [], strokes: [makeStroke(solid(rgba(0, 0, 0)), 4, { dash: [20, 10], cap: 'round' })] });
  doc = insertNode(insertNode(doc, frame), curve);
  return (await exportPdf(new DocSession(doc, new RenderResources(monoMeasurer)))).bytes;
}

describe('PDF import (IO-15)', () => {
  it('round trip of our own PDF export: geometry, colours, blend, opacity, fill rule, curves, dashes', async () => {
    const r = await valid(await referencePdf());
    expect(r.pages).toBe(1);
    expect([r.doc.artboards[0].width, r.doc.artboards[0].height]).toEqual([200, 240]);
    const ps = pathsOf(r.doc);
    // 5 objects + the artboard's white background, which our export draws as a rectangle
    expect(ps.length).toBe(6);
    const byColor = (red: number, g: number, b: number) => ps.find((p) => { const c = (p.fills[0]?.paint as { color?: { r: number; g: number; b: number } })?.color; return c && Math.round(c.r) === red && Math.round(c.g) === g && Math.round(c.b) === b; });
    const red = byColor(255, 0, 0)!;
    const bx = worldBox(r.doc, red);
    expect([bx.x, bx.y, bx.width, bx.height].map((v) => Math.round(v * 100) / 100)).toEqual([10, 10, 80, 80]);
    expect(byColor(0, 255, 255)!.blendMode).toBe('multiply');
    expect(byColor(0, 0, 0)!.fills[0].opacity).toBeCloseTo(0.5, 3);
    const frame = byColor(0, 0, 255)!;
    expect(frame.geometry.fillRule).toBe('evenodd');
    expect(frame.geometry.subpaths).toHaveLength(2);
    const curve = ps.find((p) => p.strokes.length && !p.fills.length)!;
    expect(curve.strokes[0].dash).toEqual([20, 10]);
    expect(curve.strokes[0].cap).toBe('round');
    expect(curve.strokes[0].width).toBeCloseTo(4);
    // the Bézier handles survive exactly
    const pts = curve.geometry.subpaths[0].points.map((p) => [p.x, p.y, p.outX, p.outY, p.inX, p.inY].map((v) => Math.round(v * 100) / 100));
    expect(pts[0].slice(0, 4)).toEqual([10, 215, 60, 195]);
    expect([pts[1][0], pts[1][1], pts[1][4], pts[1][5]]).toEqual([190, 215, 140, 235]);
  });

  it.skipIf(!has('rsvg-convert'))('reads PDFs written by an independent producer (cairo): object streams, compression, text with ToUnicode', async () => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="200" viewBox="0 0 300 200">
      <rect x="20" y="20" width="100" height="60" fill="#ff0000"/>
      <circle cx="200" cy="60" r="40" fill="#00aa00" fill-opacity="0.5"/>
      <path d="M20 120 L280 120 L150 190 Z M120 140 L180 140 L150 170 Z" fill="#0000ff" fill-rule="evenodd"/>
      <text x="20" y="110" font-family="DejaVu Sans, sans-serif" font-size="16" fill="#333333">Hello PDF</text>
    </svg>`;
    writeFileSync(join(dir, 'cairo.svg'), svg);
    execFileSync('rsvg-convert', ['-f', 'pdf', '-o', join(dir, 'cairo.pdf'), join(dir, 'cairo.svg')]);
    const bytes = new Uint8Array(readFileSync(join(dir, 'cairo.pdf')));
    const r = await valid(bytes, 'cairo.pdf');
    // rsvg-convert writes PDFs in pt at 0.75 × px
    const ab = r.doc.artboards[0];
    expect(Math.round(ab.width)).toBe(225);
    expect(Math.round(ab.height)).toBe(150);
    const ps = pathsOf(r.doc);
    const red = ps.find((p) => { const c = (p.fills[0]?.paint as { color?: { r: number; g: number } })?.color; return c && c.r > 250 && c.g < 5; })!;
    expect(red).toBeTruthy();
    const b = worldBox(r.doc, red);
    expect([b.x, b.y, b.width, b.height].map((v) => Math.round(v))).toEqual([15, 15, 75, 45]);
    const green = ps.find((p) => { const c = (p.fills[0]?.paint as { color?: { r: number; g: number } })?.color; return c && c.g > 160 && c.r < 5; })!;
    expect(green.fills[0].opacity).toBeCloseTo(0.5, 2);
    expect(green.geometry.subpaths[0].points.some((p) => p.outX !== p.x || p.outY !== p.y)).toBe(true); // a real curve, not a polygon
    const blue = ps.find((p) => { const c = (p.fills[0]?.paint as { color?: { b: number; r: number } })?.color; return c && c.b > 250 && c.r < 5; })!;
    expect(blue.geometry.fillRule).toBe('evenodd');
    const texts = Object.values(r.doc.nodes).filter((n): n is TextNode => n.type === 'text');
    expect(texts.map((t) => t.runs.map((x) => x.text).join('')).join(' ')).toContain('Hello');
  });

  it('recovers from a damaged cross-reference table; refuses encrypted and non-PDF files', async () => {
    const good = await referencePdf();
    const text = Buffer.from(good).toString('latin1');
    const broken = Buffer.from(text.replace(/startxref\s+\d+/, 'startxref\n999999'), 'latin1');
    const r = await valid(new Uint8Array(broken));
    expect(pathsOf(r.doc).length).toBe(6);
    expect(r.report.join(' ')).toMatch(/damaged/);
    const enc = Buffer.from(text.replace('/Root', '/Encrypt 99 0 R /Root'), 'latin1');
    expect(() => parsePdfToDocument(new Uint8Array(enc), 'e.pdf', monoMeasurer)).toThrow(PdfError);
    expect(() => parsePdfToDocument(new TextEncoder().encode('hello world'), 'n.pdf', monoMeasurer)).toThrow(/Not a PDF/);
  });
});
