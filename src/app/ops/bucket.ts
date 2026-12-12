import type { EditorEngine } from '../engine';
import type { DocSession } from '../session';
import type { RGBA } from '../../core/document/types';
import type { Vec2 } from '../../core/geometry/vec';
import { apply } from '../../core/geometry/matrix';
import { magicWand } from '../../engine/raster/select';
import { clearSurface, fillSurface } from '../../engine/raster/brush';
import { canvasBounds, mergedPixels, paintTarget, selectionSampler, type PaintTarget } from './raster';

/** Paint Bucket / Magic Eraser options (shared, as the two tools are used alike). */
export interface FloodOptions {
  /** 0..255, the largest per-channel difference from the clicked pixel */
  tolerance: number;
  /** only the area connected to the clicked pixel (else every similar pixel) */
  contiguous: boolean;
  /** decide the area from what all visible layers show (else the target layer alone) */
  allLayers: boolean;
  antialias: boolean;
}

/**
 * The area a click at `world` floods, as a 0..1 sampler in the target's
 * surface pixels, limited by the pixel selection. Null when the click is
 * outside the layer (and, with All Layers, outside the canvas).
 */
function floodSampler(s: DocSession, t: PaintTarget, world: Vec2, o: FloodOptions): ((x: number, y: number) => number) | null {
  const sel = selectionSampler(s, t.surfaceToWorld);
  const aa = o.antialias;
  if (o.allLayers) {
    const r = canvasBounds(s.doc);
    const buf = mergedPixels(s, r);
    const sx = world.x - r.x, sy = world.y - r.y;
    if (sx < 0 || sy < 0 || sx >= buf.width || sy >= buf.height) return null;
    const mask = magicWand(buf, sx, sy, o.tolerance, o.contiguous, aa);
    return (x, y) => {
      const w = apply(t.surfaceToWorld, { x: x + 0.5, y: y + 0.5 });
      const bx = Math.floor(w.x - r.x), by = Math.floor(w.y - r.y);
      if (bx < 0 || by < 0 || bx >= buf.width || by >= buf.height) return 0;
      const m = mask[by * buf.width + bx] / 255;
      return m && sel ? m * sel(x, y) : m;
    };
  }
  const buf = t.surface.toBuffer();
  const p = apply(t.worldToSurface, world);
  if (p.x < 0 || p.y < 0 || p.x >= buf.width || p.y >= buf.height) return null;
  if (buf.channels !== 4) {
    // a layer mask: flood its grey values (the wand reads RGBA)
    const rgba = new Uint8ClampedArray(buf.width * buf.height * 4);
    for (let i = 0; i < buf.data.length; i++) rgba.set([buf.data[i], buf.data[i], buf.data[i], 255], i * 4);
    const mask = magicWand({ width: buf.width, height: buf.height, channels: 4, data: rgba }, p.x, p.y, o.tolerance, o.contiguous, aa);
    return (x, y) => (mask[y * buf.width + x] / 255) * (sel ? sel(x, y) : 1);
  }
  const mask = magicWand(buf, p.x, p.y, o.tolerance, o.contiguous, aa);
  return (x, y) => (mask[y * buf.width + x] / 255) * (sel ? sel(x, y) : 1);
}

/** Paint Bucket: fill the clicked area of the target layer (or its mask) with `color`; one undo step. */
export function paintBucket(engine: EditorEngine, world: Vec2, color: RGBA, o: FloodOptions): boolean {
  const s = engine.requireActive();
  const t = paintTarget(s);
  const area = floodSampler(s, t, world, o);
  if (!area) return false;
  s.begin('history.paintBucket');
  if (t.isMask) s.addEffect(clearSurface(t.surface, area, Math.round(0.299 * color.r + 0.587 * color.g + 0.114 * color.b)));
  else s.addEffect(fillSurface(t.surface, color, area));
  s.commit();
  return true;
}

/** Magic Eraser: make the clicked area of a pixel layer transparent; one undo step. */
export function magicErase(engine: EditorEngine, world: Vec2, o: FloodOptions): boolean {
  const s = engine.requireActive();
  const t = paintTarget(s);
  if (t.isMask) throw new Error('error.noPixelLayer');
  const area = floodSampler(s, t, world, o);
  if (!area) return false;
  s.begin('history.magicEraser');
  s.addEffect(clearSurface(t.surface, area));
  s.commit();
  return true;
}
