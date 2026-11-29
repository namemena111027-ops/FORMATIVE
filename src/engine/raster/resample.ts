import type { PixelBuffer } from './surface';

/** Resampling kernels used by Image Size and transforms (names match the real algorithms, §51.2). */
export type ResampleMethod = 'nearest' | 'bilinear' | 'bicubic' | 'lanczos3';

const kernels: Record<Exclude<ResampleMethod, 'nearest'>, { radius: number; f: (x: number) => number }> = {
  bilinear: { radius: 1, f: (x) => Math.max(0, 1 - Math.abs(x)) },
  // Keys cubic convolution, a = −0.5 (Catmull–Rom)
  bicubic: {
    radius: 2,
    f: (x) => {
      const a = -0.5;
      x = Math.abs(x);
      if (x < 1) return (a + 2) * x ** 3 - (a + 3) * x ** 2 + 1;
      if (x < 2) return a * x ** 3 - 5 * a * x ** 2 + 8 * a * x - 4 * a;
      return 0;
    },
  },
  lanczos3: {
    radius: 3,
    f: (x) => {
      if (x === 0) return 1;
      if (Math.abs(x) >= 3) return 0;
      const px = Math.PI * x;
      return (3 * Math.sin(px) * Math.sin(px / 3)) / (px * px);
    },
  },
};

/** Separable resampling in premultiplied space; downscaling widens the kernel (antialiasing). */
export function resample(src: PixelBuffer, dw: number, dh: number, method: ResampleMethod = 'bicubic'): PixelBuffer {
  if (!(dw >= 1 && dh >= 1)) throw new RangeError('Target size must be at least 1×1');
  dw = Math.round(dw);
  dh = Math.round(dh);
  const ch = src.channels;
  if (method === 'nearest') {
    const out = new Uint8ClampedArray(dw * dh * ch);
    for (let y = 0; y < dh; y++) {
      const sy = Math.min(src.height - 1, Math.floor(((y + 0.5) * src.height) / dh));
      for (let x = 0; x < dw; x++) {
        const sx = Math.min(src.width - 1, Math.floor(((x + 0.5) * src.width) / dw));
        const s = (sy * src.width + sx) * ch;
        const d = (y * dw + x) * ch;
        for (let c = 0; c < ch; c++) out[d + c] = src.data[s + c];
      }
    }
    return { width: dw, height: dh, channels: ch, data: out };
  }
  const k = kernels[method];
  // premultiply
  const pre = new Float32Array(src.data.length);
  for (let i = 0; i < src.data.length; i += ch) {
    if (ch === 4) {
      const a = src.data[i + 3] / 255;
      pre[i] = src.data[i] * a; pre[i + 1] = src.data[i + 1] * a; pre[i + 2] = src.data[i + 2] * a; pre[i + 3] = src.data[i + 3];
    } else pre[i] = src.data[i];
  }
  const pass = (data: Float32Array, sw: number, sh: number, tw: number, horizontal: boolean): Float32Array => {
    const len = horizontal ? sw : sh;
    const lines = horizontal ? sh : sw;
    const scale = tw / len;
    const support = scale < 1 ? k.radius / scale : k.radius;
    const fscale = scale < 1 ? scale : 1;
    const out = new Float32Array((horizontal ? tw * sh : sw * tw) * ch);
    const weights: Array<{ start: number; w: Float32Array }> = [];
    for (let i = 0; i < tw; i++) {
      const center = (i + 0.5) / scale - 0.5;
      const start = Math.floor(center - support);
      const end = Math.ceil(center + support);
      const w = new Float32Array(end - start + 1);
      let sum = 0;
      for (let j = start; j <= end; j++) {
        const v = k.f((j - center) * fscale);
        w[j - start] = v;
        sum += v;
      }
      if (sum !== 0) for (let j = 0; j < w.length; j++) w[j] /= sum;
      weights.push({ start, w });
    }
    for (let line = 0; line < lines; line++)
      for (let i = 0; i < tw; i++) {
        const { start, w } = weights[i];
        const acc = [0, 0, 0, 0];
        for (let j = 0; j < w.length; j++) {
          const q = Math.max(0, Math.min(len - 1, start + j));
          const o = (horizontal ? line * sw + q : q * sw + line) * ch;
          for (let c = 0; c < ch; c++) acc[c] += data[o + c] * w[j];
        }
        const d = (horizontal ? line * tw + i : i * sw + line) * ch;
        for (let c = 0; c < ch; c++) out[d + c] = acc[c];
      }
    return out;
  };
  const h1 = pass(pre, src.width, src.height, dw, true);
  const v1 = pass(h1, dw, src.height, dh, false);
  const out = new Uint8ClampedArray(dw * dh * ch);
  for (let i = 0; i < out.length; i += ch) {
    if (ch === 4) {
      const a = Math.max(0, Math.min(255, v1[i + 3]));
      if (a > 0.0001) {
        const f = 255 / a;
        out[i] = v1[i] * f;
        out[i + 1] = v1[i + 1] * f;
        out[i + 2] = v1[i + 2] * f;
      }
      out[i + 3] = a;
    } else out[i] = v1[i];
  }
  return { width: dw, height: dh, channels: ch, data: out };
}

/** Crop a buffer (out-of-bounds becomes transparent). */
export function cropBuffer(src: PixelBuffer, x: number, y: number, w: number, h: number): PixelBuffer {
  const ch = src.channels;
  const out = new Uint8ClampedArray(w * h * ch);
  for (let yy = 0; yy < h; yy++) {
    const sy = y + yy;
    if (sy < 0 || sy >= src.height) continue;
    const x0 = Math.max(0, x), x1 = Math.min(src.width, x + w);
    if (x1 <= x0) continue;
    out.set(src.data.subarray((sy * src.width + x0) * ch, (sy * src.width + x1) * ch), (yy * w + (x0 - x)) * ch);
  }
  return { width: w, height: h, channels: ch, data: out };
}
