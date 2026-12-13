import type { RGBA } from '../core/document/types';
import type { PathGeometry, SubPath } from '../core/geometry/path';
import type { Vec2 } from '../core/geometry/vec';
import { fitPolylineToSubPath } from '../core/geometry/fit';
import { SelectionMask } from '../core/selections/selectionMask';
import type { PixelBuffer } from '../engine/raster/surface';

/**
 * Generate Vector (image trace): pixels → filled vector paths, computed here on
 * the device with a plain algorithm (no model, nothing sent anywhere).
 *
 * Black and white: pixels darker than the threshold become one black shape.
 * Colour: the opaque pixels are grouped into N colours (k-means on RGB); each
 * colour becomes one compound shape, the largest at the bottom. Each region's
 * outline is followed along pixel edges, its staircase steps are smoothed and
 * the result is fitted with cubic Béziers within the given tolerance.
 */
export interface TraceOptions {
  mode: 'bw' | 'color';
  /** black and white: luminance below this is ink (0–255) */
  threshold: number;
  /** colour: how many colours (2–16) */
  colors: number;
  /** fitting tolerance in source pixels (smaller follows the pixels more closely) */
  tolerance: number;
  /** regions smaller than this many square pixels are dropped (specks) */
  minArea: number;
  /** colour: leave out colours that are (nearly) white */
  ignoreWhite: boolean;
}

export const DEFAULT_TRACE: TraceOptions = { mode: 'color', threshold: 128, colors: 6, tolerance: 1, minArea: 6, ignoreWhite: true };

export interface TraceLayer {
  color: RGBA;
  /** in the buffer's pixel space (multiply by 1 / scale and add the origin for world space) */
  geometry: PathGeometry;
  /** pixels covered */
  area: number;
}

export interface TraceResult {
  layers: TraceLayer[];
  /** stopped early at the path budget */
  truncated: boolean;
}

/** keeps a document usable: past this many subpaths the trace stops and says so */
export const MAX_SUBPATHS = 6000;

const lum = (r: number, g: number, b: number) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

export function traceImage(buf: PixelBuffer, o: TraceOptions): TraceResult {
  const { width: W, height: H, data } = buf;
  const n = W * H;
  const layers: Array<{ color: RGBA; mask: Uint8Array; area: number }> = [];
  if (o.mode === 'bw') {
    const mask = new Uint8Array(n);
    let area = 0;
    for (let i = 0; i < n; i++) {
      const a = data[i * 4 + 3];
      if (a >= 128 && lum(data[i * 4], data[i * 4 + 1], data[i * 4 + 2]) < o.threshold) {
        mask[i] = 255;
        area++;
      }
    }
    if (area) layers.push({ color: { r: 0, g: 0, b: 0, a: 1 }, mask, area });
  } else {
    const k = Math.max(2, Math.min(16, Math.round(o.colors)));
    const { centers, labels } = kmeans(data, n, k);
    const counts = new Array(centers.length).fill(0);
    for (let i = 0; i < n; i++) if (labels[i] >= 0) counts[labels[i]]++;
    const order = centers.map((_, i) => i).filter((i) => counts[i] > 0).sort((a, b) => counts[b] - counts[a]);
    for (const c of order) {
      const [r, g, b] = centers[c];
      if (o.ignoreWhite && r > 242 && g > 242 && b > 242) continue;
      const mask = new Uint8Array(n);
      for (let i = 0; i < n; i++) if (labels[i] === c) mask[i] = 255;
      layers.push({ color: { r: Math.round(r), g: Math.round(g), b: Math.round(b), a: 1 }, mask, area: counts[c] });
    }
    // every colour but the top one grows by a pixel under its neighbours, so no seams show between shapes
    for (let li = 0; li < layers.length - 1; li++) layers[li].mask = dilate(layers[li].mask, W, H);
  }
  let budget = MAX_SUBPATHS;
  let truncated = false;
  const out: TraceLayer[] = [];
  for (const l of layers) {
    if (budget <= 0) {
      truncated = true;
      break;
    }
    const loops = new SelectionMask(0, 0, W, H, l.mask).contours();
    const subpaths: SubPath[] = [];
    for (const loop of loops) {
      if (Math.abs(signedArea(loop)) < o.minArea) continue;
      if (budget-- <= 0) {
        truncated = true;
        break;
      }
      const smooth = smoothLoop(densify(loop, cornerFlags(loop)));
      const sp = fitPolylineToSubPath(smooth, true, Math.max(0.2, o.tolerance), 40);
      if (sp.points.length >= 3) subpaths.push({ ...sp, closed: true });
    }
    if (subpaths.length) out.push({ color: l.color, geometry: { subpaths, fillRule: 'evenodd' }, area: l.area });
  }
  return { layers: out, truncated };
}

function signedArea(p: Vec2[]): number {
  let a = 0;
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) a += (p[j].x + p[i].x) * (p[j].y - p[i].y);
  return a / 2;
}

/**
 * Real corners of a pixel outline: a turn with a straight run of at least
 * three pixels on both sides (a staircase on a slope always has a short step
 * on one side). These stay where they are while the steps are smoothed.
 */
function cornerFlags(loop: Vec2[]): boolean[] {
  const m = loop.length;
  const len = (i: number) => {
    const a = loop[(i + m) % m], b = loop[(i + 1 + m) % m];
    return Math.hypot(b.x - a.x, b.y - a.y);
  };
  return loop.map((_, i) => len(i - 1) >= 3 && len(i) >= 3);
}

/** the outline's lattice points one pixel apart (the contour keeps only its turns); corners carry their flag */
function densify(loop: Vec2[], corners: boolean[]): Array<Vec2 & { pin?: boolean }> {
  const out: Array<Vec2 & { pin?: boolean }> = [];
  for (let i = 0; i < loop.length; i++) {
    const a = loop[i], b = loop[(i + 1) % loop.length];
    const steps = Math.max(1, Math.round(Math.hypot(b.x - a.x, b.y - a.y)));
    out.push({ x: a.x, y: a.y, pin: corners[i] });
    for (let s = 1; s < steps; s++) out.push({ x: a.x + ((b.x - a.x) * s) / steps, y: a.y + ((b.y - a.y) * s) / steps });
  }
  return out;
}

/**
 * A closed moving average over three points, twice: pixel steps become
 * slopes, long edges stay straight and real corners stay sharp.
 */
function smoothLoop(p: Array<Vec2 & { pin?: boolean }>): Vec2[] {
  let cur: Vec2[] = p;
  for (let it = 0; it < 2; it++) {
    const m = cur.length;
    const next: Vec2[] = new Array(m);
    for (let i = 0; i < m; i++) {
      const a = cur[(i - 1 + m) % m], b = cur[i], c = cur[(i + 1) % m];
      next[i] = p[i].pin ? b : { x: (a.x + 2 * b.x + c.x) / 4, y: (a.y + 2 * b.y + c.y) / 4 };
    }
    cur = next;
  }
  return cur;
}

function dilate(mask: Uint8Array, W: number, H: number): Uint8Array {
  const out = mask.slice();
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      if (mask[y * W + x]) continue;
      if ((x > 0 && mask[y * W + x - 1]) || (x < W - 1 && mask[y * W + x + 1]) || (y > 0 && mask[(y - 1) * W + x]) || (y < H - 1 && mask[(y + 1) * W + x])) out[y * W + x] = 255;
    }
  return out;
}

/**
 * k-means on the opaque pixels' RGB. Centres start spread over the pixels'
 * luminance order (deterministic: the same image always traces the same way)
 * and are refined on a sample, then every pixel takes its nearest centre
 * (transparent pixels get −1).
 */
export function kmeans(data: Uint8ClampedArray, n: number, k: number): { centers: Array<[number, number, number]>; labels: Int16Array } {
  const opaque: number[] = [];
  for (let i = 0; i < n; i++) if (data[i * 4 + 3] >= 128) opaque.push(i);
  const labels = new Int16Array(n).fill(-1);
  if (!opaque.length) return { centers: [], labels };
  // a fixed-stride sample of at most 20 000 pixels
  const stride = Math.max(1, Math.floor(opaque.length / 20000));
  const sample: number[] = [];
  for (let i = 0; i < opaque.length; i += stride) sample.push(opaque[i]);
  const dist2 = (p: number, c: readonly number[]) => {
    const dr = data[p * 4] - c[0], dg = data[p * 4 + 1] - c[1], db = data[p * 4 + 2] - c[2];
    return dr * dr + dg * dg + db * db;
  };
  const nearestIn = (centers: Array<[number, number, number]>, p: number): [number, number] => {
    let best = 0, bd = Infinity;
    for (let c = 0; c < centers.length; c++) {
      const d = dist2(p, centers[c]);
      if (d < bd) {
        bd = d;
        best = c;
      }
    }
    return [best, bd];
  };
  // k-means++ seeding (a small colour that differs a lot from the dominant one still gets its own
  // centre) with a fixed seed, so the same image always traces the same; the best of three runs
  let best: { centers: Array<[number, number, number]>; cost: number } | null = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    const rand = seeded(0x9e3779b9 + attempt * 7919);
    const centers: Array<[number, number, number]> = [];
    const first = sample[Math.floor(rand() * sample.length)];
    centers.push([data[first * 4], data[first * 4 + 1], data[first * 4 + 2]]);
    const d = sample.map((p) => dist2(p, centers[0]));
    while (centers.length < k) {
      let total = 0;
      for (const v of d) total += v;
      if (total <= 0) break; // fewer distinct colours than k
      let r = rand() * total;
      let pick = d.length - 1;
      for (let i = 0; i < d.length; i++) {
        r -= d[i];
        if (r <= 0) {
          pick = i;
          break;
        }
      }
      const p = sample[pick];
      const c: [number, number, number] = [data[p * 4], data[p * 4 + 1], data[p * 4 + 2]];
      centers.push(c);
      for (let i = 0; i < d.length; i++) d[i] = Math.min(d[i], dist2(sample[i], c));
    }
    for (let it = 0; it < 20; it++) {
      const sum = centers.map(() => [0, 0, 0, 0]);
      for (const p of sample) {
        const c = nearestIn(centers, p)[0];
        sum[c][0] += data[p * 4];
        sum[c][1] += data[p * 4 + 1];
        sum[c][2] += data[p * 4 + 2];
        sum[c][3]++;
      }
      let moved = 0;
      for (let c = 0; c < centers.length; c++) {
        if (!sum[c][3]) continue;
        const nc: [number, number, number] = [sum[c][0] / sum[c][3], sum[c][1] / sum[c][3], sum[c][2] / sum[c][3]];
        moved = Math.max(moved, Math.abs(nc[0] - centers[c][0]) + Math.abs(nc[1] - centers[c][1]) + Math.abs(nc[2] - centers[c][2]));
        centers[c] = nc;
      }
      if (moved < 0.5) break;
    }
    let cost = 0;
    for (const p of sample) cost += nearestIn(centers, p)[1];
    if (!best || cost < best.cost) best = { centers, cost };
  }
  const centers = best!.centers;
  for (const p of opaque) labels[p] = nearestIn(centers, p)[0];
  return { centers, labels };
}

/** a small seeded PRNG (mulberry32): the same seed gives the same sequence */
function seeded(seed: number): () => number {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

