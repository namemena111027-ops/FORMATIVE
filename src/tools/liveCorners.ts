import type { ToolCtx, ToolPointer } from './types';
import type { DocSession } from '../app/session';
import type { ID, PathNode } from '../core/document/types';
import { type Mat, apply, invert, multiply } from '../core/geometry/matrix';
import type { Vec2 } from '../core/geometry/vec';
import { updateNode, worldMatrix } from '../core/document/tree';
import { clampRadii, rectCornerTypes, rectRadii, shapeToGeometry } from '../core/geometry/shapes';
import { liveRect, nextCornerType, withCorners, type RectShape } from '../app/ops/corners';
import { ACCENT, label } from './draw';

/**
 * Live corner widgets (Illustrator's Live Corners) on a selected live
 * rectangle, for the Selection tool: a small circle inside each corner, at
 * the centre of the corner's rounding (at least a few screen pixels in from
 * the corner). Dragging one sets the radius of all four corners; Alt-click
 * changes all four to the next corner type (round, inverted, chamfer). One
 * undo step each. Hidden when the rectangle is small on screen.
 */

const MIN_PX = 14;
const HIT_PX = 7;

interface Widgets {
  id: ID;
  shape: RectShape;
  /** local → screen */
  m: Mat;
  /** screen position of each corner's widget (top-left, top-right, bottom-right, bottom-left) */
  at: Vec2[];
}

/** the corner, and the direction into the rectangle along its diagonal ((±1, ±1)), in local coordinates */
function cornerFrame(sh: RectShape, i: number): { c: Vec2; d: Vec2 } {
  const C = [{ x: sh.x, y: sh.y }, { x: sh.x + sh.width, y: sh.y }, { x: sh.x + sh.width, y: sh.y + sh.height }, { x: sh.x, y: sh.y + sh.height }];
  const c = C[i];
  const o = C[(i + 2) % 4];
  return { c, d: { x: Math.sign(o.x - c.x), y: Math.sign(o.y - c.y) } };
}

export function cornerWidgets(ctx: ToolCtx, s: DocSession): Widgets | null {
  const ids = ctx.engine.editableSelection();
  if (ids.length !== 1 || s.selection.length !== 1) return null;
  const lr = liveRect(s.doc, ids[0]);
  if (!lr) return null;
  const sh = lr.shape;
  const m = multiply(s.viewMatrix(), worldMatrix(s.doc, lr.node.id));
  const scale = Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]));
  if (!(scale > 0) || Math.abs(sh.width) * scale < 4 * MIN_PX || Math.abs(sh.height) * scale < 4 * MIN_PX) return null;
  const r = clampRadii(Math.abs(sh.width), Math.abs(sh.height), rectRadii(sh));
  const at = [0, 1, 2, 3].map((i) => {
    const { c, d } = cornerFrame(sh, i);
    const off = Math.max(r[i], MIN_PX / scale);
    return apply(m, { x: c.x + d.x * off, y: c.y + d.y * off });
  });
  return { id: lr.node.id, shape: sh, m, at };
}

/** the corner whose widget is under the pointer, or -1 */
export function cornerWidgetAt(ctx: ToolCtx, s: DocSession, e: ToolPointer): number {
  const w = cornerWidgets(ctx, s);
  if (!w) return -1;
  let best = -1;
  let bd = HIT_PX;
  w.at.forEach((p, i) => {
    const d = Math.hypot(p.x - e.screen.x, p.y - e.screen.y);
    if (d <= bd) {
      bd = d;
      best = i;
    }
  });
  return best;
}

/** the radius a widget dragged to this world point gives: how far in along the corner's diagonal it is, in local units */
export function radiusAt(s: DocSession, id: ID, corner: number, world: Vec2): number {
  const lr = liveRect(s.doc, id);
  if (!lr) return 0;
  const inv = invert(worldMatrix(s.doc, id));
  if (!inv) return 0;
  const q = apply(inv, world);
  const { c, d } = cornerFrame(lr.shape, corner);
  const r = ((q.x - c.x) * d.x + (q.y - c.y) * d.y) / 2;
  const max = Math.min(Math.abs(lr.shape.width), Math.abs(lr.shape.height)) / 2;
  return Math.round(Math.max(0, Math.min(max, r)) * 100) / 100;
}

/** set all four radii during a drag (inside a transaction) */
export function dragRadius(s: DocSession, id: ID, r: number): void {
  s.update((doc) => {
    const lr = liveRect(doc, id);
    if (!lr) return doc;
    const next = withCorners(lr.shape, [r, r, r, r], rectCornerTypes(lr.shape));
    return updateNode<PathNode>(doc, id, { shape: next, geometry: shapeToGeometry(next) });
  });
}

/** Alt-click: all four corners take the type after the clicked corner's; one undo step */
export function cycleCornerType(s: DocSession, id: ID, corner: number): void {
  const lr = liveRect(s.doc, id);
  if (!lr) return;
  const t = nextCornerType(rectCornerTypes(lr.shape)[corner]);
  const next = withCorners(lr.shape, rectRadii(lr.shape), [t, t, t, t]);
  s.execute('history.cornerType', (doc) => updateNode<PathNode>(doc, id, { shape: next, geometry: shapeToGeometry(next) }));
}

export function drawCornerWidgets(ctx: ToolCtx, s: DocSession, g: CanvasRenderingContext2D, active = -1, hover = -1): void {
  const w = cornerWidgets(ctx, s);
  if (!w) return;
  g.save();
  w.at.forEach((p, i) => {
    g.beginPath();
    g.arc(p.x, p.y, 4, 0, Math.PI * 2);
    g.fillStyle = i === active || i === hover ? ACCENT : '#fff';
    g.strokeStyle = ACCENT;
    g.lineWidth = 1;
    g.fill();
    g.stroke();
    g.beginPath();
    g.arc(p.x, p.y, 1.5, 0, Math.PI * 2);
    g.fillStyle = i === active || i === hover ? '#fff' : ACCENT;
    g.fill();
  });
  g.restore();
  if (active >= 0) {
    const r = clampRadii(Math.abs(w.shape.width), Math.abs(w.shape.height), rectRadii(w.shape))[active];
    const p = w.at[active];
    label(g, `R ${Math.round(r * 100) / 100}`, { x: p.x + 10, y: p.y + 10 });
  }
}
