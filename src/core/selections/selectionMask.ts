import type { Vec2 } from '../geometry/vec';
import type { Rect } from '../geometry/rect';
import type { Mat } from '../geometry/matrix';
import { apply, invert } from '../geometry/matrix';

export type SelectionOp = 'replace' | 'add' | 'subtract' | 'intersect';

/**
 * Pixel selection in world coordinates: an 8-bit soft mask over an integer
 * rectangle (normally the document's canvas bounds). 255 = fully selected.
 */
export class SelectionMask {
  constructor(
    readonly x: number,
    readonly y: number,
    readonly width: number,
    readonly height: number,
    readonly data: Uint8Array = new Uint8Array(width * height),
  ) {
    if (data.length !== width * height) throw new RangeError('Selection data size mismatch');
  }

  static fromBounds(b: Rect): SelectionMask {
    const x = Math.floor(b.x), y = Math.floor(b.y);
    return new SelectionMask(x, y, Math.max(1, Math.ceil(b.x + b.width) - x), Math.max(1, Math.ceil(b.y + b.height) - y));
  }

  blank(): SelectionMask {
    return new SelectionMask(this.x, this.y, this.width, this.height);
  }

  clone(): SelectionMask {
    return new SelectionMask(this.x, this.y, this.width, this.height, this.data.slice());
  }

  all(): SelectionMask {
    return new SelectionMask(this.x, this.y, this.width, this.height, new Uint8Array(this.width * this.height).fill(255));
  }

  /** value at world pixel (x, y) in 0..255 */
  sample(wx: number, wy: number): number {
    const px = Math.floor(wx) - this.x, py = Math.floor(wy) - this.y;
    if (px < 0 || py < 0 || px >= this.width || py >= this.height) return 0;
    return this.data[py * this.width + px];
  }

  isEmpty(): boolean {
    for (let i = 0; i < this.data.length; i++) if (this.data[i]) return false;
    return true;
  }

  /** tight world bounds of selected pixels */
  bounds(): Rect | null {
    let minX = Infinity, minY = Infinity, maxX = -1, maxY = -1;
    for (let y = 0; y < this.height; y++)
      for (let x = 0; x < this.width; x++)
        if (this.data[y * this.width + x]) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
    if (maxX < 0) return null;
    return { x: this.x + minX, y: this.y + minY, width: maxX - minX + 1, height: maxY - minY + 1 };
  }

  /** Rasterize a closed polygon (world coords) with 4× vertical supersampling and exact horizontal coverage. */
  polygon(points: Vec2[], antialias = true): SelectionMask {
    const out = this.blank();
    if (points.length < 3) return out;
    const subs = antialias ? 4 : 1;
    const row = new Float32Array(this.width + 2);
    let minY = Infinity, maxY = -Infinity;
    for (const p of points) {
      minY = Math.min(minY, p.y);
      maxY = Math.max(maxY, p.y);
    }
    const y0 = Math.max(0, Math.floor(minY - this.y));
    const y1 = Math.min(this.height - 1, Math.ceil(maxY - this.y));
    const xs: Array<{ x: number; w: number }> = [];
    for (let py = y0; py <= y1; py++) {
      row.fill(0);
      for (let s = 0; s < subs; s++) {
        const wy = this.y + py + (s + 0.5) / subs;
        xs.length = 0;
        for (let i = 0, n = points.length; i < n; i++) {
          const a = points[i], b = points[(i + 1) % n];
          if ((a.y <= wy && b.y > wy) || (b.y <= wy && a.y > wy)) {
            xs.push({ x: a.x + ((wy - a.y) / (b.y - a.y)) * (b.x - a.x) - this.x, w: b.y > a.y ? 1 : -1 });
          }
        }
        xs.sort((p, q) => p.x - q.x);
        let wind = 0;
        for (let i = 0; i < xs.length - 1; i++) {
          wind += xs[i].w;
          if (wind === 0) continue; // nonzero rule
          const xa = Math.max(0, xs[i].x), xb = Math.min(this.width, xs[i + 1].x);
          if (xb <= xa) continue;
          const ia = Math.floor(xa), ib = Math.floor(xb);
          const k = 1 / subs;
          if (!antialias) {
            for (let x = Math.round(xa); x < Math.round(xb); x++) row[x] += 1;
            continue;
          }
          if (ia === ib) row[ia] += (xb - xa) * k;
          else {
            row[ia] += (ia + 1 - xa) * k;
            for (let x = ia + 1; x < ib; x++) row[x] += k;
            if (ib < this.width) row[ib] += (xb - ib) * k;
          }
        }
      }
      for (let x = 0; x < this.width; x++) out.data[py * this.width + x] = Math.round(Math.min(1, row[x]) * 255);
    }
    return out;
  }

  rect(r: Rect, antialias = false): SelectionMask {
    return this.polygon([{ x: r.x, y: r.y }, { x: r.x + r.width, y: r.y }, { x: r.x + r.width, y: r.y + r.height }, { x: r.x, y: r.y + r.height }], antialias);
  }

  ellipse(r: Rect, antialias = true): SelectionMask {
    const n = Math.max(32, Math.min(720, Math.ceil((r.width + r.height) * 0.75)));
    const pts: Vec2[] = [];
    const cx = r.x + r.width / 2, cy = r.y + r.height / 2;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      pts.push({ x: cx + (r.width / 2) * Math.cos(a), y: cy + (r.height / 2) * Math.sin(a) });
    }
    return this.polygon(pts, antialias);
  }

  /** Combine with another mask covering the same bounds. */
  combine(other: SelectionMask, op: SelectionOp): SelectionMask {
    if (other.x !== this.x || other.y !== this.y || other.width !== this.width || other.height !== this.height) throw new RangeError('Selection bounds differ');
    if (op === 'replace') return other.clone();
    const out = this.blank();
    const a = this.data, b = other.data, d = out.data;
    for (let i = 0; i < d.length; i++) {
      if (op === 'add') d[i] = Math.max(a[i], b[i]);
      else if (op === 'subtract') d[i] = Math.round((a[i] * (255 - b[i])) / 255);
      else d[i] = Math.min(a[i], b[i]);
    }
    return out;
  }

  invert(): SelectionMask {
    const out = this.blank();
    for (let i = 0; i < this.data.length; i++) out.data[i] = 255 - this.data[i];
    return out;
  }

  /** Gaussian feather with σ = radius/2 (radius ≈ visible softness extent). */
  feather(radius: number): SelectionMask {
    if (radius <= 0) return this.clone();
    const sigma = radius / 2;
    const r = Math.ceil(sigma * 3);
    const k = new Float32Array(2 * r + 1);
    let s = 0;
    for (let i = -r; i <= r; i++) s += k[i + r] = Math.exp(-(i * i) / (2 * sigma * sigma));
    for (let i = 0; i < k.length; i++) k[i] /= s;
    const w = this.width, h = this.height;
    const tmp = new Float32Array(w * h);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        let acc = 0;
        for (let j = -r; j <= r; j++) {
          const xx = x + j;
          if (xx >= 0 && xx < w) acc += this.data[y * w + xx] * k[j + r];
        }
        tmp[y * w + x] = acc;
      }
    const out = this.blank();
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        let acc = 0;
        for (let j = -r; j <= r; j++) {
          const yy = y + j;
          if (yy >= 0 && yy < h) acc += tmp[yy * w + x] * k[j + r];
        }
        out.data[y * w + x] = Math.round(acc);
      }
    return out;
  }

  /** Exact Euclidean distance (px) from each pixel to the nearest pixel where `inside` is true. */
  private distanceTo(inside: (v: number) => boolean): Float32Array {
    const w = this.width, h = this.height;
    const INF = 1e20;
    const f = new Float64Array(Math.max(w, h));
    const g = new Float64Array(w * h);
    for (let i = 0; i < w * h; i++) g[i] = inside(this.data[i]) ? 0 : INF;
    const dt1 = (len: number, get: (i: number) => number, set: (i: number, v: number) => void) => {
      const v = new Int32Array(len);
      const z = new Float64Array(len + 1);
      const d = new Float64Array(len);
      for (let i = 0; i < len; i++) f[i] = get(i);
      let k = 0;
      v[0] = 0;
      z[0] = -INF;
      z[1] = INF;
      for (let q = 1; q < len; q++) {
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
      for (let q = 0; q < len; q++) {
        while (z[k + 1] < q) k++;
        d[q] = (q - v[k]) ** 2 + f[v[k]];
      }
      for (let i = 0; i < len; i++) set(i, d[i]);
    };
    for (let x = 0; x < w; x++) dt1(h, (i) => g[i * w + x], (i, val) => (g[i * w + x] = val));
    for (let y = 0; y < h; y++) dt1(w, (i) => g[y * w + i], (i, val) => (g[y * w + i] = val));
    const out = new Float32Array(w * h);
    for (let i = 0; i < w * h; i++) out[i] = Math.sqrt(g[i]);
    return out;
  }

  expand(px: number): SelectionMask {
    const d = this.distanceTo((v) => v >= 128);
    const out = this.blank();
    for (let i = 0; i < d.length; i++) out.data[i] = d[i] <= px ? 255 : 0;
    return out;
  }

  contract(px: number): SelectionMask {
    const d = this.distanceTo((v) => v < 128);
    const out = this.blank();
    for (let i = 0; i < d.length; i++) out.data[i] = d[i] > px ? 255 : 0;
    return out;
  }

  /** Affine-transform the selection (world matrix), nearest sampling. */
  transform(m: Mat): SelectionMask {
    const inv = invert(m);
    const out = this.blank();
    if (!inv) return out;
    for (let y = 0; y < this.height; y++)
      for (let x = 0; x < this.width; x++) {
        const s = apply(inv, { x: this.x + x + 0.5, y: this.y + y + 0.5 });
        out.data[y * this.width + x] = this.sample(s.x, s.y);
      }
    return out;
  }

  /** Marching-squares contours at 50% for "marching ants" display (world coordinates). */
  contours(): Vec2[][] {
    const w = this.width, h = this.height;
    const on = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h && this.data[y * w + x] >= 128;
    // collect boundary edges between on/off pixels, then chain them
    const edges = new Map<string, string[]>();
    const add = (ax: number, ay: number, bx: number, by: number) => {
      const a = `${ax},${ay}`, b = `${bx},${by}`;
      if (!edges.has(a)) edges.set(a, []);
      edges.get(a)!.push(b);
    };
    for (let y = -1; y < h; y++)
      for (let x = -1; x < w; x++) {
        const c = on(x, y);
        if (c !== on(x + 1, y)) {
          if (c) add(x + 1, y, x + 1, y + 1);
          else add(x + 1, y + 1, x + 1, y);
        }
        if (c !== on(x, y + 1)) {
          if (c) add(x + 1, y + 1, x, y + 1);
          else add(x, y + 1, x + 1, y + 1);
        }
      }
    const loops: Vec2[][] = [];
    for (const [start] of edges) {
      while (edges.get(start)?.length) {
        const loop: Vec2[] = [];
        let cur = start;
        let guard = 0;
        while (guard++ < 1e7) {
          const nexts = edges.get(cur);
          if (!nexts || !nexts.length) break;
          const nxt = nexts.pop()!;
          const [x, y] = cur.split(',').map(Number);
          loop.push({ x: this.x + x, y: this.y + y });
          cur = nxt;
          if (cur === start) break;
        }
        if (loop.length > 2) loops.push(simplifyCollinear(loop));
      }
    }
    return loops;
  }

  /** selected area in px² (soft pixels count fractionally) */
  area(): number {
    let s = 0;
    for (let i = 0; i < this.data.length; i++) s += this.data[i];
    return s / 255;
  }
}

function simplifyCollinear(loop: Vec2[]): Vec2[] {
  const out: Vec2[] = [];
  const n = loop.length;
  for (let i = 0; i < n; i++) {
    const a = loop[(i - 1 + n) % n], b = loop[i], c = loop[(i + 1) % n];
    if ((b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x) !== 0) out.push(b);
  }
  return out.length >= 3 ? out : loop;
}
