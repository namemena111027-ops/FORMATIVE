/**
 * §14.4 / §87: PSD import checked against files written by an independent
 * implementation (ag-psd, MIT, dev dependency only) rather than only by our
 * own test helper. ag-psd writes RLE-compressed channels, Unicode layer names,
 * section dividers, layer masks and the merged image the way Photoshop does.
 */
import { describe, expect, it } from 'vitest';
import { writePsdUint8Array, type Psd, type Layer } from 'ag-psd';
import { parsePsdToDocument } from '../../src/features/psdImport';
import type { RasterNode } from '../../src/core/document/types';

const W = 64, H = 48;

function solid(w: number, h: number, rgba: [number, number, number, number]) {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) data.set(rgba, i * 4);
  return { width: w, height: h, data } as unknown as ImageData;
}

function gray(w: number, h: number, f: (x: number, y: number) => number) {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data.set([f(x, y), f(x, y), f(x, y), 255], (y * w + x) * 4);
  return { width: w, height: h, data } as unknown as ImageData;
}

function build(): Uint8Array {
  const background: Layer = { name: 'Background 背景', top: 0, left: 0, bottom: H, right: W, imageData: solid(W, H, [255, 255, 255, 255]) };
  const red: Layer = { name: 'Red ★', top: 4, left: 6, bottom: 24, right: 36, opacity: 0.5, blendMode: 'multiply', imageData: solid(30, 20, [255, 0, 0, 255]) };
  const masked: Layer = {
    name: 'Masked',
    top: 10, left: 10, bottom: 40, right: 50,
    imageData: solid(40, 30, [0, 0, 255, 255]),
    // left half visible, right half hidden
    mask: { top: 10, left: 10, bottom: 40, right: 50, defaultColor: 0, imageData: gray(40, 30, (x) => (x < 20 ? 255 : 0)) },
  };
  const clipped: Layer = { name: 'Clipped', top: 10, left: 10, bottom: 40, right: 50, clipping: true, imageData: solid(40, 30, [0, 255, 0, 128]) };
  const hidden: Layer = { name: 'Hidden', top: 0, left: 0, bottom: 8, right: 8, hidden: true, imageData: solid(8, 8, [0, 0, 0, 255]) };
  const group: Layer = { name: 'Group 群組', opened: true, children: [masked, clipped] };
  const psd: Psd = { width: W, height: H, children: [background, red, group, hidden], imageData: solid(W, H, [255, 255, 255, 255]) };
  return writePsdUint8Array(psd, { generateThumbnail: false, noBackground: false });
}

describe('PSD written by ag-psd (independent writer)', () => {
  it('imports layers, names, hierarchy, blend, opacity, visibility, clipping and masks', () => {
    const { doc, res, report } = parsePsdToDocument(build(), 'independent.psd');
    expect(doc.artboards[0].width).toBe(W);
    expect(doc.artboards[0].height).toBe(H);
    const all = Object.values(doc.nodes);
    const byName = (n: string) => all.find((x) => x.name === n)!;
    for (const n of ['Background 背景', 'Red ★', 'Masked', 'Clipped', 'Hidden', 'Group 群組']) expect(byName(n), n).toBeTruthy();

    const red = byName('Red ★') as RasterNode;
    expect(red.type).toBe('raster');
    expect(red.blendMode).toBe('multiply');
    expect(red.opacity).toBeCloseTo(0.5, 2);
    expect(red.transform[4]).toBe(6);
    expect(red.transform[5]).toBe(4);
    expect(res.rasters.get(red.rasterId)!.getPixel(0, 0)).toEqual([255, 0, 0, 255]);

    const group = byName('Group 群組');
    expect(group.type).toBe('group');
    const masked = byName('Masked') as RasterNode;
    const clipped = byName('Clipped') as RasterNode;
    expect(masked.parent).toBe(group.id);
    expect(clipped.parent).toBe(group.id);
    expect(clipped.clipped).toBe(true);
    expect(res.rasters.get(clipped.rasterId)!.getPixel(5, 5)).toEqual([0, 255, 0, 128]);
    // stacking order inside the group: base then clipped layer above it
    const kids = (group as unknown as { children: string[] }).children;
    expect(kids.indexOf(masked.id)).toBeLessThan(kids.indexOf(clipped.id));

    expect(masked.mask).toBeTruthy();
    const m = masked.mask!;
    const ms = res.rasters.get(m.rasterId)!;
    // mask pixel coordinates are relative to the mask rect
    expect(ms.getPixel(5, 5)[0]).toBe(255);
    expect(ms.getPixel(30, 5)[0]).toBe(0);

    expect(byName('Hidden').visible).toBe(false);
    // order of root children: background at the bottom, hidden on top
    const root = doc.nodes[doc.rootId] as unknown as { children: string[] };
    const names = root.children.map((id) => doc.nodes[id].name);
    expect(names).toEqual(['Background 背景', 'Red ★', 'Group 群組', 'Hidden']);
    expect(report.join(' ')).toMatch(/Imported 5 PSD layer/);
  });
});
