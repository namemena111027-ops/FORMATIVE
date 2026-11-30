import type { PixelBuffer } from '../raster/surface';

/**
 * Pixel filters on straight-alpha RGBA buffers. Spatial filters premultiply
 * before convolving and un-premultiply after, so transparent edges do not
 * produce dark fringes (§39.2). All functions are pure (return new buffers).
 */

export type EdgeMode = 'clamp' | 'transparent';

function premultiplied(src: Uint8ClampedArray): Float32Array {
  const out = new Float32Array(src.length);
  for (let i = 0; i < src.length; i += 4) {
    const a = src[i + 3] / 255;
    out[i] = src[i] * a;
    out[i + 1] = src[i + 1] * a;
    out[i + 2] = src[i + 2] * a;
    out[i + 3] = src[i + 3];
  }
  return out;
}

function unpremultiply(p: Float32Array): Uint8ClampedArray {
  const out = new Uint8ClampedArray(p.length);
  for (let i = 0; i < p.length; i += 4) {
    const a = p[i + 3];
    if (a <= 0.0001) continue;
    const k = 255 / a;
    out[i] = Math.round(p[i] * k);
    out[i + 1] = Math.round(p[i + 1] * k);
    out[i + 2] = Math.round(p[i + 2] * k);
    out[i + 3] = Math.round(a);
  }
  return out;
}

export function gaussianKernel(sigma: number): Float32Array {
  const r = Math.max(1, Math.ceil(sigma * 3));
  const k = new Float32Array(r * 2 + 1);
  let sum = 0;
  for (let i = -r; i <= r; i++) {
    const v = Math.exp(-(i * i) / (2 * sigma * sigma));
    k[i + r] = v;
    sum += v;
  }
  for (let i = 0; i < k.length; i++) k[i] /= sum;
  return k;
}

/** Separable 1-D convolution over premultiplied float data (interior fast path, clamped/transparent borders). */
function convolve1D(p: Float32Array, w: number, h: number, k: Float32Array, horizontal: boolean, edge: EdgeMode): Float32Array {
  const out = new Float32Array(p.length);
  const r = (k.length - 1) >> 1;
  const len = horizontal ? w : h;
  const lines = horizontal ? h : w;
  // element stride along the line and between lines (in floats)
  const step = horizontal ? 4 : w * 4;
  const lineStride = horizontal ? w * 4 : 4;
  const kl = k.length;
  for (let line = 0; line < lines; line++) {
    const base = line * lineStride;
    for (let i = 0; i < len; i++) {
      let s0 = 0, s1 = 0, s2 = 0, s3 = 0;
      if (i >= r && i < len - r) {
        let o = base + (i - r) * step;
        for (let j = 0; j < kl; j++, o += step) {
          const kv = k[j];
          s0 += p[o] * kv;
          s1 += p[o + 1] * kv;
          s2 += p[o + 2] * kv;
          s3 += p[o + 3] * kv;
        }
      } else {
        for (let j = -r; j <= r; j++) {
          let q = i + j;
          if (q < 0 || q >= len) {
            if (edge === 'transparent') continue;
            q = q < 0 ? 0 : len - 1;
          }
          const o = base + q * step;
          const kv = k[j + r];
          s0 += p[o] * kv;
          s1 += p[o + 1] * kv;
          s2 += p[o + 2] * kv;
          s3 += p[o + 3] * kv;
        }
      }
      const d = base + i * step;
      out[d] = s0;
      out[d + 1] = s1;
      out[d + 2] = s2;
      out[d + 3] = s3;
    }
  }
  return out;
}

/**
 * Young & van Vliet (1995) recursive Gaussian — an IIR approximation of a true
 * Gaussian with O(1) cost per pixel, used for large radii.
 */
function recursiveGaussian1D(p: Float32Array, w: number, h: number, sigma: number, horizontal: boolean, edge: EdgeMode): Float32Array {
  const q = sigma >= 2.5 ? 0.98711 * sigma - 0.9633 : 3.97156 - 4.14554 * Math.sqrt(1 - 0.26891 * sigma);
  const q2 = q * q, q3 = q2 * q;
  const b0 = 1.57825 + 2.44413 * q + 1.4281 * q2 + 0.422205 * q3;
  const b1 = 2.44413 * q + 2.85619 * q2 + 1.26661 * q3;
  const b2 = -(1.4281 * q2 + 1.26661 * q3);
  const b3 = 0.422205 * q3;
  const B = 1 - (b1 + b2 + b3) / b0;
  const out = new Float32Array(p.length);
  const len = horizontal ? w : h;
  const lines = horizontal ? h : w;
  const pad = Math.ceil(sigma * 3);
  const n = len + 2 * pad;
  const step = horizontal ? 4 : w * 4;
  const lineStride = horizontal ? w * 4 : 4;
  const buf = new Float32Array(n * 4);
  const tmp = new Float32Array(n * 4);
  const ib0 = 1 / b0;
  for (let line = 0; line < lines; line++) {
    const base = line * lineStride;
    for (let i = -pad; i < len + pad; i++) {
      let qi = i;
      const d = (i + pad) * 4;
      if (qi < 0 || qi >= len) {
        if (edge === 'transparent') {
          buf[d] = buf[d + 1] = buf[d + 2] = buf[d + 3] = 0;
          continue;
        }
        qi = qi < 0 ? 0 : len - 1;
      }
      const o = base + qi * step;
      buf[d] = p[o];
      buf[d + 1] = p[o + 1];
      buf[d + 2] = p[o + 2];
      buf[d + 3] = p[o + 3];
    }
    for (let c = 0; c < 4; c++) {
      tmp[c] = tmp[4 + c] = tmp[8 + c] = buf[c];
      for (let i = 3; i < n; i++) {
        const o = i * 4 + c;
        tmp[o] = B * buf[o] + (b1 * tmp[o - 4] + b2 * tmp[o - 8] + b3 * tmp[o - 12]) * ib0;
      }
      const last = (n - 1) * 4 + c;
      buf[last] = buf[last - 4] = buf[last - 8] = tmp[last];
      for (let i = n - 4; i >= 0; i--) {
        const o = i * 4 + c;
        buf[o] = B * tmp[o] + (b1 * buf[o + 4] + b2 * buf[o + 8] + b3 * buf[o + 12]) * ib0;
      }
    }
    for (let i = 0; i < len; i++) {
      const o = base + i * step;
      const d = (i + pad) * 4;
      out[o] = buf[d];
      out[o + 1] = buf[d + 1];
      out[o + 2] = buf[d + 2];
      out[o + 3] = buf[d + 3];
    }
  }
  return out;
}

/** Gaussian blur; `radius` is the standard deviation σ in pixels. */
export function gaussianBlur(src: PixelBuffer, radius: number, edge: EdgeMode = 'clamp'): PixelBuffer {
  if (radius <= 0.01) return { ...src, data: src.data.slice() };
  const { width: w, height: h } = src;
  const p = premultiplied(src.data);
  let r: Float32Array;
  if (radius <= 8) {
    const k = gaussianKernel(radius);
    r = convolve1D(convolve1D(p, w, h, k, true, edge), w, h, k, false, edge);
  } else {
    r = recursiveGaussian1D(recursiveGaussian1D(p, w, h, radius, true, edge), w, h, radius, false, edge);
  }
  return { width: w, height: h, channels: 4, data: unpremultiply(r) };
}

export function boxBlur(src: PixelBuffer, radius: number, edge: EdgeMode = 'clamp'): PixelBuffer {
  const r = Math.max(0, Math.round(radius));
  if (r === 0) return { ...src, data: src.data.slice() };
  const k = new Float32Array(2 * r + 1).fill(1 / (2 * r + 1));
  const p = premultiplied(src.data);
  return { width: src.width, height: src.height, channels: 4, data: unpremultiply(convolve1D(convolve1D(p, src.width, src.height, k, true, edge), src.width, src.height, k, false, edge)) };
}

function sampleBilinear(p: Float32Array, w: number, h: number, x: number, y: number, out: Float32Array, edge: EdgeMode): void {
  if (edge === 'clamp') {
    x = Math.max(0, Math.min(w - 1, x));
    y = Math.max(0, Math.min(h - 1, y));
  }
  const x0 = Math.floor(x), y0 = Math.floor(y);
  const fx = x - x0, fy = y - y0;
  out.fill(0);
  for (let dy = 0; dy <= 1; dy++)
    for (let dx = 0; dx <= 1; dx++) {
      const xx = x0 + dx, yy = y0 + dy;
      const wgt = (dx ? fx : 1 - fx) * (dy ? fy : 1 - fy);
      if (wgt === 0) continue;
      let sx = xx, sy = yy;
      if (sx < 0 || sy < 0 || sx >= w || sy >= h) {
        if (edge === 'transparent') continue;
        sx = Math.max(0, Math.min(w - 1, sx));
        sy = Math.max(0, Math.min(h - 1, sy));
      }
      const o = (sy * w + sx) * 4;
      out[0] += p[o] * wgt;
      out[1] += p[o + 1] * wgt;
      out[2] += p[o + 2] * wgt;
      out[3] += p[o + 3] * wgt;
    }
}

/** Motion blur: average of samples along a line of `distance` px at `angle` degrees. */
export function motionBlur(src: PixelBuffer, angle: number, distance: number, edge: EdgeMode = 'clamp'): PixelBuffer {
  const { width: w, height: h } = src;
  const n = Math.max(1, Math.round(distance));
  const a = (angle * Math.PI) / 180;
  const dx = Math.cos(a), dy = -Math.sin(a);
  const p = premultiplied(src.data);
  const out = new Float32Array(p.length);
  const s = new Float32Array(4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let r = 0, g = 0, b = 0, al = 0;
      for (let i = 0; i <= n; i++) {
        const t = i / n - 0.5;
        sampleBilinear(p, w, h, x + dx * t * distance, y + dy * t * distance, s, edge);
        r += s[0]; g += s[1]; b += s[2]; al += s[3];
      }
      const o = (y * w + x) * 4;
      out[o] = r / (n + 1); out[o + 1] = g / (n + 1); out[o + 2] = b / (n + 1); out[o + 3] = al / (n + 1);
    }
  return { width: w, height: h, channels: 4, data: unpremultiply(out) };
}

/** Radial blur: 'spin' rotates around the centre by `amount` degrees, 'zoom' scales by amount %. */
export function radialBlur(src: PixelBuffer, amount: number, mode: 'spin' | 'zoom', cx = src.width / 2, cy = src.height / 2, quality = 16): PixelBuffer {
  const { width: w, height: h } = src;
  const p = premultiplied(src.data);
  const out = new Float32Array(p.length);
  const s = new Float32Array(4);
  const n = Math.max(2, quality);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let r = 0, g = 0, b = 0, al = 0;
      for (let i = 0; i < n; i++) {
        const t = i / (n - 1) - 0.5;
        let sx: number, sy: number;
        if (mode === 'spin') {
          const ang = (t * amount * Math.PI) / 180;
          const c = Math.cos(ang), sn = Math.sin(ang);
          sx = cx + (x - cx) * c - (y - cy) * sn;
          sy = cy + (x - cx) * sn + (y - cy) * c;
        } else {
          const k = 1 + (t * amount) / 100;
          sx = cx + (x - cx) * k;
          sy = cy + (y - cy) * k;
        }
        sampleBilinear(p, w, h, sx, sy, s, 'clamp');
        r += s[0]; g += s[1]; b += s[2]; al += s[3];
      }
      const o = (y * w + x) * 4;
      out[o] = r / n; out[o + 1] = g / n; out[o + 2] = b / n; out[o + 3] = al / n;
    }
  return { width: w, height: h, channels: 4, data: unpremultiply(out) };
}

/** 3×3 Laplacian sharpen with strength 0..1+ */
export function sharpen(src: PixelBuffer, strength = 1): PixelBuffer {
  const { width: w, height: h, data } = src;
  const out = new Uint8ClampedArray(data.length);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4;
      const at = (xx: number, yy: number, c: number) => data[(Math.max(0, Math.min(h - 1, yy)) * w + Math.max(0, Math.min(w - 1, xx))) * 4 + c];
      for (let c = 0; c < 3; c++) {
        const lap = 4 * data[o + c] - at(x - 1, y, c) - at(x + 1, y, c) - at(x, y - 1, c) - at(x, y + 1, c);
        out[o + c] = data[o + c] + lap * strength;
      }
      out[o + 3] = data[o + 3];
    }
  return { width: w, height: h, channels: 4, data: out };
}

/** Unsharp mask: v + amount·(v − blur(v)) where |difference| > threshold. amount in %, radius σ. */
export function unsharpMask(src: PixelBuffer, amount: number, radius: number, threshold = 0): PixelBuffer {
  const blurred = gaussianBlur(src, radius);
  const k = amount / 100;
  const out = new Uint8ClampedArray(src.data.length);
  for (let i = 0; i < out.length; i += 4) {
    for (let c = 0; c < 3; c++) {
      const d = src.data[i + c] - blurred.data[i + c];
      out[i + c] = Math.abs(d) * 2 >= threshold ? src.data[i + c] + d * k : src.data[i + c];
    }
    out[i + 3] = src.data[i + 3];
  }
  return { ...src, data: out };
}

export function highPass(src: PixelBuffer, radius: number): PixelBuffer {
  const blurred = gaussianBlur(src, radius);
  const out = new Uint8ClampedArray(src.data.length);
  for (let i = 0; i < out.length; i += 4) {
    for (let c = 0; c < 3; c++) out[i + c] = 128 + src.data[i + c] - blurred.data[i + c];
    out[i + 3] = src.data[i + 3];
  }
  return { ...src, data: out };
}

/** Deterministic PRNG (mulberry32) so noise is reproducible from its seed. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Add noise: amount 0..100 (% of full range), gaussian or uniform distribution. */
export function addNoise(src: PixelBuffer, amount: number, opts: { gaussian?: boolean; monochrome?: boolean; seed?: number } = {}): PixelBuffer {
  const rnd = mulberry32(opts.seed ?? 1);
  const scale = (amount / 100) * 255;
  const sample = () => {
    if (opts.gaussian ?? true) {
      const u = Math.max(1e-12, rnd()), v = rnd();
      return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v) * 0.5;
    }
    return rnd() - 0.5;
  };
  const out = src.data.slice();
  for (let i = 0; i < out.length; i += 4) {
    if (opts.monochrome) {
      const n = sample() * scale;
      out[i] += n; out[i + 1] += n; out[i + 2] += n;
    } else {
      out[i] += sample() * scale; out[i + 1] += sample() * scale; out[i + 2] += sample() * scale;
    }
  }
  return { ...src, data: out };
}

/** Median filter (square window, per channel, histogram sliding window). */
export function median(src: PixelBuffer, radius: number): PixelBuffer {
  const r = Math.max(1, Math.round(radius));
  const { width: w, height: h, data } = src;
  const out = new Uint8ClampedArray(data.length);
  const hist = [new Uint32Array(256), new Uint32Array(256), new Uint32Array(256)];
  const area = (2 * r + 1) * (2 * r + 1);
  const half = area >> 1;
  const at = (x: number, y: number) => (Math.max(0, Math.min(h - 1, y)) * w + Math.max(0, Math.min(w - 1, x))) * 4;
  for (let y = 0; y < h; y++) {
    hist.forEach((hh) => hh.fill(0));
    for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) { const o = at(dx, y + dy); for (let c = 0; c < 3; c++) hist[c][data[o + c]]++; }
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4;
      for (let c = 0; c < 3; c++) {
        let acc = 0, v = 0;
        for (; v < 256; v++) {
          acc += hist[c][v];
          if (acc > half) break;
        }
        out[o + c] = v;
      }
      out[o + 3] = data[o + 3];
      if (x + 1 < w)
        for (let dy = -r; dy <= r; dy++) {
          const a = at(x - r, y + dy), b = at(x + r + 1, y + dy);
          for (let c = 0; c < 3; c++) { hist[c][data[a + c]]--; hist[c][data[b + c]]++; }
        }
    }
  }
  return { width: w, height: h, channels: 4, data: out };
}

/** Basic denoise: bilateral filter (spatial σ = radius, range σ from strength). */
export function denoise(src: PixelBuffer, strength = 30, radius = 2): PixelBuffer {
  const { width: w, height: h, data } = src;
  const out = new Uint8ClampedArray(data.length);
  const r = Math.max(1, Math.round(radius));
  const sr2 = 2 * Math.max(1, strength) ** 2;
  const ss2 = 2 * r * r;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4;
      let wsum = 0, s0 = 0, s1 = 0, s2 = 0;
      for (let dy = -r; dy <= r; dy++)
        for (let dx = -r; dx <= r; dx++) {
          const xx = Math.max(0, Math.min(w - 1, x + dx)), yy = Math.max(0, Math.min(h - 1, y + dy));
          const q = (yy * w + xx) * 4;
          const dr = data[q] - data[o], dg = data[q + 1] - data[o + 1], db = data[q + 2] - data[o + 2];
          const wt = Math.exp(-(dx * dx + dy * dy) / ss2 - (dr * dr + dg * dg + db * db) / (3 * sr2));
          wsum += wt; s0 += data[q] * wt; s1 += data[q + 1] * wt; s2 += data[q + 2] * wt;
        }
      out[o] = s0 / wsum; out[o + 1] = s1 / wsum; out[o + 2] = s2 / wsum; out[o + 3] = data[o + 3];
    }
  return { width: w, height: h, channels: 4, data: out };
}

/** Restrict a filter result to a selection mask (0..255, same size). */
export function maskBlend(original: PixelBuffer, filtered: PixelBuffer, mask: Uint8Array): PixelBuffer {
  const out = filtered.data.slice();
  for (let i = 0, p = 0; i < out.length; i += 4, p++) {
    const k = mask[p] / 255;
    if (k >= 1) continue;
    for (let c = 0; c < 4; c++) out[i + c] = original.data[i + c] + (filtered.data[i + c] - original.data[i + c]) * k;
  }
  return { ...filtered, data: out };
}
