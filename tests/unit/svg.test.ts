// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { importSvg, parseTransform, SvgImportError } from '../../src/core/serialization/svgImport';
import { exportSvg } from '../../src/engine/render/svgExport';
import { createDocument, createPath, createText, createShape, createRaster, makeFill, makeStroke, solid } from '../../src/core/document/factory';
import { insertNode, updateNode, groupNodes } from '../../src/core/document/tree';
import { parseSvgPathData } from '../../src/core/geometry/svgPath';
import { monoMeasurer } from '../../src/engine/text/layout';
import { RasterStore, Surface } from '../../src/engine/raster/surface';
import type { PathNode } from '../../src/core/document/types';
import { encodePng } from '../../src/engine/raster/png';
import { unzlibSync } from 'fflate';

const sources = (rasters = new RasterStore()) => ({ measurer: monoMeasurer, rasters, assetBytes: () => undefined });

describe('SVG export', () => {
  it('exports real vector paths, gradients, text and blend modes (not a flattened image)', async () => {
    let doc = createDocument({ width: 200, height: 100 });
    const p = createPath(parseSvgPathData('M10 10C50 0 90 40 100 90L10 90Z'), {
      fills: [makeFill({ type: 'linear', stops: [{ offset: 0, color: { r: 255, g: 0, b: 0, a: 1 } }, { offset: 1, color: { r: 0, g: 0, b: 255, a: 0.5 } }], x1: 0, y1: 0, x2: 100, y2: 0 })],
      strokes: [makeStroke(solid({ r: 0, g: 0, b: 0, a: 1 }), 3, { dash: [4, 2] })],
    });
    doc = insertNode(doc, p);
    doc = updateNode(doc, p.id, { blendMode: 'multiply', opacity: 0.8 });
    doc = insertNode(doc, createText('繁體 Hi', { style: { fontSize: 20, fontWeight: 700 } }));
    const r = await exportSvg(doc, sources(), { region: { x: 0, y: 0, width: 200, height: 100 }, backgrounds: true, adjustments: 'omit' });
    expect(r.svg).toContain('<path d="M10 10C50 0 90 40 100 90L10 90Z"');
    expect(r.svg).toContain('<linearGradient');
    expect(r.svg).toContain('stop-opacity="0.5"');
    expect(r.svg).toContain('stroke-dasharray="4 2"');
    expect(r.svg).toContain('mix-blend-mode:multiply');
    expect(r.svg).toContain('opacity="0.8"');
    // one <text> per styled run: the words stay whole, each character keeps its exact x
    const m = /<text x="([\d. -]+)" y="[\d.-]+"[^>]*font-weight="700"[^>]*>繁體 Hi<\/text>/.exec(r.svg);
    expect(m).toBeTruthy();
    expect(m![1].trim().split(' ')).toHaveLength(5);
    expect(r.svg).toContain('font-weight="700"');
    expect(r.svg).not.toContain('<image');
    expect(r.stats.paths).toBe(1);
    // parses as XML
    const xml = new DOMParser().parseFromString(r.svg, 'image/svg+xml');
    expect(xml.getElementsByTagName('parsererror').length).toBe(0);
  });

  it('embeds pixel layers as PNG and reports it; omits adjustment layers with a report', async () => {
    let doc = createDocument({ width: 50, height: 50 });
    const store = new RasterStore();
    const s = new Surface(50, 50);
    s.writeRect(5, 5, 10, 10, new Uint8ClampedArray(400).fill(255));
    store.set('r', s);
    doc = { ...doc, rasters: { r: { id: 'r', width: 50, height: 50, channels: 4 } } };
    doc = insertNode(doc, createRaster('r', 50, 50));
    const { createAdjustmentLayer } = await import('../../src/core/document/factory');
    doc = insertNode(doc, createAdjustmentLayer({ kind: 'invert' }));
    const r = await exportSvg(doc, sources(store), { region: { x: 0, y: 0, width: 50, height: 50 }, backgrounds: false, adjustments: 'omit' });
    expect(r.svg).toContain('<image href="data:image/png;base64,');
    expect(r.svg).toContain('x="5" y="5" width="10" height="10"');
    expect(r.report.some((x) => x.includes('Adjustment layer'))).toBe(true);
  });

  it('exports vector masks as clipPath and clipping groups as alpha masks', async () => {
    let doc = createDocument({ width: 100, height: 100 });
    const base = createShape({ kind: 'ellipse', cx: 50, cy: 50, rx: 40, ry: 40 });
    const top = createShape({ kind: 'rect', x: 0, y: 0, width: 100, height: 50, radius: 0 });
    doc = insertNode(doc, base);
    doc = insertNode(doc, top);
    doc = updateNode(doc, top.id, { clipped: true });
    doc = updateNode(doc, base.id, { vectorMask: { geometry: parseSvgPathData('M0 0H60V100H0Z'), enabled: true, inverted: false } });
    const r = await exportSvg(doc, sources(), { region: { x: 0, y: 0, width: 100, height: 100 }, backgrounds: false, adjustments: 'omit' });
    expect(r.svg).toContain('<clipPath');
    expect(r.svg).toContain('mask-type="alpha"');
  });

  it('hidden layers are not exported and the canvas size follows the region', async () => {
    let doc = createDocument({ width: 100, height: 100 });
    const a = createShape({ kind: 'rect', x: 0, y: 0, width: 10, height: 10, radius: 0 }, { name: 'visible-one' });
    const b = createShape({ kind: 'rect', x: 20, y: 0, width: 10, height: 10, radius: 0 }, { name: 'hidden-one' });
    doc = insertNode(insertNode(doc, a), b);
    doc = updateNode(doc, b.id, { visible: false });
    const r = await exportSvg(doc, sources(), { region: { x: 0, y: 0, width: 120, height: 80 }, backgrounds: false, adjustments: 'omit' });
    expect(r.svg).toContain('visible-one');
    expect(r.svg).not.toContain('hidden-one');
    expect(r.svg).toContain('width="120" height="80"');
  });

  it('export → import round-trip keeps editable paths', async () => {
    let doc = createDocument({ width: 100, height: 100 });
    const rect = createShape({ kind: 'rect', x: 10, y: 20, width: 30, height: 40, radius: 0 });
    doc = insertNode(doc, rect);
    const { doc: d2 } = groupNodes(doc, [rect.id]);
    const r = await exportSvg(d2, sources(), { region: { x: 0, y: 0, width: 100, height: 100 }, backgrounds: false, adjustments: 'omit' });
    const imp = importSvg(r.svg);
    const paths = imp.nodes.filter((n) => n.type === 'path') as PathNode[];
    expect(paths.length).toBe(2); // fill path + stroke path
    const xs = paths[0].geometry.subpaths[0].points.map((p) => p.x);
    expect(Math.min(...xs)).toBeCloseTo(10);
    expect(Math.max(...xs)).toBeCloseTo(40);
  });
});

describe('SVG import & sanitization', () => {
  it('converts shapes, groups, transforms, styles and gradients', () => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100" viewBox="0 0 100 50">
      <defs><linearGradient id="g"><stop offset="0" stop-color="red"/><stop offset="100%" stop-color="#00f" stop-opacity=".5"/></linearGradient></defs>
      <g transform="translate(10 5)" style="fill:#336699;stroke:black;stroke-width:2">
        <rect x="0" y="0" width="20" height="10" rx="2"/>
        <circle cx="40" cy="10" r="5" fill="url(#g)"/>
        <polygon points="0,20 10,30 0,30"/>
        <path d="M0 40 L20 40" fill="none" stroke-dasharray="2 1"/>
      </g>
      <text x="5" y="45" font-size="8" font-weight="bold">Hello 你好</text>
    </svg>`;
    const r = importSvg(svg);
    expect(r.width).toBe(200);
    expect(r.nodes[0].transform[0]).toBeCloseTo(2);
    const paths = r.nodes.filter((n) => n.type === 'path') as PathNode[];
    expect(paths.length).toBe(4);
    const circle = paths[1];
    expect(circle.fills[0].paint.type).toBe('linear');
    expect(paths[0].fills[0].paint).toEqual({ type: 'solid', color: { r: 0x33, g: 0x66, b: 0x99, a: 1 } });
    expect(paths[3].strokes[0].dash).toEqual([2, 1]);
    const text = r.nodes.find((n) => n.type === 'text');
    expect(text && text.type === 'text' && text.runs[0].text).toBe('Hello 你好');
    expect(text && text.type === 'text' && text.runs[0].style.fontWeight).toBe(700);
  });

  it('removes scripts, event handlers, foreignObject and external references', () => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink">
      <script>alert(1)</script>
      <rect width="10" height="10" onclick="alert(2)" onload="evil()"/>
      <foreignObject><div xmlns="http://www.w3.org/1999/xhtml">x</div></foreignObject>
      <image href="https://evil.example/track.png" width="10" height="10"/>
      <image xlink:href="file:///etc/passwd" width="10" height="10"/>
      <rect width="5" height="5" style="fill:url(https://evil.example/x)"/>
    </svg>`;
    const r = importSvg(svg);
    expect(r.report.join(' ')).toMatch(/Scripts were removed/);
    expect(r.report.join(' ')).toMatch(/Event-handler/);
    expect(r.report.join(' ')).toMatch(/External references/);
    expect(r.images.length).toBe(0);
    expect(JSON.stringify(r.nodes)).not.toMatch(/alert|evil|passwd/);
  });

  it('keeps embedded data: images', () => {
    const png = encodePng(1, 1, new Uint8Array([255, 0, 0, 255]));
    const b64 = btoa(String.fromCharCode(...png));
    const r = importSvg(`<svg xmlns="http://www.w3.org/2000/svg"><image x="3" y="4" width="10" height="10" href="data:image/png;base64,${b64}"/></svg>`);
    expect(r.images.length).toBe(1);
    expect(r.images[0].mime).toBe('image/png');
    expect(Array.from(r.images[0].bytes.slice(1, 4))).toEqual([0x50, 0x4e, 0x47]);
  });

  it('rejects malformed XML, entity declarations, and guards recursive <use>', () => {
    expect(() => importSvg('<svg><rect></svg>')).toThrow(SvgImportError);
    expect(() => importSvg('<?xml version="1.0"?><!DOCTYPE svg [<!ENTITY a "aaaa">]><svg/>')).toThrow(/entit/);
    const r = importSvg(`<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><g id="a"><use href="#a"/><rect width="1" height="1"/></g></svg>`);
    expect(r.nodes.filter((n) => n.type === 'path').length).toBe(1);
  });

  it('parses transform lists', () => {
    const m = parseTransform('translate(10,20) scale(2) rotate(90)');
    expect(m[0]).toBeCloseTo(0);
    expect(m[1]).toBeCloseTo(2);
    expect(m[4]).toBeCloseTo(10);
  });
});

describe('PNG encoder', () => {
  it('produces a valid PNG structure that decompresses to filtered scanlines', () => {
    const data = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
    const png = encodePng(2, 1, data, 4);
    expect(Array.from(png.slice(0, 8))).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    // find IDAT
    const dv = new DataView(png.buffer);
    let o = 8;
    let idat: Uint8Array | null = null;
    while (o < png.length) {
      const len = dv.getUint32(o);
      const type = String.fromCharCode(...png.slice(o + 4, o + 8));
      if (type === 'IDAT') idat = png.slice(o + 8, o + 8 + len);
      o += 12 + len;
    }
    const raw = unzlibSync(idat!);
    expect(Array.from(raw)).toEqual([1, 1, 2, 3, 4, 4, 4, 4, 4]);
  });
});
