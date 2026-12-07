/**
 * On-canvas gradient editing (Illustrator's gradient annotator, takeover
 * §9.3): the gradient of a path's first fill shown as a bar from its start
 * to its end, with its colour stops. Pure helpers here; the Gradient tool
 * does the dragging. Gradient coordinates are in the object's local space.
 */
import type { DocSession } from '../session';
import type { FormativeDocument, GradientStop, ID, Paint, PathNode, RGBA } from '../../core/document/types';
import type { Vec2 } from '../../core/geometry/vec';
import { type Mat } from '../../core/geometry/matrix';
import { isEffectivelyLocked, updateNode, worldMatrix } from '../../core/document/tree';
import { gradientColorAt, removeStopAt, splitAt } from '../../core/document/gradients';

export type GradientPaint = Extract<Paint, { type: 'linear' | 'radial' }>;

export const isGradient = (p: Paint | undefined): p is GradientPaint => !!p && (p.type === 'linear' || p.type === 'radial');

/** the one selected, editable path whose first fill is a gradient (null otherwise) */
export function gradientTarget(s: DocSession): { id: ID; paint: GradientPaint; m: Mat } | null {
  if (s.selection.length !== 1) return null;
  const n = s.doc.nodes[s.selection[0]];
  if (!n || n.type !== 'path' || !n.visible || isEffectivelyLocked(s.doc, n.id)) return null;
  const p = n.fills[0]?.paint;
  return isGradient(p) ? { id: n.id, paint: p, m: worldMatrix(s.doc, n.id) } : null;
}

/** start and end of the bar (local): linear from (x1, y1) to (x2, y2); radial from the centre to the radius along +x */
export function gradientEnds(p: GradientPaint): { a: Vec2; b: Vec2 } {
  return p.type === 'linear' ? { a: { x: p.x1, y: p.y1 }, b: { x: p.x2, y: p.y2 } } : { a: { x: p.cx, y: p.cy }, b: { x: p.cx + p.r, y: p.cy } };
}

/** the same gradient with a new start and end (radial: the focal point moves with the centre; the radius is the length) */
export function withEnds(p: GradientPaint, a: Vec2, b: Vec2): GradientPaint {
  if (p.type === 'linear') return { ...p, x1: a.x, y1: a.y, x2: b.x, y2: b.y };
  const dx = a.x - p.cx, dy = a.y - p.cy;
  return { ...p, cx: a.x, cy: a.y, fx: p.fx + dx, fy: p.fy + dy, r: Math.max(1e-3, Math.hypot(b.x - a.x, b.y - a.y)) };
}

const byOffset = (a: GradientStop, b: GradientStop) => a.offset - b.offset;
const clamp01 = (t: number) => Math.max(0, Math.min(1, t));

/** the gradient's colour at `t` (0–1), midpoints included */
export function colorAt(stops: GradientStop[], t: number): RGBA {
  const c = gradientColorAt(stops, t);
  return { r: Math.round(c.r), g: Math.round(c.g), b: Math.round(c.b), a: Math.round(c.a * 1000) / 1000 };
}

/** a new stop at `t` with the colour the gradient has there (so the look does not change, midpoints included) */
export function insertStop(stops: GradientStop[], t: number): { stops: GradientStop[]; index: number } {
  return splitAt(stops, t);
}

/** stop `index` moved to `t`; the stops stay in order, `index` is where the moved stop ends up */
export function moveStop(stops: GradientStop[], index: number, t: number): { stops: GradientStop[]; index: number } {
  const moved = { ...stops[index], offset: clamp01(t) };
  const out = stops.map((s, i) => (i === index ? moved : s)).sort(byOffset);
  return { stops: out, index: out.indexOf(moved) };
}

/** stop `index` removed; a gradient keeps at least two stops (null: not removed); the joined stretch blends straight */
export function removeStop(stops: GradientStop[], index: number): GradientStop[] | null {
  return removeStopAt(stops, index);
}

/** the document with node `id`'s first fill set to `paint` */
export function setFirstFill(doc: FormativeDocument, id: ID, paint: GradientPaint): FormativeDocument {
  return updateNode<PathNode>(doc, id, (n) => ({ fills: n.fills.map((f, i) => (i === 0 ? { ...f, paint } : f)) }));
}
