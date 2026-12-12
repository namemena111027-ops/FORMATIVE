import type { DocSession, Viewport } from './session';
import { BoundsBuilder } from '../core/geometry/rect';
import { worldBounds } from '../engine/render/bounds';

/** Viewport that fits the artboards (or all content) into the screen with a margin. */
export function fitView(s: DocSession, size: { width: number; height: number }, artboardOnly = true): Viewport {
  const b = new BoundsBuilder();
  for (const ab of s.doc.artboards) b.addRect(ab);
  if (!artboardOnly || b.empty) {
    const root = s.doc.nodes[s.doc.rootId];
    if (root.type === 'group') for (const c of root.children) b.addRect(worldBounds(s.doc, c, s.res.measurer));
  }
  return fitRectView(b.rect() ?? { x: 0, y: 0, width: 800, height: 600 }, size);
}

/** Viewport that shows the world rect `r` as large as fits, centred, with a margin. */
export function fitRectView(r: { x: number; y: number; width: number; height: number }, size: { width: number; height: number }): Viewport {
  const margin = 48;
  const zoom = Math.max(0.01, Math.min(16, Math.min((size.width - margin * 2) / Math.max(1, r.width), (size.height - margin * 2) / Math.max(1, r.height))));
  return {
    zoom,
    rotation: 0,
    // whole screen pixels, so the artboard edges stay crisp at any window size
    panX: Math.round(size.width / 2 - (r.x + r.width / 2) * zoom),
    panY: Math.round(size.height / 2 - (r.y + r.height / 2) * zoom),
  };
}
