import type { BlendMode } from '../../core/document/types';

/**
 * W3C Compositing & Blending Level 1 blend functions (on 0..1 channels).
 * The renderer uses Canvas 2D `globalCompositeOperation`, which implements the
 * same spec; these pure functions are the reference used by tests and by any
 * software compositing path (masks, filters, headless checks).
 */
export type RGB = [number, number, number];

const separable: Record<string, (cb: number, cs: number) => number> = {
  normal: (_b, s) => s,
  multiply: (b, s) => b * s,
  screen: (b, s) => b + s - b * s,
  overlay: (b, s) => hardLight(s, b),
  darken: (b, s) => Math.min(b, s),
  lighten: (b, s) => Math.max(b, s),
  'color-dodge': (b, s) => (b === 0 ? 0 : s >= 1 ? 1 : Math.min(1, b / (1 - s))),
  'color-burn': (b, s) => (b >= 1 ? 1 : s <= 0 ? 0 : 1 - Math.min(1, (1 - b) / s)),
  'hard-light': (b, s) => hardLight(b, s),
  'soft-light': (b, s) => {
    if (s <= 0.5) return b - (1 - 2 * s) * b * (1 - b);
    const d = b <= 0.25 ? ((16 * b - 12) * b + 4) * b : Math.sqrt(b);
    return b + (2 * s - 1) * (d - b);
  },
  difference: (b, s) => Math.abs(b - s),
  exclusion: (b, s) => b + s - 2 * b * s,
  // Photoshop modes (per channel, 0..1)
  'linear-burn': (b, s) => Math.max(0, b + s - 1),
  'linear-dodge': (b, s) => Math.min(1, b + s),
  'vivid-light': (b, s) => vividLight(b, s),
  'linear-light': (b, s) => Math.min(1, Math.max(0, b + 2 * s - 1)),
  'pin-light': (b, s) => (s <= 0.5 ? Math.min(b, 2 * s) : Math.max(b, 2 * s - 1)),
  'hard-mix': (b, s) => (b + s >= 1 ? 1 : 0),
  subtract: (b, s) => Math.max(0, b - s),
  divide: (b, s) => (s <= 0 ? (b <= 0 ? 0 : 1) : Math.min(1, b / s)),
  // dissolve picks the source colour; its effect is on coverage (see the compositor)
  dissolve: (_b, s) => s,
};

function vividLight(b: number, s: number): number {
  if (s <= 0.5) return s <= 0 ? (b >= 1 ? 1 : 0) : Math.max(0, 1 - (1 - b) / (2 * s));
  return s >= 1 ? (b <= 0 ? 0 : 1) : Math.min(1, b / (2 * (1 - s)));
}

function hardLight(b: number, s: number): number {
  return s <= 0.5 ? b * 2 * s : separable.screen(b, 2 * s - 1);
}

export const lum = (c: RGB): number => 0.3 * c[0] + 0.59 * c[1] + 0.11 * c[2];

function clipColor(c: RGB): RGB {
  const l = lum(c);
  const n = Math.min(c[0], c[1], c[2]);
  const x = Math.max(c[0], c[1], c[2]);
  let r: RGB = [c[0], c[1], c[2]];
  if (n < 0) r = r.map((v) => l + ((v - l) * l) / (l - n)) as RGB;
  if (x > 1) r = r.map((v) => l + ((v - l) * (1 - l)) / (x - l)) as RGB;
  return r;
}

export function setLum(c: RGB, l: number): RGB {
  const d = l - lum(c);
  return clipColor([c[0] + d, c[1] + d, c[2] + d]);
}

export const sat = (c: RGB): number => Math.max(c[0], c[1], c[2]) - Math.min(c[0], c[1], c[2]);

export function setSat(c: RGB, s: number): RGB {
  const idx = [0, 1, 2].sort((a, b) => c[a] - c[b]);
  const [mn, md, mx] = idx;
  const out: RGB = [0, 0, 0];
  if (c[mx] > c[mn]) {
    out[md] = ((c[md] - c[mn]) * s) / (c[mx] - c[mn]);
    out[mx] = s;
  }
  out[mn] = 0;
  return out;
}

/** B(Cb, Cs) for any of the 16 modes. */
export function blendColor(mode: BlendMode, cb: RGB, cs: RGB): RGB {
  switch (mode) {
    case 'hue':
      return setLum(setSat(cs, sat(cb)), lum(cb));
    case 'saturation':
      return setLum(setSat(cb, sat(cs)), lum(cb));
    case 'color':
      return setLum(cs, lum(cb));
    case 'luminosity':
      return setLum(cb, lum(cs));
    // whole-colour comparison by the sum of the channels, like Photoshop
    case 'darker-color':
      return cs[0] + cs[1] + cs[2] < cb[0] + cb[1] + cb[2] ? cs : cb;
    case 'lighter-color':
      return cs[0] + cs[1] + cs[2] > cb[0] + cb[1] + cb[2] ? cs : cb;
    default: {
      const f = separable[mode];
      if (!f) throw new Error(`Unsupported blend mode ${mode}`);
      return [f(cb[0], cs[0]), f(cb[1], cs[1]), f(cb[2], cs[2])];
    }
  }
}

/**
 * Source-over composite with blending, straight alpha in/out (0..1 floats).
 *   Cs' = (1 - αb)·Cs + αb·B(Cb, Cs)
 *   co  = αs·Cs' + αb·Cb·(1 - αs);  αo = αs + αb·(1 - αs)
 */
export function compositePixel(mode: BlendMode, cb: RGB, ab: number, cs: RGB, as: number): { c: RGB; a: number } {
  const B = blendColor(mode, cb, cs);
  const ao = as + ab * (1 - as);
  if (ao <= 0) return { c: [0, 0, 0], a: 0 };
  const c: RGB = [0, 0, 0];
  for (let i = 0; i < 3; i++) {
    const csp = (1 - ab) * cs[i] + ab * B[i];
    c[i] = (as * csp + ab * cb[i] * (1 - as)) / ao;
  }
  return { c, a: ao };
}

/** Composite 8-bit straight-alpha RGBA buffers: dst = src over dst with mode & opacity, optional 8-bit mask. */
export function compositeBuffers(
  dst: Uint8ClampedArray,
  src: Uint8ClampedArray,
  mode: BlendMode,
  opacity = 1,
  mask?: Uint8Array | Uint8ClampedArray,
): void {
  const n = dst.length / 4;
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    let as = (src[o + 3] / 255) * opacity;
    if (mask) as *= mask[i] / 255;
    if (as <= 0) continue;
    const ab = dst[o + 3] / 255;
    const r = compositePixel(mode, [dst[o] / 255, dst[o + 1] / 255, dst[o + 2] / 255], ab, [src[o] / 255, src[o + 1] / 255, src[o + 2] / 255], as);
    dst[o] = Math.round(r.c[0] * 255);
    dst[o + 1] = Math.round(r.c[1] * 255);
    dst[o + 2] = Math.round(r.c[2] * 255);
    dst[o + 3] = Math.round(r.a * 255);
  }
}

/** Deterministic per-pixel threshold in [0, 1) for Dissolve (stable for a given layer position). */
export function dissolveNoise(x: number, y: number): number {
  let h = (Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/**
 * Software compositing (W3C general formula) of `src` onto `dst` (both
 * straight-alpha RGBA, same size): used for the blend modes Canvas 2D does
 * not implement. `opacity` scales the source alpha; `ox, oy` place the
 * Dissolve pattern so it moves with the layer.
 */
export function compositeSoftware(dst: Uint8ClampedArray, src: Uint8ClampedArray, w: number, h: number, mode: BlendMode, opacity: number, ox = 0, oy = 0): void {
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      let as = (src[i + 3] / 255) * opacity;
      if (as <= 0) continue;
      if (mode === 'dissolve') {
        if (dissolveNoise(x + ox, y + oy) >= as) continue;
        as = 1;
      }
      const ab = dst[i + 3] / 255;
      const cs: RGB = [src[i] / 255, src[i + 1] / 255, src[i + 2] / 255];
      const cb: RGB = [dst[i] / 255, dst[i + 1] / 255, dst[i + 2] / 255];
      const bl = ab > 0 ? blendColor(mode, cb, cs) : cs;
      const ao = as + ab - as * ab;
      for (let c = 0; c < 3; c++) {
        const co = as * (1 - ab) * cs[c] + as * ab * bl[c] + (1 - as) * ab * cb[c];
        dst[i + c] = Math.round((co / ao) * 255);
      }
      dst[i + 3] = Math.round(ao * 255);
    }
}
