/**
 * Vector selection by attribute and by area (takeover §4.1): the Magic Wand
 * tool for objects (Illustrator's, not the pixel one) and the Lasso tool for
 * anchor points. Both search inside groups and only pick visible, unlocked
 * objects in the current scope (the isolated group, or the whole document).
 */
import type { EditorEngine } from '../engine';
import type { DocSession } from '../session';
import type { FormativeDocument, ID, Paint, SceneNode } from '../../core/document/types';
import type { Vec2 } from '../../core/geometry/vec';
import { apply } from '../../core/geometry/matrix';
import { worldMatrix } from '../../core/document/tree';
import { paintKey, selectableObjects } from './selectSame';
import { isolationScope } from './isolation';
import { editableGeometry } from '../../tools/pathTools';

export type SelectMode = 'new' | 'add' | 'subtract';

/** Illustrator's Magic Wand panel: which attributes must match, each with its tolerance */
export interface VectorWandOptions {
  fillColor: boolean;
  /** 0–255 per RGB channel */
  fillTolerance: number;
  strokeColor: boolean;
  strokeTolerance: number;
  strokeWeight: boolean;
  /** px */
  weightTolerance: number;
  opacity: boolean;
  /** percent */
  opacityTolerance: number;
  blendMode: boolean;
}

/** Illustrator's defaults: fill colour on, tolerance 32 (colour), 5 (weight, opacity) */
export const DEFAULT_VECTOR_WAND: VectorWandOptions = {
  fillColor: true, fillTolerance: 32, strokeColor: false, strokeTolerance: 32, strokeWeight: false, weightTolerance: 5, opacity: false, opacityTolerance: 5, blendMode: false,
};

const NONE: Paint = { type: 'none' };

/** the fill an object shows (first enabled fill; text: its first run's colour); null for images, pixel layers and instances */
function fillOf(n: SceneNode): Paint | null {
  if (n.type === 'path') return n.fills.find((f) => f.enabled)?.paint ?? NONE;
  if (n.type === 'text') {
    const run = n.runs.find((r) => r.text.length) ?? n.runs[0];
    return run ? { type: 'solid', color: run.style.color } : null;
  }
  return null;
}
function strokeOf(n: SceneNode): { paint: Paint; width: number } | null {
  if (n.type !== 'path' && n.type !== 'text') return null;
  const s = n.type === 'path' ? n.strokes.find((x) => x.enabled && x.width > 0) : undefined;
  return s ? { paint: s.paint, width: s.width } : { paint: NONE, width: 0 };
}

/** solid colours match within the tolerance on every channel (alpha as 0–255 too); other paints must be the same */
function paintsMatch(a: Paint, b: Paint, tol: number): boolean {
  if (a.type === 'solid' && b.type === 'solid') {
    const c = a.color, d = b.color;
    return Math.abs(c.r - d.r) <= tol && Math.abs(c.g - d.g) <= tol && Math.abs(c.b - d.b) <= tol && Math.abs(c.a - d.a) * 255 <= tol;
  }
  return paintKey(a) === paintKey(b);
}

/**
 * Whether `n` matches the clicked object `ref` on every attribute that is on.
 * An attribute the object does not have (the fill of an image) never matches.
 */
export function wandMatches(ref: SceneNode, n: SceneNode, o: VectorWandOptions): boolean {
  if (o.fillColor) {
    const a = fillOf(ref), b = fillOf(n);
    if (!a || !b || !paintsMatch(a, b, o.fillTolerance)) return false;
  }
  if (o.strokeColor || o.strokeWeight) {
    const a = strokeOf(ref), b = strokeOf(n);
    if (!a || !b) return false;
    if (o.strokeColor && !paintsMatch(a.paint, b.paint, o.strokeTolerance)) return false;
    if (o.strokeWeight && Math.abs(a.width - b.width) > o.weightTolerance + 1e-9) return false;
  }
  if (o.opacity && Math.abs(ref.opacity - n.opacity) * 100 > o.opacityTolerance + 1e-9) return false;
  if (o.blendMode && ref.blendMode !== n.blendMode) return false;
  return true;
}

const combine = (cur: ID[], ids: ID[], mode: SelectMode): ID[] =>
  mode === 'new' ? ids : mode === 'add' ? [...cur, ...ids.filter((id) => !cur.includes(id))] : cur.filter((id) => !ids.includes(id));

/** the objects the vector tools can pick: visible and unlocked, inside groups, within the isolated group if any */
export function pickableObjects(s: DocSession): SceneNode[] {
  return selectableObjects(s.doc, isolationScope(s));
}

/**
 * Magic Wand: select every pickable object that matches object `id`
 * (Shift adds them to the selection, Alt takes them out). Returns the new selection.
 */
export function vectorWandSelect(engine: EditorEngine, id: ID, o: VectorWandOptions, mode: SelectMode = 'new'): ID[] {
  const s = engine.requireActive();
  const ref = s.doc.nodes[id];
  if (!ref) throw new Error('error.noObject');
  const ids = pickableObjects(s)
    .filter((n) => n.id === id || wandMatches(ref, n, o))
    .map((n) => n.id);
  const next = combine(s.selection, ids, mode);
  s.pathEdit = null;
  s.setSelection(next);
  return next;
}

/** even-odd point in polygon */
export function insidePolygon(p: Vec2, poly: Vec2[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

/** anchors of each pickable path (and path text baseline) inside the lasso, in world coordinates */
export function anchorsInLasso(doc: FormativeDocument, objects: SceneNode[], poly: Vec2[]): Array<{ id: ID; points: Array<{ sub: number; index: number }> }> {
  const out: Array<{ id: ID; points: Array<{ sub: number; index: number }> }> = [];
  if (poly.length < 3) return out;
  for (const n of objects) {
    const g = editableGeometry(n);
    if (!g) continue;
    const m = worldMatrix(doc, n.id);
    const points: Array<{ sub: number; index: number }> = [];
    g.subpaths.forEach((sp, si) => sp.points.forEach((p, i) => insidePolygon(apply(m, p), poly) && points.push({ sub: si, index: i })));
    if (points.length) out.push({ id: n.id, points });
  }
  return out;
}

/**
 * Lasso: the anchors inside the lasso. When they all belong to one path (and
 * the selection stays on that path), those anchors become selected for
 * Direct Selection editing; when several paths are caught, the paths are
 * selected as objects (anchor selection here is kept for one path at a time).
 * Shift adds, Alt takes away. Returns the selected objects.
 */
export function lassoSelect(engine: EditorEngine, poly: Vec2[], mode: SelectMode = 'new'): ID[] {
  const s = engine.requireActive();
  const hits = anchorsInLasso(s.doc, pickableObjects(s), poly);
  const key = (p: { sub: number; index: number }) => `${p.sub}:${p.index}`;
  const pe = s.pathEdit && s.selection.length === 1 && s.selection[0] === s.pathEdit.nodeId ? s.pathEdit : null;
  // anchor editing of the path that already has selected anchors
  if (pe && mode !== 'new' && hits.every((h) => h.id === pe.nodeId)) {
    const caught = new Set((hits[0]?.points ?? []).map(key));
    const prev = pe.points;
    const points = mode === 'add' ? [...prev, ...(hits[0]?.points ?? []).filter((p) => !prev.some((q) => key(q) === key(p)))] : prev.filter((p) => !caught.has(key(p)));
    s.pathEdit = { nodeId: pe.nodeId, points };
    s.touch();
    return s.selection;
  }
  const ids = hits.map((h) => h.id);
  const next = combine(mode === 'new' ? [] : s.selection, ids, mode);
  if (next.length === 1 && hits.length === 1 && hits[0].id === next[0]) {
    s.setSelection(next);
    s.pathEdit = { nodeId: next[0], points: hits[0].points };
    s.touch();
    return next;
  }
  s.pathEdit = null;
  s.setSelection(next);
  return next;
}
