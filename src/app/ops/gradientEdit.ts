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

/** the gradient's colour at `t` (0–1) */
export function colorAt(stops: GradientStop[], t: number): RGBA {
  const st = stops.slice().sort(byOffset);
  if (!st.length) return { r: 0, g: 0, b: 0, a: 1 };
  if (t <= st[0].offset) return { ...st[0].color };
  for (let i = 0; i < st.length - 1; i++) {
    const s0 = st[i], s1 = st[i + 1];
    if (t <= s1.offset) {
      const k = s1.offset - s0.offset > 1e-9 ? (t - s0.offset) / (s1.offset - s0.offset) : 0;
      const l = (x: number, y: number) => x + (y - x) * k;
      return { r: Math.round(l(s0.color.r, s1.color.r)), g: Math.round(l(s0.color.g, s1.color.g)), b: Math.round(l(s0.color.b, s1.color.b)), a: Math.round(l(s0.color.a, s1.color.a) * 1000) / 1000 };
    }
  }
  return { ...st[st.length - 1].color };
}

/** a new stop at `t` with the colour the gradient has there (so the look does not change) */
export function insertStop(stops: GradientStop[], t: number): { stops: GradientStop[]; index: number } {
  const stop = { offset: clamp01(t), color: colorAt(stops, t) };
  const out = [...stops, stop].sort(byOffset);
  return { stops: out, index: out.indexOf(stop) };
}

/** stop `index` moved to `t`; the stops stay in order, `index` is where the moved stop ends up */
export function moveStop(stops: GradientStop[], index: number, t: number): { stops: GradientStop[]; index: number } {
  const moved = { ...stops[index], offset: clamp01(t) };
  const out = stops.map((s, i) => (i === index ? moved : s)).sort(byOffset);
  return { stops: out, index: out.indexOf(moved) };
}

/** stop `index` removed; a gradient keeps at least two stops (null: not removed) */
export function removeStop(stops: GradientStop[], index: number): GradientStop[] | null {
  return stops.length > 2 && index >= 0 && index < stops.length ? stops.filter((_, i) => i !== index) : null;
}

/** the document with node `id`'s first fill set to `paint` */
export function setFirstFill(doc: FormativeDocument, id: ID, paint: GradientPaint): FormativeDocument {
  return updateNode<PathNode>(doc, id, (n) => ({ fills: n.fills.map((f, i) => (i === 0 ? { ...f, paint } : f)) }));
}
