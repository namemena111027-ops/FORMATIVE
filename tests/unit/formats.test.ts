import { describe, expect, it } from 'vitest';
import { parsePsdToDocument, PsdError } from '../../src/features/psdImport';
import { exportPdf } from '../../src/features/pdfExport';
import { DocSession } from '../../src/app/session';
import { RenderResources } from '../../src/engine/render/resources';
import { monoMeasurer } from '../../src/engine/text/layout';
import { createDocument, createShape, makeFill, makeStroke, solid, rgba } from '../../src/core/document/factory';
import { insertNode, updateNode } from '../../src/core/document/tree';
import { unzlibSync } from 'fflate';

/** Build a small, valid 8-bit RGB PSD: two layers (one in a group, one with a mask) + flattened data. */
function buildPsd(): Uint8Array {
  const out: number[] = [];
  const u8 = (v: number) => out.push(v & 255);
  const u16 = (v: number) => out.push((v >> 8) & 255, v & 255);
  const u32 = (v: number) => out.push((v >>> 24) & 255, (v >> 16) & 255, (v >> 8) & 255, v & 255);
  const str = (s: string) => [...s].forEach((c) => u8(c.charCodeAt(0)));
  const W = 4, H = 2;
  str('8BPS'); u16(1); for (let i = 0; i < 6; i++) u8(0); u16(3); u32(H); u32(W); u16(8); u16(3);
  u32(0); // color mode data
  u32(0); // image resources
  // layer records (bottom → top): [divider(3), layer "Red" in group, group header(1), layer "Blue" with mask]
  const layers: Array<{ name: string; rect: [number, number, number, number]; section?: number; color?: [number, number, number]; mask?: boolean; blend?: string; opacity?: number }> = [
    { name: '</Layer group>', rect: [0, 0, 0, 0], section: 3 },
    { name: 'Red', rect: [0, 0, 2, 4], color: [255, 0, 0], blend: 'mul ', opacity: 128 },
    { name: 'Folder', rect: [0, 0, 0, 0], section: 1 },
    { name: 'Blue', rect: [0, 0, 1, 2], color: [0, 0, 255], mask: true },
  ];
  const rec: number[] = [];
  const recPush = (fn: () => void) => {
    const save = out.length;
    fn();
    rec.push(...out.splice(save));
  };
  const chData: number[] = [];
  for (const l of layers) {
    const [t, lft, b, r] = l.rect;
    const w = r - lft, h = b - t;
    const chans = l.color ? [0, 1, 2, -1, ...(l.mask ? [-2] : [])] : [];
    recPush(() => {
      u32(t); u32(lft); u32(b); u32(r);
      u16(chans.length);
      for (const c of chans) {
        u16(c & 0xffff);
        const n = c === -2 ? 2 + 1 * 1 : 2 + w * h;
        u32(n);
      }
      str('8BIM'); str(l.blend ?? 'norm'); u8(l.opacity ?? 255); u8(0); u8(0); u8(0);
      const extra: number[] = [];
      const save = out.length;
      if (l.mask) { u32(20); u32(0); u32(0); u32(1); u32(1); u8(255); u8(0); u16(0); } else u32(0);
      u32(0); // blending ranges
      const nm = l.name.slice(0, 31);
      u8(nm.length); str(nm); while ((nm.length + 1 + (out.length - save - (l.mask ? 24 : 4) - 4 - 0)) % 4 !== 0 && false) u8(0);
      const pad = (4 - ((nm.length + 1) % 4)) % 4; for (let i = 0; i < pad; i++) u8(0);
      if (l.section) { str('8BIM'); str('lsct'); u32(4); u32(l.section); }
      extra.push(...out.splice(save));
      u32(extra.length); out.push(...extra);
    });
    for (const c of chans) {
      if (c === -2) { chData.push(0, 0, 0); continue; } // raw 1×1 mask value 0 (hidden)
      chData.push(0, 0);
      for (let i = 0; i < w * h; i++) chData.push(c === -1 ? 255 : l.color![c]);
    }
  }
  const li: number[] = [];
  const s1 = out.length; u16(layers.length); li.push(...out.splice(s1));
  li.push(...rec, ...chData);
  if (li.length % 2) li.push(0);
  const lm: number[] = [];
  const s2 = out.length; u32(li.length); lm.push(...out.splice(s2), ...li);
  const s3 = out.length; u32(0); lm.push(...out.splice(s3)); // global mask info
  u32(lm.length); out.push(...lm);
  // merged image (raw)
  u16(0); for (let c = 0; c < 3; c++) for (let i = 0; i < W * H; i++) u8(c === 0 ? 200 : 50);
  return new Uint8Array(out);
}

describe('PSD import (partial, §14.4)', () => {
  it('reads layers, groups, blend mode, opacity and masks as editable layers', () => {
    const { doc, res, report } = parsePsdToDocument(buildPsd(), 'test.psd');
    const nodes = Object.values(doc.nodes);
    const rasters = nodes.filter((n) => n.type === 'raster');
    expect(rasters.map((n) => n.name).sort()).toEqual(['Blue', 'Red']);
    const red = rasters.find((n) => n.name === 'Red')!;
    expect(red.blendMode).toBe('multiply');
    expect(red.opacity).toBeCloseTo(128 / 255);
    expect(doc.nodes[red.parent!].type).toBe('group');
    expect(doc.nodes[red.parent!].name).toBe('Folder');
    const blue = rasters.find((n) => n.name === 'Blue')!;
    expect(blue.mask).toBeTruthy();
    const surf = res.rasters.get(red.type === 'raster' ? red.rasterId : '')!;
    expect(surf.getPixel(0, 0)).toEqual([255, 0, 0, 255]);
    expect(report.join(' ')).toMatch(/Imported 2 PSD layer/);
  });

  it('rejects unsupported variants honestly', () => {
    const bad = buildPsd();
    bad[23] = 16; // depth 16
    expect(() => parsePsdToDocument(bad, 'x.psd')).toThrow(PsdError);
    const cmyk = buildPsd();
    cmyk[25] = 4;
    expect(() => parsePsdToDocument(cmyk, 'x.psd')).toThrow(/RGB/);
    expect(() => parsePsdToDocument(buildPsd().slice(0, 40), 'x.psd')).toThrow(/truncated|damaged/);
  });
});

describe('PDF export (§14.6)', () => {
  it('writes one page per artboard at physical size with real vector operators', async () => {
    let doc = createDocument({ width: 300, height: 150, ppi: 150 });
    doc = { ...doc, artboards: [...doc.artboards, { ...doc.artboards[0], id: 'ab2', name: 'B', x: 400 }] };
    const r = createShape({ kind: 'rect', x: 10, y: 10, width: 100, height: 50, radius: 0 }, { fills: [makeFill(solid(rgba(255, 0, 0)))], strokes: [makeStroke(solid(rgba(0, 0, 255)), 4, { dash: [6, 2] })] });
    doc = insertNode(doc, r);
    doc = updateNode(doc, r.id, { blendMode: 'multiply', opacity: 0.5 });
    const s = new DocSession(doc, new RenderResources(monoMeasurer));
    const { bytes, report } = await exportPdf(s);
    const text = Buffer.from(bytes).toString('latin1');
    expect(text.startsWith('%PDF-1.4')).toBe(true);
    expect(text).toContain('/Count 2');
    // 300 px at 150 ppi = 2 in = 144 pt
    expect(text).toContain('/MediaBox [0 0 144 72]');
    expect(text).toContain('/BM /Multiply');
    expect(text.trimEnd().endsWith('%%EOF')).toBe(true);
    // decompress the first content stream and check vector path operators
    const m = /stream\n([\s\S]*?)\nendstream/.exec(text)!;
    const raw = unzlibSync(Uint8Array.from(m[1], (c) => c.charCodeAt(0)));
    const ops = new TextDecoder().decode(raw);
    expect(ops).toMatch(/ m\n/);
    expect(ops).toMatch(/ l\n/);
    expect(ops).toContain(' rg');
    expect(ops).toContain('[6 2] 0 d');
    expect(report).toEqual([]);
  });
});
