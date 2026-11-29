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
