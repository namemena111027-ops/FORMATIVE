import type { PixelBuffer } from './surface';
import type { Vec2 } from '../../core/geometry/vec';

/** 3×3 homography (row-major) mapping (x,y,1). */
export type Homography = [number, number, number, number, number, number, number, number, number];

/** Solve the homography mapping 4 source points onto 4 destination points (DLT, Gaussian elimination). */
export function homographyFromPoints(src: Vec2[], dst: Vec2[]): Homography | null {
  const A: number[][] = [];
  for (let i = 0; i < 4; i++) {
    const { x, y } = src[i];
    const { x: u, y: v } = dst[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y, u]);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y, v]);
  }
  const n = 8;
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(A[r][c]) > Math.abs(A[piv][c])) piv = r;
    if (Math.abs(A[piv][c]) < 1e-12) return null;
    [A[c], A[piv]] = [A[piv], A[c]];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = A[r][c] / A[c][c];
      for (let k = c; k <= n; k++) A[r][k] -= f * A[c][k];
    }
  }
  const h = A.map((row, i) => row[n] / row[i]);
  return [h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7], 1];
}

export function applyHomography(H: Homography, p: Vec2): Vec2 {
  const w = H[6] * p.x + H[7] * p.y + H[8];
  return { x: (H[0] * p.x + H[1] * p.y + H[2]) / w, y: (H[3] * p.x + H[4] * p.y + H[5]) / w };
}

export function invertHomography(H: Homography): Homography | null {
  const [a, b, c, d, e, f, g, h, i] = H;
  const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
  const det = a * A + b * B + c * C;
  if (Math.abs(det) < 1e-14) return null;
  const inv = [A, -(b * i - c * h), b * f - c * e, B, a * i - c * g, -(a * f - c * d), C, -(a * h - b * g), a * e - b * d].map((v) => v / det);
  return inv as Homography;
}

function bilinearRGBA(src: PixelBuffer, x: number, y: number, out: number[]): void {
  const { width: w, height: h, data } = src;
  const x0 = Math.floor(x), y0 = Math.floor(y);
  const fx = x - x0, fy = y - y0;
  out[0] = out[1] = out[2] = out[3] = 0;
  for (let dy = 0; dy <= 1; dy++)
    for (let dx = 0; dx <= 1; dx++) {
      const xx = x0 + dx, yy = y0 + dy;
      if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
      const wt = (dx ? fx : 1 - fx) * (dy ? fy : 1 - fy);
      const o = (yy * w + xx) * 4;
      const a = data[o + 3] * wt;
      out[0] += data[o] * a; out[1] += data[o + 1] * a; out[2] += data[o + 2] * a; out[3] += a;
    }
  if (out[3] > 0) {
    out[0] /= out[3]; out[1] /= out[3]; out[2] /= out[3];
  }
}

/**
 * Perspective / skew / distort: maps the source rectangle's corners
 * (TL, TR, BR, BL) to `corners`. Output buffer has the given size.
 */
export function perspectiveWarp(src: PixelBuffer, corners: Vec2[], outW: number, outH: number): PixelBuffer {
  const srcCorners = [{ x: 0, y: 0 }, { x: src.width, y: 0 }, { x: src.width, y: src.height }, { x: 0, y: src.height }];
  const H = homographyFromPoints(srcCorners, corners);
  const inv = H && invertHomography(H);
  if (!inv) throw new Error('Degenerate perspective quad');
  const out = new Uint8ClampedArray(outW * outH * 4);
  const px = [0, 0, 0, 0];
  for (let y = 0; y < outH; y++)
    for (let x = 0; x < outW; x++) {
      const s = applyHomography(inv, { x: x + 0.5, y: y + 0.5 });
      if (s.x < -1 || s.y < -1 || s.x > src.width + 1 || s.y > src.height + 1) continue;
      bilinearRGBA(src, s.x - 0.5, s.y - 0.5, px);
      const o = (y * outW + x) * 4;
      out[o] = px[0]; out[o + 1] = px[1]; out[o + 2] = px[2]; out[o + 3] = px[3];
    }
  return { width: outW, height: outH, channels: 4, data: out };
}

/**
 * Liquify displacement field: dx/dy per pixel (backward mapping: output(x,y) = src(x+dx, y+dy)).
 */
export interface FieldRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export class DisplacementField {
  readonly dx: Float32Array;
  readonly dy: Float32Array;
  constructor(readonly width: number, readonly height: number) {
    this.dx = new Float32Array(width * height);
    this.dy = new Float32Array(width * height);
  }
  /** Forward-warp "push" brush: moves content along (vx, vy) inside a soft circular brush. */
  push(cx: number, cy: number, radius: number, vx: number, vy: number, pressure = 1): FieldRect | null {
    const r2 = radius * radius;
    const x0 = Math.max(0, Math.floor(cx - radius)), x1 = Math.min(this.width - 1, Math.ceil(cx + radius));
    const y0 = Math.max(0, Math.floor(cy - radius)), y1 = Math.min(this.height - 1, Math.ceil(cy + radius));
    for (let y = y0; y <= y1; y++)
      for (let x = x0; x <= x1; x++) {
        const d2 = (x - cx) ** 2 + (y - cy) ** 2;
        if (d2 >= r2) continue;
        const f = (1 - d2 / r2) ** 2 * pressure;
        const i = y * this.width + x;
        this.dx[i] -= vx * f;
        this.dy[i] -= vy * f;
      }
    return x0 <= x1 && y0 <= y1 ? { x: x0, y: y0, width: x1 - x0 + 1, height: y1 - y0 + 1 } : null;
  }
  /** Reconstruct (restore) brush: decays displacement toward zero. */
  restore(cx: number, cy: number, radius: number, amount = 0.5): FieldRect | null {
    const r2 = radius * radius;
    const x0 = Math.max(0, Math.floor(cx - radius)), x1 = Math.min(this.width - 1, Math.ceil(cx + radius));
    const y0 = Math.max(0, Math.floor(cy - radius)), y1 = Math.min(this.height - 1, Math.ceil(cy + radius));
    for (let y = y0; y <= y1; y++)
      for (let x = x0; x <= x1; x++) {
        const d2 = (x - cx) ** 2 + (y - cy) ** 2;
        if (d2 >= r2) continue;
        const f = 1 - (1 - d2 / r2) * amount;
        const i = y * this.width + x;
        this.dx[i] *= f;
        this.dy[i] *= f;
      }
    return x0 <= x1 && y0 <= y1 ? { x: x0, y: y0, width: x1 - x0 + 1, height: y1 - y0 + 1 } : null;
  }
  /**
   * Resample only `r` (the region a brush dab changed). Output pixels outside
   * it are unchanged because their displacement did not change, so a stroke
   * costs O(brush area) per dab instead of O(layer area).
   */
  applyRect(src: PixelBuffer, r: FieldRect): Uint8ClampedArray {
    const out = new Uint8ClampedArray(r.width * r.height * 4);
    const px = [0, 0, 0, 0];
    for (let y = 0; y < r.height; y++)
      for (let x = 0; x < r.width; x++) {
        const i = (y + r.y) * this.width + x + r.x;
        bilinearRGBA(src, x + r.x + this.dx[i], y + r.y + this.dy[i], px);
        const o = (y * r.width + x) * 4;
        out[o] = px[0]; out[o + 1] = px[1]; out[o + 2] = px[2]; out[o + 3] = px[3];
      }
    return out;
  }
  apply(src: PixelBuffer): PixelBuffer {
    const out = new Uint8ClampedArray(src.data.length);
    const px = [0, 0, 0, 0];
    for (let y = 0; y < this.height; y++)
      for (let x = 0; x < this.width; x++) {
        const i = y * this.width + x;
        bilinearRGBA(src, x + this.dx[i], y + this.dy[i], px);
        const o = i * 4;
        out[o] = px[0]; out[o + 1] = px[1]; out[o + 2] = px[2]; out[o + 3] = px[3];
      }
    return { ...src, data: out };
  }
}

/**
 * Mesh warp (FLT-06): the source rectangle is divided into cols × rows cells;
 * `grid` gives the destination of every grid point ((rows+1)·(cols+1), row by
 * row, in output pixel coordinates). Each cell is split into two triangles
 * and mapped affinely (piecewise-linear warp); every output pixel is
 * inverse-mapped and sampled bilinearly. Where folded cells overlap, the
 * later cell wins.
 */
export function meshWarp(src: PixelBuffer, grid: Vec2[], cols: number, rows: number, outW: number, outH: number): PixelBuffer {
  if (grid.length !== (cols + 1) * (rows + 1)) throw new Error('Mesh size mismatch');
  const out = new Uint8ClampedArray(outW * outH * 4);
  const px = [0, 0, 0, 0];
  const S = (i: number, j: number): Vec2 => ({ x: (src.width * i) / cols, y: (src.height * j) / rows });
  const D = (i: number, j: number): Vec2 => grid[j * (cols + 1) + i];
  const tri = (s0: Vec2, s1: Vec2, s2: Vec2, d0: Vec2, d1: Vec2, d2: Vec2) => {
    const den = (d1.y - d2.y) * (d0.x - d2.x) + (d2.x - d1.x) * (d0.y - d2.y);
    if (Math.abs(den) < 1e-12) return;
    const minX = Math.max(0, Math.floor(Math.min(d0.x, d1.x, d2.x))), maxX = Math.min(outW - 1, Math.ceil(Math.max(d0.x, d1.x, d2.x)));
    const minY = Math.max(0, Math.floor(Math.min(d0.y, d1.y, d2.y))), maxY = Math.min(outH - 1, Math.ceil(Math.max(d0.y, d1.y, d2.y)));
    const eps = -1e-7;
    for (let y = minY; y <= maxY; y++)
      for (let x = minX; x <= maxX; x++) {
        const qx = x + 0.5, qy = y + 0.5;
        const a = ((d1.y - d2.y) * (qx - d2.x) + (d2.x - d1.x) * (qy - d2.y)) / den;
        const b = ((d2.y - d0.y) * (qx - d2.x) + (d0.x - d2.x) * (qy - d2.y)) / den;
        const c = 1 - a - b;
        if (a < eps || b < eps || c < eps) continue;
        const sx = a * s0.x + b * s1.x + c * s2.x, sy = a * s0.y + b * s1.y + c * s2.y;
        bilinearRGBA(src, sx - 0.5, sy - 0.5, px);
        const o = (y * outW + x) * 4;
        out[o] = px[0];
        out[o + 1] = px[1];
        out[o + 2] = px[2];
        out[o + 3] = px[3];
      }
  };
  for (let j = 0; j < rows; j++)
    for (let i = 0; i < cols; i++) {
      tri(S(i, j), S(i + 1, j), S(i + 1, j + 1), D(i, j), D(i + 1, j), D(i + 1, j + 1));
      tri(S(i, j), S(i + 1, j + 1), S(i, j + 1), D(i, j), D(i + 1, j + 1), D(i, j + 1));
    }
  return { width: outW, height: outH, channels: 4, data: out };
}
