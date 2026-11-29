import type { Adjustment } from '../../core/document/types';
import { hslToRgb, rgbToHsl } from '../raster/color';
import { setLum, type RGB } from '../compositing/blend';

/**
 * Colour adjustments on 8-bit straight-alpha RGBA, in sRGB (§48). Alpha is
 * preserved. Each adjustment is a pure function with a documented formula so
 * that adjustment layers, effects and destructive Image ▸ Adjustments agree.
 */

export const srgbToLinear = (v: number): number => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
export const linearToSrgb = (v: number): number => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);

function applyLut(data: Uint8ClampedArray, lut: Uint8ClampedArray | [Uint8ClampedArray, Uint8ClampedArray, Uint8ClampedArray]): void {
  const [lr, lg, lb] = Array.isArray(lut) ? lut : [lut, lut, lut];
  for (let i = 0; i < data.length; i += 4) {
    data[i] = lr[data[i]];
    data[i + 1] = lg[data[i + 1]];
    data[i + 2] = lb[data[i + 2]];
  }
}

function lutOf(f: (v: number) => number): Uint8ClampedArray {
  const l = new Uint8ClampedArray(256);
  for (let i = 0; i < 256; i++) l[i] = Math.round(f(i));
  return l;
}

/** Monotone cubic (Fritsch–Carlson) interpolation through control points (0..255). */
export function curveLut(points: Array<[number, number]>): Uint8ClampedArray {
  const pts = points
    .map(([x, y]) => [Math.max(0, Math.min(255, x)), Math.max(0, Math.min(255, y))] as [number, number])
    .sort((a, b) => a[0] - b[0])
    .filter((p, i, arr) => i === 0 || p[0] !== arr[i - 1][0]);
  if (pts.length === 0) return lutOf((v) => v);
  if (pts.length === 1) return lutOf(() => pts[0][1]);
  const n = pts.length;
  const dx: number[] = [], dy: number[] = [], m: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    dx.push(pts[i + 1][0] - pts[i][0]);
    dy.push(pts[i + 1][1] - pts[i][1]);
    m.push(dy[i] / dx[i]);
  }
  const t: number[] = [m[0]];
  for (let i = 1; i < n - 1; i++) t.push(m[i - 1] * m[i] <= 0 ? 0 : (m[i - 1] + m[i]) / 2);
  t.push(m[n - 2]);
  for (let i = 0; i < n - 1; i++) {
    if (m[i] === 0) {
      t[i] = 0;
      t[i + 1] = 0;
      continue;
    }
    const a = t[i] / m[i], b = t[i + 1] / m[i];
    const s = a * a + b * b;
    if (s > 9) {
      const k = 3 / Math.sqrt(s);
      t[i] = k * a * m[i];
      t[i + 1] = k * b * m[i];
    }
  }
  return lutOf((x) => {
    if (x <= pts[0][0]) return pts[0][1];
    if (x >= pts[n - 1][0]) return pts[n - 1][1];
    let i = 0;
    while (i < n - 2 && x > pts[i + 1][0]) i++;
    const h = dx[i];
    const u = (x - pts[i][0]) / h;
    const h00 = 2 * u ** 3 - 3 * u ** 2 + 1, h10 = u ** 3 - 2 * u ** 2 + u, h01 = -2 * u ** 3 + 3 * u ** 2, h11 = u ** 3 - u ** 2;
    return h00 * pts[i][1] + h10 * h * t[i] + h01 * pts[i + 1][1] + h11 * h * t[i + 1];
  });
}

const smoothstep = (a: number, b: number, x: number) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** Apply an adjustment in place. */
export function applyAdjustment(data: Uint8ClampedArray, adj: Adjustment): void {
  switch (adj.kind) {
    case 'brightnessContrast': {
      // brightness −100..100 shifts by ±127.5; contrast −100..100 uses the classic
      // (259(C+255))/(255(259−C)) gain about mid-grey.
      const C = Math.max(-254, Math.min(254, adj.contrast * 2.55));
      const f = (259 * (C + 255)) / (255 * (259 - C));
      applyLut(data, lutOf((v) => f * (v + adj.brightness * 1.275 - 128) + 128));
      return;
    }
    case 'exposure': {
      const k = 2 ** adj.exposure;
      const g = adj.gamma > 0 ? 1 / adj.gamma : 1;
      applyLut(data, lutOf((v) => 255 * Math.max(0, Math.min(1, linearToSrgb(Math.max(0, Math.min(1, srgbToLinear(v / 255) * k + adj.offset))))) ** g));
      return;
    }
    case 'levels': {
      const range = Math.max(1, adj.inWhite - adj.inBlack);
      const g = adj.gamma > 0 ? 1 / adj.gamma : 1;
      applyLut(data, lutOf((v) => adj.outBlack + (adj.outWhite - adj.outBlack) * Math.max(0, Math.min(1, (v - adj.inBlack) / range)) ** g));
      return;
    }
    case 'curves': {
      const master = curveLut(adj.points);
      const ch = (p?: Array<[number, number]>) => (p && p.length ? curveLut(p) : null);
      const r = ch(adj.r), g = ch(adj.g), b = ch(adj.b);
      const compose = (c: Uint8ClampedArray | null) => (c ? lutOf((v) => c[master[v]]) : master);
      applyLut(data, [compose(r), compose(g), compose(b)]);
      return;
    }
    case 'hueSaturation': {
      const sat = adj.saturation / 100;
      const light = adj.lightness / 100;
      for (let i = 0; i < data.length; i += 4) {
        let [h, s, l] = rgbToHsl(data[i], data[i + 1], data[i + 2]);
        if (adj.colorize) {
          h = adj.hue < 0 ? adj.hue + 360 : adj.hue;
          s = Math.max(0, Math.min(1, (adj.saturation + 100) / 200));
        } else {
          h += adj.hue;
          s = sat < 0 ? s * (1 + sat) : s + (1 - s) * sat;
        }
        l = light < 0 ? l * (1 + light) : l + (1 - l) * light;
        const [r, g, b] = hslToRgb(h, Math.max(0, Math.min(1, s)), Math.max(0, Math.min(1, l)));
        data[i] = r;
        data[i + 1] = g;
        data[i + 2] = b;
      }
      return;
    }
    case 'vibrance': {
      const vib = adj.vibrance / 100;
      const sat = adj.saturation / 100;
      for (let i = 0; i < data.length; i += 4) {
        const r = data[i], g = data[i + 1], b = data[i + 2];
        const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
        const curSat = mx === 0 ? 0 : (mx - mn) / mx;
        // vibrance boosts low-saturation colours more than saturated ones
        const amt = 1 + vib * (1 - curSat) + sat;
        const avg = (r + g + b) / 3;
        data[i] = avg + (r - avg) * amt;
        data[i + 1] = avg + (g - avg) * amt;
        data[i + 2] = avg + (b - avg) * amt;
      }
      return;
    }
    case 'colorBalance': {
      for (let i = 0; i < data.length; i += 4) {
        const c: RGB = [data[i] / 255, data[i + 1] / 255, data[i + 2] / 255];
        const l = (Math.max(...c) + Math.min(...c)) / 2;
        const wS = 1 - smoothstep(0, 0.5, l);
        const wH = smoothstep(0.5, 1, l);
        const wM = 1 - wS - wH;
        const out: RGB = [0, 0, 0];
        for (let k = 0; k < 3; k++) {
          const d = (adj.shadows[k] * wS + adj.midtones[k] * wM + adj.highlights[k] * wH) / 100;
          out[k] = Math.max(0, Math.min(1, c[k] + d * 0.5));
        }
        const res = adj.preserveLuminosity ? setLum(out, 0.3 * c[0] + 0.59 * c[1] + 0.11 * c[2]) : out;
        data[i] = res[0] * 255;
        data[i + 1] = res[1] * 255;
        data[i + 2] = res[2] * 255;
      }
      return;
    }
    case 'blackWhite': {
      const w = { r: adj.reds / 100, y: adj.yellows / 100, g: adj.greens / 100, c: adj.cyans / 100, b: adj.blues / 100, m: adj.magentas / 100 };
      for (let i = 0; i < data.length; i += 4) {
        const r = data[i], g = data[i + 1], b = data[i + 2];
        const mn = Math.min(r, g, b);
        const mx = Math.max(r, g, b);
        const md = r + g + b - mn - mx;
        // primary = hue of the max channel; secondary = mix of max & mid channels
        let wp: number, ws: number;
        if (mx === r) {
          wp = w.r;
          ws = md === g ? w.y : w.m;
        } else if (mx === g) {
          wp = w.g;
          ws = md === r ? w.y : w.c;
        } else {
          wp = w.b;
          ws = md === g ? w.c : w.m;
        }
        const gray = mn + (md - mn) * ws + (mx - md) * wp;
        data[i] = data[i + 1] = data[i + 2] = gray;
      }
      return;
    }
    case 'invert':
      applyLut(data, lutOf((v) => 255 - v));
      return;
    case 'threshold':
      for (let i = 0; i < data.length; i += 4) {
        const y = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
        data[i] = data[i + 1] = data[i + 2] = y >= adj.level ? 255 : 0;
      }
      return;
    case 'posterize': {
      const n = Math.max(2, Math.min(255, Math.round(adj.levels)));
      applyLut(data, lutOf((v) => (Math.round((v / 255) * (n - 1)) / (n - 1)) * 255));
      return;
    }
  }
}

/** Blend an adjusted copy back by an 8-bit mask (0 keeps original). */
export function mixByMask(original: Uint8ClampedArray, adjusted: Uint8ClampedArray, mask: Uint8Array | Uint8ClampedArray, amount = 1): void {
  for (let i = 0, p = 0; i < adjusted.length; i += 4, p++) {
    const k = (mask[p] / 255) * amount;
    if (k >= 1) continue;
    for (let c = 0; c < 4; c++) adjusted[i + c] = original[i + c] + (adjusted[i + c] - original[i + c]) * k;
  }
}
