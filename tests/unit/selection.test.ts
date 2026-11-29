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
