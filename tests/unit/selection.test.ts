import { describe, expect, it } from 'vitest';
import { SelectionMask } from '../../src/core/selections/selectionMask';
import { magicWand, colorRange } from '../../src/engine/raster/select';
import { translate } from '../../src/core/geometry/matrix';

const base = () => SelectionMask.fromBounds({ x: 0, y: 0, width: 100, height: 100 });

describe('selection masks', () => {
  it('rect / ellipse / polygon areas', () => {
    expect(base().rect({ x: 10, y: 10, width: 30, height: 20 }).area()).toBeCloseTo(600, 0);
    expect(base().ellipse({ x: 0, y: 0, width: 80, height: 80 }).area()).toBeCloseTo(Math.PI * 1600, -1);
    expect(base().polygon([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 0, y: 100 }]).area()).toBeCloseTo(5000, -1);
  });

  it('add / subtract / intersect / invert', () => {
    const a = base().rect({ x: 0, y: 0, width: 50, height: 100 });
    const b = base().rect({ x: 25, y: 0, width: 50, height: 100 });
    expect(a.combine(b, 'add').area()).toBeCloseTo(7500, 0);
    expect(a.combine(b, 'subtract').area()).toBeCloseTo(2500, 0);
    expect(a.combine(b, 'intersect').area()).toBeCloseTo(2500, 0);
    expect(a.invert().area()).toBeCloseTo(5000, 0);
    expect(a.combine(b, 'replace').area()).toBeCloseTo(5000, 0);
  });

  it('expand / contract by distance; feather softens', () => {
    const a = base().rect({ x: 40, y: 40, width: 20, height: 20 });
    expect(a.expand(5).bounds()).toEqual({ x: 35, y: 35, width: 30, height: 30 });
    expect(a.contract(5).bounds()).toEqual({ x: 45, y: 45, width: 10, height: 10 });
    const f = a.feather(10);
    expect(f.sample(41, 50)).toBeGreaterThan(0);
    expect(f.sample(41, 50)).toBeLessThan(255);
    expect(f.sample(35, 50)).toBeGreaterThan(0);
  });

  it('contours trace the outline for marching ants', () => {
    const c = base().rect({ x: 10, y: 10, width: 20, height: 20 }).contours();
    expect(c.length).toBe(1);
    expect(c[0].length).toBe(4);
    const xs = c[0].map((p) => p.x).sort((a, b) => a - b);
    expect(xs[0]).toBe(10);
    expect(xs[3]).toBe(30);
  });

  it('transform moves the selection', () => {
    const a = base().rect({ x: 0, y: 0, width: 10, height: 10 }).transform(translate(20, 30));
    expect(a.bounds()).toEqual({ x: 20, y: 30, width: 10, height: 10 });
  });

  it('magic wand: contiguous vs global, tolerance', () => {
    const w = 30, h = 10;
    const data = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const o = (y * w + x) * 4;
        const v = x < 10 || x >= 20 ? 200 : 20;
        data.set([v, v, v, 255], o);
      }
    const buf = { width: w, height: h, channels: 4 as const, data };
    const m = magicWand(buf, 2, 2, 10, true, false);
    expect(m.reduce((s, v) => s + (v ? 1 : 0), 0)).toBe(100);
    const g = magicWand(buf, 2, 2, 10, false, false);
    expect(g.reduce((s, v) => s + (v ? 1 : 0), 0)).toBe(200);
    const all = magicWand(buf, 2, 2, 255, true, false);
    expect(all.every((v) => v === 255)).toBe(true);
    const cr = colorRange(buf, { r: 20, g: 20, b: 20 }, 40);
    expect(cr[15]).toBe(255);
    expect(cr[0]).toBe(0);
  });
});

import { quickSelectDab } from '../../src/engine/raster/select';

describe('Quick Selection dab (colour region growing)', () => {
  /** 100×60: left of x=50 red with mild noise, right blue; a red island at x 80..90 (not connected). */
  function image() {
    const w = 100, h = 60, data = new Uint8ClampedArray(w * h * 4);
    let seed = 7;
    const noise = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) % 11) - 5;
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const red = x < 50 || (x >= 80 && x < 90 && y >= 20 && y < 40);
        data.set(red ? [200 + noise(), 30 + noise(), 30 + noise(), 255] : [30 + noise(), 60 + noise(), 200 + noise(), 255], (y * w + x) * 4);
      }
    return { width: w, height: h, channels: 4 as const, data };
  }
  it('grows through similar colours, stops at the colour edge, and stays within reach', () => {
    const buf = image();
    const out = new Uint8Array(100 * 60);
    quickSelectDab(buf, out, 25, 30, 4, 24, 40);
    const at = (x: number, y: number) => out[y * 100 + x];
    expect(at(25, 30)).toBe(255);
    expect(at(2, 2)).toBe(255); // same red region, within reach
    expect(at(49, 59)).toBe(255);
    expect(at(50, 30)).toBe(0); // blue
    expect(at(85, 30)).toBe(0); // red island: not connected
    // a dab near the edge with a large brush does not leak into the blue side
    const out2 = new Uint8Array(100 * 60);
    quickSelectDab(buf, out2, 44, 30, 5, 24, 30);
    for (let y = 0; y < 60; y++) for (let x = 52; x < 100; x++) expect(out2[y * 100 + x]).toBe(0);
  });
  it('is limited by reach', () => {
    const buf = image();
    const out = new Uint8Array(100 * 60);
    quickSelectDab(buf, out, 10, 30, 3, 24, 8);
    expect(out[30 * 100 + 10]).toBe(255);
    expect(out[30 * 100 + 30]).toBe(0); // red, connected, but 20 px away (> reach 8)
  });
});
