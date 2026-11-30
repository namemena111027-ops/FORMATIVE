import { describe, expect, it } from 'vitest';
import { gaussianBlur, boxBlur, motionBlur, sharpen, unsharpMask, highPass, addNoise, median, denoise, gaussianKernel, radialBlur, maskBlend } from '../../src/engine/filters/filters';
import { applyAdjustment, curveLut } from '../../src/engine/filters/adjustments';
import { defaultAdjustment } from '../../src/core/document/factory';
import { resample } from '../../src/engine/raster/resample';
import { perspectiveWarp, DisplacementField, homographyFromPoints, applyHomography } from '../../src/engine/raster/warp';
import type { PixelBuffer } from '../../src/engine/raster/surface';

function img(w: number, h: number, f: (x: number, y: number) => [number, number, number, number]): PixelBuffer {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data.set(f(x, y), (y * w + x) * 4);
  return { width: w, height: h, channels: 4, data };
}
const px = (b: PixelBuffer, x: number, y: number) => Array.from(b.data.subarray((y * b.width + x) * 4, (y * b.width + x) * 4 + 4));
const variance = (b: PixelBuffer) => {
  let s = 0, s2 = 0;
  const n = b.width * b.height;
  for (let i = 0; i < n; i++) { s += b.data[i * 4]; s2 += b.data[i * 4] ** 2; }
  return s2 / n - (s / n) ** 2;
};

const edge = img(40, 40, (x) => (x < 20 ? [0, 0, 0, 255] : [255, 255, 255, 255]));

describe('filters', () => {
  it('gaussian kernel is normalized', () => {
    const k = gaussianKernel(3);
    expect(k.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 6);
  });

  it('gaussian blur really changes pixels, preserves flat areas, and is monotonic across an edge', () => {
    const b = gaussianBlur(edge, 3);
    expect(px(b, 2, 20)).toEqual([0, 0, 0, 255]);
    expect(px(b, 37, 20)).toEqual([255, 255, 255, 255]);
    const row = Array.from({ length: 40 }, (_, x) => px(b, x, 20)[0]);
    for (let x = 1; x < 40; x++) expect(row[x]).toBeGreaterThanOrEqual(row[x - 1]);
    expect(row[19]).toBeGreaterThan(50);
    expect(row[19]).toBeLessThan(205);
  });

  it('large radius uses recursive gaussian and stays symmetric', () => {
    const b = gaussianBlur(edge, 12);
    const l = px(b, 19, 20)[0], r = px(b, 20, 20)[0];
    expect(Math.abs(l + r - 255)).toBeLessThanOrEqual(4);
  });

  it('blur premultiplies: transparent neighbours do not darken edges', () => {
    const red = img(20, 20, (x) => (x < 10 ? [255, 0, 0, 255] : [0, 0, 0, 0]));
    const b = gaussianBlur(red, 2, 'transparent');
    const p = px(b, 10, 10);
    expect(p[3]).toBeGreaterThan(0);
    expect(p[0]).toBeGreaterThanOrEqual(250); // still pure red, no black fringe
  });

  it('box, motion, radial blur and sharpen operate on data', () => {
    expect(px(boxBlur(edge, 2), 20, 5)[0]).toBeGreaterThan(0);
    const mb = motionBlur(edge, 0, 10);
    expect(px(mb, 20, 5)[0]).toBeGreaterThan(0);
    expect(px(mb, 20, 5)[0]).toBeLessThan(255);
    const vert = motionBlur(edge, 90, 10);
    expect(px(vert, 15, 20)).toEqual([0, 0, 0, 255]); // vertical blur doesn't cross a vertical edge
    const rb = radialBlur(img(30, 30, (x, y) => ((x + y) % 2 ? [255, 255, 255, 255] : [0, 0, 0, 255])), 20, 'spin');
    expect(variance(rb)).toBeGreaterThan(0);
    const sh = sharpen(gaussianBlur(edge, 1));
    expect(px(sh, 19, 5)[0]).toBeLessThan(px(gaussianBlur(edge, 1), 19, 5)[0]);
  });

  it('unsharp mask increases local contrast; high pass centres at 128', () => {
    const soft = gaussianBlur(edge, 2);
    const us = unsharpMask(soft, 150, 2, 0);
    expect(px(us, 18, 5)[0]).toBeLessThan(px(soft, 18, 5)[0]);
    expect(px(us, 21, 5)[0]).toBeGreaterThan(px(soft, 21, 5)[0]);
    const hp = highPass(edge, 2);
    expect(px(hp, 2, 2)[0]).toBe(128);
  });

  it('noise is deterministic per seed; median & denoise reduce it', () => {
    const flat = img(30, 30, () => [128, 128, 128, 255]);
    const n1 = addNoise(flat, 20, { seed: 5, monochrome: true });
    const n2 = addNoise(flat, 20, { seed: 5, monochrome: true });
    expect(n1.data).toEqual(n2.data);
    expect(variance(n1)).toBeGreaterThan(50);
    expect(variance(median(n1, 2))).toBeLessThan(variance(n1));
    expect(variance(denoise(n1, 40, 2))).toBeLessThan(variance(n1));
  });

  it('mask blend limits a filter to the selection', () => {
    const b = gaussianBlur(edge, 3);
    const mask = new Uint8Array(40 * 40);
    const m = maskBlend(edge, b, mask);
    expect(m.data).toEqual(edge.data);
  });
});

describe('adjustments', () => {
  const gray = () => img(1, 3, (_x, y) => [[0, 0, 0, 255], [128, 64, 32, 200], [255, 255, 255, 255]][y] as [number, number, number, number]);

  it('identity defaults leave pixels unchanged (within rounding)', () => {
    for (const kind of ['brightnessContrast', 'exposure', 'levels', 'curves', 'hueSaturation', 'vibrance', 'colorBalance'] as const) {
      const b = gray();
      applyAdjustment(b.data, defaultAdjustment(kind));
      const ref = gray().data;
      for (let i = 0; i < ref.length; i++) expect(Math.abs(b.data[i] - ref[i])).toBeLessThanOrEqual(1);
    }
  });

  it('invert, threshold, posterize, black & white behave', () => {
    const b = gray();
    applyAdjustment(b.data, { kind: 'invert' });
    expect(px(b, 0, 1)).toEqual([127, 191, 223, 200]); // alpha preserved
    const t = gray();
    applyAdjustment(t.data, { kind: 'threshold', level: 100 });
    expect(px(t, 0, 1).slice(0, 3)).toEqual([0, 0, 0]);
    const p = gray();
    applyAdjustment(p.data, { kind: 'posterize', levels: 2 });
    expect(px(p, 0, 1).slice(0, 3)).toEqual([255, 0, 0]);
    const bw = gray();
    applyAdjustment(bw.data, defaultAdjustment('blackWhite'));
    const q = px(bw, 0, 1);
    expect(q[0]).toBe(q[1]);
    expect(q[1]).toBe(q[2]);
  });

  it('levels and curves map as defined', () => {
    const b = gray();
    applyAdjustment(b.data, { kind: 'levels', inBlack: 64, inWhite: 192, gamma: 1, outBlack: 0, outWhite: 255 });
    expect(px(b, 0, 1)[0]).toBe(128);
    expect(px(b, 0, 1)[1]).toBe(0);
    const lut = curveLut([[0, 0], [128, 200], [255, 255]]);
    expect(lut[128]).toBe(200);
    for (let i = 1; i < 256; i++) expect(lut[i]).toBeGreaterThanOrEqual(lut[i - 1]); // monotone
  });

  it('hue/saturation: −100 saturation gives gray; colorize tints', () => {
    const b = gray();
    applyAdjustment(b.data, { kind: 'hueSaturation', hue: 0, saturation: -100, lightness: 0, colorize: false });
    const q = px(b, 0, 1);
    expect(Math.abs(q[0] - q[2])).toBeLessThanOrEqual(1);
    const c = gray();
    applyAdjustment(c.data, { kind: 'hueSaturation', hue: 240, saturation: 50, lightness: 0, colorize: true });
    const z = px(c, 0, 1);
    expect(z[2]).toBeGreaterThan(z[0]);
  });

  it('brightness raises values; exposure +1 brightens', () => {
    const b = gray();
    applyAdjustment(b.data, { kind: 'brightnessContrast', brightness: 50, contrast: 0 });
    expect(px(b, 0, 1)[0]).toBeGreaterThan(128);
    const e = gray();
    applyAdjustment(e.data, { kind: 'exposure', exposure: 1, offset: 0, gamma: 1 });
    expect(px(e, 0, 1)[0]).toBeGreaterThan(160);
  });
});

describe('resampling & warps', () => {
  it('each method produces the requested size; upscale of flat color stays flat', () => {
    const flat = img(10, 10, () => [10, 200, 30, 255]);
    for (const m of ['nearest', 'bilinear', 'bicubic', 'lanczos3'] as const) {
      const r = resample(flat, 23, 7, m);
      expect(r.width).toBe(23);
      expect(r.height).toBe(7);
      expect(px(r, 11, 3).map((v) => Math.round(v))).toEqual([10, 200, 30, 255]);
    }
  });

  it('downscale averages (antialias); nearest does not', () => {
    const checker = img(64, 64, (x, y) => ((x + y) % 2 ? [255, 255, 255, 255] : [0, 0, 0, 255]));
    const b = resample(checker, 8, 8, 'bilinear');
    expect(Math.abs(px(b, 4, 4)[0] - 128)).toBeLessThan(20);
    const n = resample(checker, 8, 8, 'nearest');
    expect([0, 255]).toContain(px(n, 4, 4)[0]);
  });

  it('homography maps corners exactly and perspective warp fills the quad', () => {
    const src = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }];
    const dst = [{ x: 10, y: 5 }, { x: 90, y: 20 }, { x: 95, y: 80 }, { x: 0, y: 99 }];
    const H = homographyFromPoints(src, dst)!;
    for (let i = 0; i < 4; i++) {
      const p = applyHomography(H, src[i]);
      expect(p.x).toBeCloseTo(dst[i].x, 6);
      expect(p.y).toBeCloseTo(dst[i].y, 6);
    }
    const out = perspectiveWarp(img(20, 20, () => [255, 0, 0, 255]), [{ x: 2, y: 2 }, { x: 18, y: 4 }, { x: 18, y: 18 }, { x: 2, y: 16 }], 20, 20);
    expect(px(out, 10, 10)[3]).toBe(255);
    expect(px(out, 0, 0)[3]).toBe(0);
  });

  it('liquify push moves content and restore undoes it', () => {
    const src = img(40, 40, (x) => (x < 20 ? [0, 0, 0, 255] : [255, 255, 255, 255]));
    const f = new DisplacementField(40, 40);
    f.push(20, 20, 8, 5, 0, 1);
    const out = f.apply(src);
    expect(px(out, 22, 20)[0]).toBeLessThan(255); // black pushed right
    for (let i = 0; i < 40; i++) f.restore(20, 20, 10, 1);
    expect(f.apply(src).data).toEqual(src.data);
  });
});

import { DisplacementField as DF } from '../../src/engine/raster/warp';
import { Surface as Surf } from '../../src/engine/raster/surface';

describe('liquify: incremental updates (RAS-07)', () => {
  it('updating only the dabbed rectangles gives exactly the full recomputation', () => {
    const w = 300, h = 200;
    const data = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data.set([x % 256, y % 256, (x * y) % 256, 255], (y * w + x) * 4);
    const src = { width: w, height: h, channels: 4 as const, data };
    const field = new DF(w, h);
    const surf = new Surf(w, h);
    surf.fromBuffer(src);
    let seed = 3;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    let last = { x: 150, y: 100 };
    for (let k = 0; k < 60; k++) {
      const p = { x: last.x + (rnd() - 0.5) * 30, y: last.y + (rnd() - 0.5) * 30 };
      const r = k % 7 === 6 ? field.restore(p.x, p.y, 25, 0.5) : field.push(p.x, p.y, 30, p.x - last.x, p.y - last.y, 0.8);
      if (r) surf.writeRect(r.x, r.y, r.width, r.height, field.applyRect(src, r));
      last = p;
    }
    expect(Array.from(surf.toBuffer().data)).toEqual(Array.from(field.apply(src).data));
  });

  it('a dab on a 4096² layer costs a small fraction of a full recomputation', () => {
    const w = 4096, h = 4096;
    const src = { width: w, height: h, channels: 4 as const, data: new Uint8ClampedArray(w * h * 4) };
    const field = new DF(w, h);
    const r = field.push(2000, 2000, 60, 5, 0, 1)!;
    let t = performance.now();
    field.applyRect(src, r);
    const dab = performance.now() - t;
    t = performance.now();
    field.apply(src);
    const full = performance.now() - t;
    console.log(`liquify 4096²: dab ${dab.toFixed(2)} ms vs full ${full.toFixed(0)} ms`);
    expect(dab * 50).toBeLessThan(full);
  });
});
