import type { FormativeDocument } from '../../core/document/types';
import { apply, invert, translate, type Mat } from '../../core/geometry/matrix';
import type { Rect } from '../../core/geometry/rect';
import { createCanvas, ctx2d, type AnyCanvas } from './canvas';
import { renderScene, type RenderOptions } from './renderer';
import type { RenderResources } from './resources';

/**
 * View ▸ Pixel Preview (Illustrator's Alt+Ctrl+Y). The document is rendered
 * at one pixel per document pixel, on the pixel grid of the active artboard
 * (so the pixels are those of a PNG export of that artboard at 1×), then
 * shown enlarged without smoothing: what you see at 800% is the antialiasing
 * the exported image will have. Only the visible part is rendered; when that
 * would be larger than MAX_PIXELS (a very small zoom on a huge document) the
 * view renders normally, where single pixels cannot be seen anyway.
 */

export const MAX_PIXELS = 4096 * 4096;

/**
 * The document pixels covering a device canvas of w × h under `view`
 * (world → device), on the grid whose origin is (ox, oy); null when the view
 * cannot be inverted or the region is too large.
 */
export function pixelPreviewRegion(view: Mat, w: number, h: number, ox: number, oy: number): Rect | null {
  const inv = invert(view);
  if (!inv) return null;
  const pts = [apply(inv, { x: 0, y: 0 }), apply(inv, { x: w, y: 0 }), apply(inv, { x: 0, y: h }), apply(inv, { x: w, y: h })];
  const fx = ox - Math.floor(ox), fy = oy - Math.floor(oy);
  const x0 = Math.floor(Math.min(...pts.map((p) => p.x)) - fx) + fx;
  const y0 = Math.floor(Math.min(...pts.map((p) => p.y)) - fy) + fy;
  const x1 = Math.ceil(Math.max(...pts.map((p) => p.x)) - fx) + fx;
  const y1 = Math.ceil(Math.max(...pts.map((p) => p.y)) - fy) + fy;
  const r = { x: x0, y: y0, width: Math.round(x1 - x0), height: Math.round(y1 - y0) };
  if (r.width < 1 || r.height < 1 || r.width * r.height > MAX_PIXELS) return null;
  return r;
}

let cache: { key: string; canvas: AnyCanvas } | null = null;

/** the region rendered at 1×, as a PNG export would; reused while the document and region are unchanged */
export function renderPixelPreview(doc: FormativeDocument, res: RenderResources, region: Rect, key: string, opts: Pick<RenderOptions, 'rasterOverride' | 'dim'> = {}): AnyCanvas {
  const k = `${key}:${region.x}:${region.y}:${region.width}:${region.height}`;
  if (cache && cache.key === k) return cache.canvas;
  const canvas = cache && cache.canvas.width === region.width && cache.canvas.height === region.height ? cache.canvas : createCanvas(region.width, region.height);
  const g = ctx2d(canvas);
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.clearRect(0, 0, region.width, region.height);
  renderScene(g, doc, res, { view: translate(-region.x, -region.y), width: region.width, height: region.height, backgrounds: true, ...opts });
  // a live filter preview changes without a document change: not reused
  cache = { key: opts.rasterOverride?.size ? '' : k, canvas };
  return canvas;
}
