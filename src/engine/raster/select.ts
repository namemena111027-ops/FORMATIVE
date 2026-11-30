import type { PixelBuffer } from './surface';

/**
 * Magic wand: flood fill (contiguous) or global colour match from a seed pixel.
 * Tolerance 0..255 is the max per-channel difference (Photoshop-like).
 * Returns a mask of the buffer's size (255 selected).
 */
export function magicWand(buf: PixelBuffer, sx: number, sy: number, tolerance: number, contiguous = true, antialias = true): Uint8Array {
  const { width: w, height: h, data } = buf;
  const mask = new Uint8Array(w * h);
  sx = Math.floor(sx);
  sy = Math.floor(sy);
  if (sx < 0 || sy < 0 || sx >= w || sy >= h) return mask;
  const o = (sy * w + sx) * 4;
  const r0 = data[o], g0 = data[o + 1], b0 = data[o + 2], a0 = data[o + 3];
  const match = (i: number) => {
    const p = i * 4;
    return (
      Math.abs(data[p] - r0) <= tolerance && Math.abs(data[p + 1] - g0) <= tolerance &&
      Math.abs(data[p + 2] - b0) <= tolerance && Math.abs(data[p + 3] - a0) <= tolerance
    );
  };
  if (!contiguous) {
    for (let i = 0; i < w * h; i++) if (match(i)) mask[i] = 255;
  } else {
    // scanline flood fill
    const stack: number[] = [sx, sy];
    while (stack.length) {
      const y = stack.pop()!;
      let x = stack.pop()!;
      let i = y * w + x;
      while (x >= 0 && !mask[i] && match(i)) {
        x--;
        i--;
      }
      x++;
      i++;
      let up = false, down = false;
      while (x < w && !mask[i] && match(i)) {
        mask[i] = 255;
        if (y > 0) {
          const u = i - w;
          if (!mask[u] && match(u)) {
            if (!up) {
              stack.push(x, y - 1);
              up = true;
            }
          } else up = false;
        }
        if (y < h - 1) {
          const d = i + w;
          if (!mask[d] && match(d)) {
            if (!down) {
              stack.push(x, y + 1);
              down = true;
            }
          } else down = false;
        }
        x++;
        i++;
      }
    }
  }
  if (antialias) smoothEdges(mask, w, h);
  return mask;
}

/** Soften hard mask edges by averaging boundary pixels with their 3×3 neighbourhood. */
function smoothEdges(mask: Uint8Array, w: number, h: number): void {
  const src = mask.slice();
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      let sum = 0, n = 0, edge = false;
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx, yy = y + dy;
          if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
          const v = src[yy * w + xx];
          if (v !== src[i]) edge = true;
          sum += v;
          n++;
        }
      if (edge) mask[i] = Math.round(sum / n);
    }
}

/** Color Range: soft global selection by RGB distance with fuzziness 0..200. */
export function colorRange(buf: PixelBuffer, target: { r: number; g: number; b: number }, fuzziness: number): Uint8Array {
  const { data } = buf;
  const n = data.length / 4;
  const out = new Uint8Array(n);
  const f = Math.max(1, fuzziness);
  for (let i = 0; i < n; i++) {
    const p = i * 4;
    if (data[p + 3] === 0) continue;
    const d = Math.hypot(data[p] - target.r, data[p + 1] - target.g, data[p + 2] - target.b) / Math.sqrt(3);
    const v = d <= f / 2 ? 1 : d >= f ? 0 : 1 - (d - f / 2) / (f / 2);
    out[i] = Math.round(v * 255 * (data[p + 3] / 255));
  }
  return out;
}

/**
 * Quick Selection dab (RAS-14, colour-based — not a machine-learning model):
 * samples the colours under a circular brush, then grows a 4-connected region
 * from the brush through pixels close to that sample, limited to `reach`
 * pixels around the brush (default ≥ 512 px) to bound the cost of one dab.
 * A dab whose brush area is already fully selected does nothing.
 * Writes 255 into `out` (same size as `buf`) and returns the touched rect.
 */
export function quickSelectDab(
  buf: PixelBuffer,
  out: Uint8Array,
  cx: number,
  cy: number,
  radius: number,
  tolerance: number,
  reach = Math.max(radius * 4, 512),
): { x: number; y: number; width: number; height: number } | null {
  const { width: w, height: h, data } = buf;
  const r = Math.max(1, radius);
  // nothing new under the brush: the region it would grow is already selected
  let fresh = false;
  for (let y = Math.max(0, Math.floor(cy - r)); y <= Math.min(h - 1, Math.ceil(cy + r)) && !fresh; y++)
    for (let x = Math.max(0, Math.floor(cx - r)); x <= Math.min(w - 1, Math.ceil(cx + r)); x++)
      if ((x + 0.5 - cx) ** 2 + (y + 0.5 - cy) ** 2 <= r * r && out[y * w + x] !== 255) {
        fresh = true;
        break;
      }
  if (!fresh) return null;
  const x0 = Math.max(0, Math.floor(cx - reach)), y0 = Math.max(0, Math.floor(cy - reach));
  const x1 = Math.min(w - 1, Math.ceil(cx + reach)), y1 = Math.min(h - 1, Math.ceil(cy + reach));
  if (x0 > x1 || y0 > y1) return null;
  // colour model of the brush area: mean and spread per channel
  let n = 0;
  const sum = [0, 0, 0, 0], sq = [0, 0, 0, 0];
  for (let y = Math.max(0, Math.floor(cy - r)); y <= Math.min(h - 1, Math.ceil(cy + r)); y++)
    for (let x = Math.max(0, Math.floor(cx - r)); x <= Math.min(w - 1, Math.ceil(cx + r)); x++) {
      if ((x + 0.5 - cx) ** 2 + (y + 0.5 - cy) ** 2 > r * r) continue;
      const p = (y * w + x) * 4;
      for (let c = 0; c < 4; c++) {
        sum[c] += data[p + c];
        sq[c] += data[p + c] * data[p + c];
      }
      n++;
    }
  if (!n) return null;
  const mean = sum.map((s) => s / n);
  // the brush may straddle an edge: tolerate the spread actually present under it, up to a limit
  const spread = sq.map((s, c) => Math.min(48, Math.sqrt(Math.max(0, s / n - mean[c] * mean[c]))));
  const lim = spread.map((sd) => tolerance + sd);
  const match = (i: number) => {
    const p = i * 4;
    return Math.abs(data[p] - mean[0]) <= lim[0] && Math.abs(data[p + 1] - mean[1]) <= lim[1] && Math.abs(data[p + 2] - mean[2]) <= lim[2] && Math.abs(data[p + 3] - mean[3]) <= lim[3];
  };
  const seen = new Uint8Array((x1 - x0 + 1) * (y1 - y0 + 1));
  const ww = x1 - x0 + 1;
  const stack: number[] = [];
  for (let y = Math.max(y0, Math.floor(cy - r)); y <= Math.min(y1, Math.ceil(cy + r)); y++)
    for (let x = Math.max(x0, Math.floor(cx - r)); x <= Math.min(x1, Math.ceil(cx + r)); x++)
      if ((x + 0.5 - cx) ** 2 + (y + 0.5 - cy) ** 2 <= r * r && match(y * w + x)) stack.push(x, y);
  while (stack.length) {
    const y = stack.pop()!, x = stack.pop()!;
    const k = (y - y0) * ww + (x - x0);
    if (seen[k]) continue;
    seen[k] = 1;
    const i = y * w + x;
    if (!match(i)) continue;
    out[i] = 255;
    if (x > x0) stack.push(x - 1, y);
    if (x < x1) stack.push(x + 1, y);
    if (y > y0) stack.push(x, y - 1);
    if (y < y1) stack.push(x, y + 1);
  }
  return { x: x0, y: y0, width: ww, height: y1 - y0 + 1 };
}
