import type { DocSession } from '../app/session';
import type { Guide, ID } from '../core/document/types';
import type { Vec2 } from '../core/geometry/vec';
import { distanceToOutline } from '../core/geometry/path';
import { IDENTITY } from '../core/geometry/matrix';
import { pathGuideWorld } from '../app/ops/guides';
import { strokeGeometry } from './draw';

/** how close (screen px) the pointer must be to pick a guide */
export const GUIDE_HIT = 4;
export const GUIDE_COLOR = 'rgba(0,200,255,0.85)';
export const GUIDE_CHOSEN = '#0070d0';

/** The guide under a screen point (the last-made first), or null. */
export function guideAt(s: DocSession, screen: Vec2): Guide | null {
  const w = s.screenToWorld(screen);
  for (let i = s.doc.guides.length - 1; i >= 0; i--) {
    const g = s.doc.guides[i];
    if (g.axis === 'path') {
      if (distanceToOutline(pathGuideWorld(g), w) * s.viewport.zoom <= GUIDE_HIT) return g;
      continue;
    }
    const p = s.worldToScreen(g.axis === 'x' ? { x: g.position, y: w.y } : { x: w.x, y: g.position });
    if (Math.hypot(p.x - screen.x, p.y - screen.y) <= GUIDE_HIT) return g;
  }
  return null;
}

/** Draw the guides (screen space): ruler guides across the view, path guides as their outline; the chosen one darker and wider. */
export function drawGuides(g: CanvasRenderingContext2D, s: DocSession, width: number, height: number, chosen: ID | null, hover: ID | null = null): void {
  for (const gd of s.doc.guides) {
    const on = gd.id === chosen;
    const color = on || gd.id === hover ? GUIDE_CHOSEN : GUIDE_COLOR;
    if (gd.axis === 'path') {
      strokeGeometry(g, s, pathGuideWorld(gd), IDENTITY, color, on ? 2 : 1);
      continue;
    }
    g.save();
    g.strokeStyle = color;
    g.lineWidth = on ? 2 : 1;
    g.beginPath();
    // with the view rotated, a ruler guide is a slanted line: draw it through two far points
    const far = 1e6;
    const a = s.worldToScreen(gd.axis === 'x' ? { x: gd.position, y: -far } : { x: -far, y: gd.position });
    const b = s.worldToScreen(gd.axis === 'x' ? { x: gd.position, y: far } : { x: far, y: gd.position });
    if (s.viewport.rotation === 0 && gd.axis === 'x') {
      g.moveTo(Math.round(a.x) + 0.5, 0);
      g.lineTo(Math.round(a.x) + 0.5, height);
    } else if (s.viewport.rotation === 0) {
      g.moveTo(0, Math.round(a.y) + 0.5);
      g.lineTo(width, Math.round(a.y) + 0.5);
    } else {
      g.moveTo(a.x, a.y);
      g.lineTo(b.x, b.y);
    }
    g.stroke();
    g.restore();
  }
}
