import { describe, expect, it } from 'vitest';
import { blendColor, compositePixel, compositeBuffers, lum } from '../../src/engine/compositing/blend';
import { BLEND_MODES } from '../../src/core/document/types';

describe('blend modes (W3C compositing spec)', () => {
  const cb: [number, number, number] = [0.6, 0.3, 0.2];
  const cs: [number, number, number] = [0.2, 0.5, 0.9];

  it('matches reference values for separable modes', () => {
    expect(blendColor('multiply', cb, cs)).toEqual([0.12, 0.15, 0.18000000000000002]);
    const scr = blendColor('screen', cb, cs);
    expect(scr[0]).toBeCloseTo(0.68);
    expect(blendColor('darken', cb, cs)).toEqual([0.2, 0.3, 0.2]);
    expect(blendColor('lighten', cb, cs)).toEqual([0.6, 0.5, 0.9]);
    expect(blendColor('difference', cb, cs)[0]).toBeCloseTo(0.4);
    expect(blendColor('exclusion', cb, cs)[0]).toBeCloseTo(0.6 + 0.2 - 2 * 0.12);
    // overlay(b, s) = hardlight(s, b)
    expect(blendColor('overlay', cb, cs)[0]).toBeCloseTo(blendColor('hard-light', cs, cb)[0]);
    expect(blendColor('color-dodge', [0.5, 0, 1], [0.5, 0.5, 1])).toEqual([1, 0, 1]);
    expect(blendColor('color-burn', [1, 0.5, 0], [0.5, 1, 0.5])[1]).toBeCloseTo(0.5);
  });

  it('non-separable modes preserve the defined luminosity', () => {
    expect(lum(blendColor('color', cb, cs))).toBeCloseTo(lum(cb), 6);
    expect(lum(blendColor('luminosity', cb, cs))).toBeCloseTo(lum(cs), 6);
    expect(lum(blendColor('hue', cb, cs))).toBeCloseTo(lum(cb), 6);
    expect(lum(blendColor('saturation', cb, cs))).toBeCloseTo(lum(cb), 6);
  });

  it('every listed mode is implemented (none silently falls back)', () => {
    for (const m of BLEND_MODES) {
      const r = blendColor(m, cb, cs);
      expect(r.every((v) => Number.isFinite(v) && v >= -1e-9 && v <= 1 + 1e-9)).toBe(true);
    }
    // modes that pick a whole colour by definition: dissolve (its effect is on coverage) and darker / lighter colour
    const picks = new Set(['dissolve', 'darker-color', 'lighter-color']);
    const nonNormal = BLEND_MODES.filter((m) => m !== 'normal' && !picks.has(m));
    for (const m of nonNormal) expect(blendColor(m, cb, cs), m).not.toEqual(cs);
    for (const m of picks) {
      const r = blendColor(m as never, cb, cs);
      expect(r === cs || r === cb || JSON.stringify(r) === JSON.stringify(cs) || JSON.stringify(r) === JSON.stringify(cb), m).toBe(true);
    }
    expect(blendColor('darker-color', cb, cs)).not.toEqual(blendColor('lighter-color', cb, cs));
  });

  it('alpha compositing: over transparent backdrop returns source', () => {
    const r = compositePixel('multiply', [1, 1, 1], 0, [0.2, 0.4, 0.6], 0.5);
    expect(r.a).toBeCloseTo(0.5);
    expect(r.c[0]).toBeCloseTo(0.2);
    const full = compositePixel('normal', [1, 0, 0], 1, [0, 0, 1], 1);
    expect(full.c).toEqual([0, 0, 1]);
  });

  it('buffer compositing honours opacity and mask', () => {
    const dst = new Uint8ClampedArray([255, 255, 255, 255, 255, 255, 255, 255]);
    const src = new Uint8ClampedArray([0, 0, 0, 255, 0, 0, 0, 255]);
    compositeBuffers(dst, src, 'normal', 0.5, new Uint8Array([255, 0]));
    expect(dst[0]).toBe(128);
    expect(dst[4]).toBe(255);
  });
});
