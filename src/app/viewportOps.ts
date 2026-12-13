import type { DocSession, Viewport } from './session';
import { BoundsBuilder } from '../core/geometry/rect';
import { worldBounds } from '../engine/render/bounds';

/** Viewport that fits the artboards (or all content) into the screen with a margin. */
export function fitView(s: DocSession, size: { width: number; height: number; coverRight?: number }, artboardOnly = true): Viewport {
  const b = new BoundsBuilder();
  for (const ab of s.doc.artboards) b.addRect(ab);
  if (!artboardOnly || b.empty) {
    const root = s.doc.nodes[s.doc.rootId];
    if (root.type === 'group') for (const c of root.children) b.addRect(worldBounds(s.doc, c, s.res.measurer));
  }
  return fitRectView(b.rect() ?? { x: 0, y: 0, width: 800, height: 600 }, size);
}

/**
 * Margins round a fitted rect, in screen pixels: the owner's design shows its A3 artboard at 59.12 % in a
 * 732 px tall canvas, 20 px below the document tabs and 7.9 px above the status hints (1191 × 0.5912 =
 * 704.1 px tall), with at least 16 px at the sides.
 */
export const FIT_MARGIN = { top: 20, bottom: 7.9, side: 16 };

/**
 * Viewport that shows the world rect `r` as large as fits within the margins, centred across. `coverRight`
 * is the width of anything drawn over the canvas's right edge (the design's vertical scroll bar lies on
 * the canvas): a rect fitted by its width keeps the side margin clear of it, one fitted by its height
 * stays centred across the whole canvas as in the design, unless that would put it under the cover.
 */
export function fitRectView(r: { x: number; y: number; width: number; height: number }, size: { width: number; height: number; coverRight?: number }): Viewport {
  const m = FIT_MARGIN;
  const cover = Math.max(0, size.coverRight ?? 0);
  const zoom = Math.max(0.01, Math.min(16, Math.min((size.width - cover - m.side * 2) / Math.max(1, r.width), (size.height - m.top - m.bottom) / Math.max(1, r.height))));
  return {
    zoom,
    rotation: 0,
    // whole screen pixels, so the artboard edges stay crisp at any window size
    panX: Math.min(Math.round(size.width / 2 - (r.x + r.width / 2) * zoom), Math.floor(size.width - cover - m.side - (r.x + r.width) * zoom)),
    panY: Math.round(m.top + (size.height - m.top - m.bottom) / 2 - (r.y + r.height / 2) * zoom),
  };
}
