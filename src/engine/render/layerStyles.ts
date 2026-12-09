import type { Effect, GradientStop, RGBA } from '../../core/document/types';
import type { PixelBuffer } from '../raster/surface';

/*
 * Layer styles (Photoshop-style, non-destructive). Every style is computed
 * from the content's alpha (its shape) after the pixel effects of the chain,
 * in device pixels (`scale` = device px per document unit), and never
 * modifies the stored layer.
 *
 * Stacking (bottom → top), fixed like in Photoshop regardless of list order:
 *   [drop shadow / outer glow (in effects.ts)] → outer bevel parts →
 *   content → colour overlay → gradient overlay → satin → inner glow →
 *   inner shadow → inner bevel parts → stroke.
 * All colours are sRGB, straight alpha; styles on the content are clipped to
 * the content's alpha.
 */

type StyleEffect = Extract<Effect, { type: 'innerShadow' | 'innerGlow' | 'bevel' | 'layerStroke' | 'colorOverlay' | 'gradientOverlay' | 'satin' }>;

// ── fields ────────────────────────────────────────────────────────────────

/** Gaussian-like blur of a scalar field: three box passes (σ ≈ radius / 2, like Photoshop's "size"). */
export function blurField(f: Float32Array, w: number, h: number, radius: number): Float32Array {
  if (radius < 0.5) return f.slice();
  const sigma = radius / 2;
  // box sizes for 3 passes approximating a Gaussian of this sigma
  const ideal = Math.sqrt((12 * sigma * sigma) / 3 + 1);
  let lo = Math.floor(ideal);
  if (lo % 2 === 0) lo--;
  const hi = lo + 2;
  const m = Math.round((12 * sigma * sigma - 3 * lo * lo - 12 * lo - 9) / (-4 * lo - 4));
  const a = f.slice();
  const b = new Float32Array(f.length);
  for (let i = 0; i < 3; i++) {
    const r = ((i < m ? lo : hi) - 1) / 2;
    boxPass(a, b, w, h, r, true);
    boxPass(b, a, w, h, r, false);
  }
  return a;
}

function boxPass(src: Float32Array, dst: Float32Array, w: number, h: number, r: number, horizontal: boolean): void {
  const n = horizontal ? w : h, lines = horizontal ? h : w;
  const step = horizontal ? 1 : w;
  const norm = 1 / (2 * r + 1);
  for (let l = 0; l < lines; l++) {
    const base = horizontal ? l * w : l;
    // values outside the image are 0 (transparent)
    let acc = 0;
    for (let k = -r; k <= r; k++) if (k >= 0 && k < n) acc += src[base + k * step];
    for (let i = 0; i < n; i++) {
      dst[base + i * step] = acc * norm;
      const add = i + r + 1, sub = i - r;
      if (add < n) acc += src[base + add * step];
      if (sub >= 0) acc -= src[base + sub * step];
    }
  }
}

/** Exact Euclidean distance from every pixel to the nearest pixel where `seed` is true (Felzenszwalb & Huttenlocher). */
export function distanceField(seed: (i: number) => boolean, w: number, h: number): Float32Array {
  const INF = 1e20;
  const g = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) g[i] = seed(i) ? 0 : INF;
  const f = new Float32Array(Math.max(w, h));
  const d = new Float32Array(Math.max(w, h));
  const v = new Int32Array(Math.max(w, h));
  const z = new Float32Array(Math.max(w, h) + 1);
  const pass = (n: number, get: (k: number) => number, set: (k: number, x: number) => void) => {
    for (let q = 0; q < n; q++) f[q] = get(q);
    let k = 0;
    v[0] = 0;
    z[0] = -INF;
    z[1] = INF;
    for (let q = 1; q < n; q++) {
      let s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
      while (s <= z[k]) {
        k--;
        s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
      }
      k++;
      v[k] = q;
      z[k] = s;
      z[k + 1] = INF;
    }
    k = 0;
    for (let q = 0; q < n; q++) {
      while (z[k + 1] < q) k++;
      d[q] = (q - v[k]) * (q - v[k]) + f[v[k]];
    }
    for (let q = 0; q < n; q++) set(q, d[q]);
  };
  for (let x = 0; x < w; x++) pass(h, (y) => g[y * w + x], (y, val) => (g[y * w + x] = val));
  for (let y = 0; y < h; y++) pass(w, (x) => g[y * w + x], (x, val) => (g[y * w + x] = val));
  for (let i = 0; i < g.length; i++) g[i] = Math.sqrt(g[i]);
  return g;
}

function shift(f: Float32Array, w: number, h: number, dx: number, dy: number, outside: number): Float32Array {
  const o = new Float32Array(f.length);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const sx = x - dx, sy = y - dy;
      o[y * w + x] = sx < 0 || sy < 0 || sx >= w || sy >= h ? outside : f[sy * w + sx];
    }
  return o;
}

/** "Choke" (0..1) hardens a blurred mask before blurring, like Photoshop's spread/choke. */
const choked = (v: number, choke: number) => (choke <= 0 ? v : Math.min(1, v / Math.max(1e-6, 1 - choke)));

// ── colour helpers ────────────────────────────────────────────────────────

function gradientAt(stops: GradientStop[], t: number): RGBA {
  const s = stops.length ? stops : [{ offset: 0, color: { r: 0, g: 0, b: 0, a: 1 } }, { offset: 1, color: { r: 255, g: 255, b: 255, a: 1 } }];
  if (t <= s[0].offset) return s[0].color;
  for (let i = 0; i < s.length - 1; i++) {
    const a = s[i], b = s[i + 1];
    if (t <= b.offset) {
      const k = (t - a.offset) / Math.max(1e-9, b.offset - a.offset);
      return { r: a.color.r + (b.color.r - a.color.r) * k, g: a.color.g + (b.color.g - a.color.g) * k, b: a.color.b + (b.color.b - a.color.b) * k, a: a.color.a + (b.color.a - a.color.a) * k };
    }
  }
  return s[s.length - 1].color;
}

/** Straight-alpha source-over of a layer (colour per pixel with coverage `cov`) beneath or above `dst`. */
function over(dst: Uint8ClampedArray, i: number, c: RGBA, cov: number, beneath: boolean): void {
  const as = Math.min(1, Math.max(0, cov)) * c.a;
  if (as <= 0) return;
  const ad = dst[i + 3] / 255;
  if (beneath) {
    const ao = ad + as * (1 - ad);
    if (ao <= 0) return;
    dst[i] = (dst[i] * ad + c.r * as * (1 - ad)) / ao;
    dst[i + 1] = (dst[i + 1] * ad + c.g * as * (1 - ad)) / ao;
    dst[i + 2] = (dst[i + 2] * ad + c.b * as * (1 - ad)) / ao;
    dst[i + 3] = ao * 255;
  } else {
    const ao = as + ad * (1 - as);
    dst[i] = (c.r * as + dst[i] * ad * (1 - as)) / ao;
    dst[i + 1] = (c.g * as + dst[i + 1] * ad * (1 - as)) / ao;
    dst[i + 2] = (c.b * as + dst[i + 2] * ad * (1 - as)) / ao;
    dst[i + 3] = ao * 255;
  }
}

// ── the styles ────────────────────────────────────────────────────────────

export function hasLayerStyles(effects: Effect[]): boolean {
  return effects.some((e) => e.enabled && isStyle(e));
}
function isStyle(e: Effect): e is StyleEffect {
  return e.type === 'innerShadow' || e.type === 'innerGlow' || e.type === 'bevel' || e.type === 'layerStroke' || e.type === 'colorOverlay' || e.type === 'gradientOverlay' || e.type === 'satin';
}

/** Apply the enabled layer styles of `effects` to `src` (returns a new buffer). */
export function applyLayerStyles(src: PixelBuffer, effects: Effect[], scale: number, fillOpacity = 1): PixelBuffer {
  const styles = effects.filter((e): e is StyleEffect => e.enabled && isStyle(e));
  if (!styles.length && fillOpacity >= 1) return src;
  const { width: w, height: h } = src;
  const N = w * h;
  const out = src.data.slice();
  const A = new Float32Array(N);
  for (let i = 0; i < N; i++) A[i] = src.data[i * 4 + 3] / 255;
  const get = <T extends StyleEffect['type']>(t: T) => styles.filter((e): e is Extract<StyleEffect, { type: T }> => e.type === t);

  // content bounding box (for gradient overlay geometry)
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      if (A[y * w + x] > 0) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
  if (x1 < 0) return src;
  // styles that sit on the content build up in their own layer, so that fill
  // opacity can fade the content while they keep their strength
  const inner = new Uint8ClampedArray(N * 4);
  const paint = (i: number, c: RGBA, t: number) => over(inner, i * 4, c, t, false);

  // shared bevel shading (computed once per bevel style)
  const bevelShade = (b: Extract<StyleEffect, { type: 'bevel' }>, outerField: boolean) => {
    const size = Math.max(1, b.size * scale);
    // height map: inner bevels rise from the edge inwards; outer ones fall away outside the shape
    const H = blurField(A, w, h, size);
    const sm = b.soften > 0 ? blurField(H, w, h, b.soften * scale) : H;
    const dir = b.direction === 'down' ? -1 : 1;
    const ang = (b.angle * Math.PI) / 180, alt = (b.altitude * Math.PI) / 180;
    const L = [Math.cos(ang) * Math.cos(alt), -Math.sin(ang) * Math.cos(alt), Math.sin(alt)];
    const shade = new Float32Array(N);
    const k = (b.depth / 100) * size * dir * (outerField ? -1 : 1);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        const xl = x > 0 ? sm[i - 1] : sm[i], xr = x < w - 1 ? sm[i + 1] : sm[i];
        const yu = y > 0 ? sm[i - w] : sm[i], yd = y < h - 1 ? sm[i + w] : sm[i];
        const nx = -(xr - xl) * 0.5 * k, ny = -(yd - yu) * 0.5 * k;
        const len = Math.hypot(nx, ny, 1);
        // lit relative to a flat surface: 0 on flat areas
        shade[i] = (nx * L[0] + ny * L[1] + L[2]) / len - L[2];
      }
    return shade;
  };

  // outer bevel parts go beneath the content (outside its shape)
  for (const b of get('bevel')) {
    if (b.style !== 'outer' && b.style !== 'emboss' && b.style !== 'pillow') continue;
    const shade = bevelShade(b, b.style === 'pillow');
    const reach = blurField(A, w, h, Math.max(1, b.size * scale) * 2);
    for (let i = 0; i < N; i++) {
      const outside = (1 - A[i]) * Math.min(1, reach[i] * 4);
      if (outside <= 0) continue;
      const s = shade[i] * 3;
      if (s > 0) over(out, i * 4, b.highlight, outside * s * b.highlightOpacity, true);
      else if (s < 0) over(out, i * 4, b.shadow, outside * -s * b.shadowOpacity, true);
    }
  }

  // fills on the content
  for (const e of get('colorOverlay'))
    for (let i = 0; i < N; i++) if (A[i] > 0) paint(i, e.color, e.opacity);

  for (const e of get('gradientOverlay')) {
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
    const ang = (e.angle * Math.PI) / 180;
    const ux = Math.cos(ang), uy = -Math.sin(ang);
    // project the bounding box on the gradient direction
    const half = (Math.abs(ux) * (x1 - x0) + Math.abs(uy) * (y1 - y0)) / 2 || 1;
    const rad = Math.hypot(x1 - x0, y1 - y0) / 2 || 1;
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        if (A[i] <= 0) continue;
        let t = e.style === 'radial' ? Math.hypot(x - cx, y - cy) / rad : ((x - cx) * ux + (y - cy) * uy) / (2 * half) + 0.5;
        t = Math.min(1, Math.max(0, e.reverse ? 1 - t : t));
        const c = gradientAt(e.stops, t);
        paint(i, c, e.opacity);
      }
  }

  for (const e of get('satin')) {
    // two shifted, blurred copies of the shape; their difference makes the silky bands
    const dx = Math.round(e.dx * scale), dy = Math.round(e.dy * scale);
    const a = blurField(shift(A, w, h, dx, dy, 0), w, h, e.blur * scale);
    const b = blurField(shift(A, w, h, -dx, -dy, 0), w, h, e.blur * scale);
    for (let i = 0; i < N; i++) {
      if (A[i] <= 0) continue;
      let v = Math.abs(a[i] - b[i]);
      if (e.invert) v = 1 - v;
      paint(i, e.color, v * e.opacity);
    }
  }

  for (const e of get('innerGlow')) {
    const inv = new Float32Array(N);
    for (let i = 0; i < N; i++) inv[i] = 1 - A[i];
    const g = blurField(inv, w, h, e.blur * scale);
    for (let i = 0; i < N; i++) {
      if (A[i] <= 0) continue;
      const edge = choked(g[i] * 2, e.choke);
      const v = e.source === 'center' ? 1 - Math.min(1, edge) : edge;
      paint(i, e.color, v * e.opacity);
    }
  }

  for (const e of get('innerShadow')) {
    // the shape's complement, shifted by the light offset and blurred, seen through the shape
    const inv = new Float32Array(N);
    for (let i = 0; i < N; i++) inv[i] = 1 - A[i];
    const sh = blurField(shift(inv, w, h, Math.round(e.dx * scale), Math.round(e.dy * scale), 1), w, h, e.blur * scale);
    for (let i = 0; i < N; i++) if (A[i] > 0) paint(i, e.color, choked(sh[i], e.choke) * e.opacity);
  }

  for (const b of get('bevel')) {
    if (b.style === 'outer') continue;
    const shade = bevelShade(b, false);
    for (let i = 0; i < N; i++) {
      if (A[i] <= 0) continue;
      const s = shade[i] * 3;
      if (s > 0) paint(i, b.highlight, s * b.highlightOpacity);
      else if (s < 0) paint(i, b.shadow, -s * b.shadowOpacity);
    }
  }

  // fade the content by the fill opacity, then lay the inner styles on it, clipped to the shape
  if (fillOpacity < 1) for (let i = 0; i < N; i++) out[i * 4 + 3] = Math.round(out[i * 4 + 3] * fillOpacity);
  for (let i = 0; i < N; i++) {
    const ia = inner[i * 4 + 3];
    if (!ia || A[i] <= 0) continue;
    over(out, i * 4, { r: inner[i * 4], g: inner[i * 4 + 1], b: inner[i * 4 + 2], a: 1 }, (ia / 255) * A[i], false);
  }

  // stroke last, on top, from exact distances to the shape's edge
  for (const e of get('layerStroke')) {
    const size = e.size * scale;
    const outsideD = distanceField((i) => A[i] >= 0.5, w, h);
    const insideD = distanceField((i) => A[i] < 0.5, w, h);
    for (let i = 0; i < N; i++) {
      const inShape = A[i] >= 0.5;
      // signed distance to the edge (negative inside), measured at pixel centres
      const sd = inShape ? -(insideD[i] - 0.5) : outsideD[i] - 0.5;
      let lo: number, hi: number;
      if (e.position === 'outside') [lo, hi] = [0, size];
      else if (e.position === 'inside') [lo, hi] = [-size, 0];
      else [lo, hi] = [-size / 2, size / 2];
      // 1-px anti-aliased band [lo, hi]
      const cov = Math.max(0, Math.min(1, sd - lo + 0.5)) * Math.max(0, Math.min(1, hi - sd + 0.5));
      if (cov > 0) over(out, i * 4, e.color, cov * e.opacity, false);
    }
  }
  return { ...src, data: out };
}

/** Extra room (document units) a node's styles need beyond its content. */
export function layerStylePadding(effects: Effect[]): number {
  let pad = 0;
  for (const e of effects) {
    if (!e.enabled) continue;
    if (e.type === 'layerStroke') pad = Math.max(pad, e.position === 'inside' ? 0 : e.position === 'center' ? e.size / 2 + 1 : e.size + 1);
    else if (e.type === 'bevel' && e.style !== 'inner') pad = Math.max(pad, e.size * 2 + e.soften + 1);
  }
  return pad;
}
