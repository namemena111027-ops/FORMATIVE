import { describe, expect, it } from 'vitest';
import { blendColor, compositePixel, compositeSoftware, dissolveNoise, type RGB } from '../../src/engine/compositing/blend';
import { BLEND_MODES, NATIVE_BLEND_MODES } from '../../src/core/document/types';
import { checkNodeSchema } from '../../src/core/serialization/schema';
import { createShape } from '../../src/core/document/factory';

/** Photoshop's per-channel definitions, written independently of the implementation. */
const ref: Record<string, (b: number, s: number) => number> = {
  'linear-burn': (b, s) => Math.max(0, b + s - 1),
  'linear-dodge': (b, s) => Math.min(1, b + s),
  'linear-light': (b, s) => Math.min(1, Math.max(0, b + 2 * s - 1)),
  'pin-light': (b, s) => (s < 0.5 ? Math.min(b, 2 * s) : Math.max(b, 2 * s - 1)),
  'hard-mix': (b, s) => (b + s >= 1 ? 1 : 0),
  subtract: (b, s) => Math.max(0, b - s),
  divide: (b, s) => (s === 0 ? (b === 0 ? 0 : 1) : Math.min(1, b / s)),
  'vivid-light': (b, s) => (s < 0.5 ? (s === 0 ? (b === 1 ? 1 : 0) : Math.max(0, 1 - (1 - b) / (2 * s))) : s === 1 ? (b === 0 ? 0 : 1) : Math.min(1, b / (2 * (1 - s)))),
};

describe('Photoshop blend modes beyond the W3C 16', () => {
  it('27 modes in total; 16 native, 11 composited in software', () => {
    expect(BLEND_MODES).toHaveLength(27);
    expect(BLEND_MODES.filter((m) => !NATIVE_BLEND_MODES.has(m))).toHaveLength(11);
  });

  it('per-channel modes match the reference definitions on a grid of values', () => {
    const vals = [0, 0.1, 0.25, 0.5, 0.6, 0.75, 0.9, 1];
    for (const [mode, f] of Object.entries(ref))
      for (const b of vals) for (const s of vals) expect(blendColor(mode as never, [b, b, b], [s, s, s])[0], `${mode} b=${b} s=${s}`).toBeCloseTo(f(b, s), 6);
  });

  it('darker / lighter colour pick the whole colour with the smaller / larger channel sum', () => {
    const b: RGB = [0.9, 0.1, 0.1], s: RGB = [0.3, 0.3, 0.3];
    expect(blendColor('darker-color', b, s)).toEqual(s);
    expect(blendColor('lighter-color', b, s)).toEqual(b);
  });

  it('the software compositor equals the reference general formula (opacity, partial backdrop alpha)', () => {
    for (const mode of BLEND_MODES) {
      if (mode === 'dissolve') continue;
      for (const [as, ab] of [[1, 1], [0.5, 1], [0.7, 0.4], [1, 0]]) {
        const cs: RGB = [60 / 255, 160 / 255, 220 / 255], cb: RGB = [200 / 255, 120 / 255, 40 / 255];
        const dst = new Uint8ClampedArray([200, 120, 40, Math.round(ab * 255)]);
        compositeSoftware(dst, new Uint8ClampedArray([60, 160, 220, 255]), 1, 1, mode, as);
        const want = compositePixel(mode, cb, Math.round(ab * 255) / 255, cs, as);
        if (want.a > 0) for (let c = 0; c < 3; c++) expect(Math.abs(dst[c] - want.c[c] * 255), `${mode} as=${as} ab=${ab}`).toBeLessThanOrEqual(1.01);
        expect(Math.abs(dst[3] - want.a * 255)).toBeLessThanOrEqual(1.01);
      }
    }
  });

  it('dissolve shows the source on a share of pixels equal to its opacity, and is the same on every render', () => {
    const w = 100, h = 100;
    const run = () => {
      const dst = new Uint8ClampedArray(w * h * 4);
      for (let i = 0; i < w * h; i++) dst.set([255, 255, 255, 255], i * 4);
      const src = new Uint8ClampedArray(w * h * 4);
      for (let i = 0; i < w * h; i++) src.set([0, 0, 0, 255], i * 4);
      compositeSoftware(dst, src, w, h, 'dissolve', 0.3);
      return dst;
    };
    const a = run();
    let black = 0;
    for (let i = 0; i < w * h; i++) {
      const v = a[i * 4];
      expect(v === 0 || v === 255).toBe(true);
      if (v === 0) black++;
    }
    expect(black / (w * h)).toBeGreaterThan(0.27);
    expect(black / (w * h)).toBeLessThan(0.33);
    expect(run()).toEqual(a);
    expect(dissolveNoise(3, 4)).toBe(dissolveNoise(3, 4));
  });

  it('schema accepts every mode and rejects unknown ones', () => {
    const n = createShape({ kind: 'rect', x: 0, y: 0, width: 1, height: 1, radius: 0 });
    for (const m of BLEND_MODES) expect(checkNodeSchema({ ...n, blendMode: m })).toEqual([]);
    expect(checkNodeSchema({ ...n, blendMode: 'plus-darker' as never }).length).toBeGreaterThan(0);
  });
});
