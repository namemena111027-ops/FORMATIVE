import type { Effect } from '../../core/document/types';
import { applyAdjustment } from '../filters/adjustments';
import { addNoise, gaussianBlur, motionBlur, unsharpMask } from '../filters/filters';
import type { PixelBuffer } from '../raster/surface';
import { applyLayerStyles } from './layerStyles';

/**
 * Non-destructive effect chain (§46): always recomputed from the node's
 * unmodified source pixels, never from a previous effect result. `scale` is
 * device px per document px so preview and export match at any zoom.
 */
export function applyEffectChain(src: PixelBuffer, effects: Effect[], scale: number, fillOpacity = 1): PixelBuffer {
  let cur = src;
  const under: PixelBuffer[] = [];
  for (const e of effects) {
    if (!e.enabled) continue;
    switch (e.type) {
      case 'gaussianBlur':
        cur = gaussianBlur(cur, e.radius * scale, 'transparent');
        break;
      case 'feather':
        cur = feather(cur, e.radius * scale);
        break;
      case 'motionBlur':
        cur = motionBlur(cur, e.angle, e.distance * scale, 'transparent');
        break;
      case 'noise':
        cur = addNoise(cur, e.amount, { monochrome: e.monochrome, seed: e.seed });
        break;
      case 'unsharpMask':
        cur = unsharpMask(cur, e.amount, e.radius * scale, e.threshold);
        break;
      case 'adjustment': {
        const d = cur.data.slice();
        applyAdjustment(d, e.adjustment);
        cur = { ...cur, data: d };
        break;
      }
      case 'dropShadow':
      case 'outerGlow': {
        const dx = e.type === 'dropShadow' ? Math.round(e.dx * scale) : 0;
        const dy = e.type === 'dropShadow' ? Math.round(e.dy * scale) : 0;
        const sh = new Uint8ClampedArray(cur.data.length);
        const { width: w, height: h } = cur;
        for (let y = 0; y < h; y++)
          for (let x = 0; x < w; x++) {
            const sx = x - dx, sy = y - dy;
            if (sx < 0 || sy < 0 || sx >= w || sy >= h) continue;
            const a = cur.data[(sy * w + sx) * 4 + 3];
            if (!a) continue;
            const o = (y * w + x) * 4;
            sh[o] = e.color.r;
            sh[o + 1] = e.color.g;
            sh[o + 2] = e.color.b;
            sh[o + 3] = a * e.opacity * e.color.a;
          }
        under.push(gaussianBlur({ width: w, height: h, channels: 4, data: sh }, e.blur * scale, 'transparent'));
        break;
      }
    }
  }
  // layer styles (inner shadow, bevel, overlays, stroke…) work on the result of the pixel effects
  cur = applyLayerStyles(cur, effects, scale, fillOpacity);
  if (!under.length) return cur;
  // composite shadows/glows beneath the content (source-over, straight alpha)
  const out = new Uint8ClampedArray(cur.data.length);
  for (const u of under) overInto(out, u.data);
  overInto(out, cur.data);
  return { ...cur, data: out };
}

/**
 * Feather (Illustrator: Effect ▸ Stylize ▸ Feather): the alpha fades from 0
 * at the outline to full `radius` px inside; colours do not change. The
 * coverage is blurred (σ = radius / 2.5, so it is 0.5 on the outline and
 * ≈ 0.99 at `radius` inside) and remapped from 0.5–1 to 0–1.
 */
export function feather(src: PixelBuffer, radius: number): PixelBuffer {
  if (radius <= 0.01) return src;
  const { width: w, height: h } = src;
  const n = w * h;
  const cov = new Uint8ClampedArray(n * 4);
  for (let i = 0; i < n; i++) {
    cov[i * 4] = cov[i * 4 + 1] = cov[i * 4 + 2] = 255;
    cov[i * 4 + 3] = src.data[i * 4 + 3];
  }
  const b = gaussianBlur({ width: w, height: h, channels: 4, data: cov }, radius / 2.5, 'transparent').data;
  const out = src.data.slice();
  for (let i = 0; i < n; i++) out[i * 4 + 3] = src.data[i * 4 + 3] * Math.max(0, Math.min(1, (b[i * 4 + 3] / 255) * 2 - 1));
  return { ...src, data: out };
}

function overInto(dst: Uint8ClampedArray, src: Uint8ClampedArray): void {
  for (let i = 0; i < dst.length; i += 4) {
    const as = src[i + 3] / 255;
    if (as <= 0) continue;
    const ab = dst[i + 3] / 255;
    const ao = as + ab * (1 - as);
    dst[i] = (src[i] * as + dst[i] * ab * (1 - as)) / ao;
    dst[i + 1] = (src[i + 1] * as + dst[i + 1] * ab * (1 - as)) / ao;
    dst[i + 2] = (src[i + 2] * as + dst[i + 2] * ab * (1 - as)) / ao;
    dst[i + 3] = ao * 255;
  }
}
