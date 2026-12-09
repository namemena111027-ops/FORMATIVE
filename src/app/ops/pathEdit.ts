import type { EditorEngine } from '../engine';
import type { DocSession } from '../session';
import type { FormativeDocument, ID, PathNode } from '../../core/document/types';
import type { Vec2 } from '../../core/geometry/vec';
import { apply, invert } from '../../core/geometry/matrix';
import { transformGeometry, type PathGeometry, type SubPath } from '../../core/geometry/path';
import { pencilEdit, type PencilEditResult, type PencilTarget } from '../../core/geometry/pencilEdit';
import { MAX_GAP_REACHES, joinAlongStroke, type JoinInput, type JoinResult } from '../../core/geometry/join';
import { erasePath, nearPolyline } from '../../core/geometry/erase';
import { smoothGeometry } from '../../core/geometry/smooth';
import { knifePieces } from '../../core/geometry/knife';
import { cloneSubtrees, descendants, insertNode, isEffectivelyLocked, isEffectivelyVisible, removeNodes, sortByRenderOrder, updateNode, worldMatrix } from '../../core/document/tree';
import { worldBounds } from '../../engine/render/bounds';
import { rectsIntersect } from '../../core/geometry/rect';
import { isolationScope } from './isolation';

/**
 * Path Eraser, Smooth, Knife and Join tool (takeover §5.7–5.9) and the Pencil's Edit selected paths (§5.3): edits along a stroke the
 * user drags, given in world space. Each runs as one undo step. Live shapes
 * that are edited become plain paths.
 */

interface Local {
  line: Vec2[];
  /** world → local length factor (1 / scale of the object) */
  k: number;
}
function toLocal(doc: FormativeDocument, id: ID, line: ReadonlyArray<Vec2>): Local | null {
  const W = worldMatrix(doc, id);
  const inv = invert(W);
  if (!inv) return null;
  const scale = Math.sqrt(Math.abs(W[0] * W[3] - W[1] * W[2])) || 1;
  return { line: line.map((p) => apply(inv, p)), k: 1 / scale };
}

const selectedPaths = (engine: EditorEngine, s: DocSession) => engine.editableSelection().filter((id) => s.doc.nodes[id]?.type === 'path');
const unchanged = (a: PathGeometry, b: PathGeometry) => a === b || (a.subpaths.length === b.subpaths.length && a.subpaths.every((sp, i) => sp === b.subpaths[i]));

/**
 * Replace each node's geometry by its pieces: none → the object is deleted;
 * one → the same object; more → copies of the object (same paint and effects)
 * stacked just above it. Returns the ids of every resulting object.
 */
function applyPieces(s: DocSession, label: string, edits: Array<{ id: ID; pieces: PathGeometry[] }>): ID[] {
  const out: ID[] = [];
  s.execute(label, (doc) => {
    let d = doc;
    for (const { id, pieces } of edits) {
      if (!pieces.length) {
        d = removeNodes(d, [id]);
        continue;
      }
      d = updateNode<PathNode>(d, id, { geometry: pieces[0], shape: null });
      out.push(id);
      const parent = d.nodes[id].parent!;
      let at = (d.nodes[parent] as { children: ID[] }).children.indexOf(id) + 1;
      for (const g of pieces.slice(1)) {
        const copy = cloneSubtrees(d, [id]).roots[0][0] as PathNode;
        copy.geometry = g;
        copy.shape = null;
        d = insertNode(d, copy, parent, at++);
        out.push(copy.id);
      }
    }
    return d;
  });
  s.setSelection(out);
  return out;
}

/** Path Eraser: remove the parts of the selected paths within `r` (world units) of the stroke. */
export function erasePathsAlong(engine: EditorEngine, line: ReadonlyArray<Vec2>, r: number): ID[] {
  const s = engine.requireActive();
  const ids = selectedPaths(engine, s);
  if (!ids.length) throw new Error('error.selectPath');
  const edits: Array<{ id: ID; pieces: PathGeometry[] }> = [];
  for (const id of ids) {
    const n = s.doc.nodes[id] as PathNode;
    const L = toLocal(s.doc, id, line);
    if (!L) continue;
    // sample about every half screen pixel
    const g = erasePath(n.geometry, nearPolyline(L.line, r * L.k), { step: Math.max(1e-3, (0.5 * L.k) / s.viewport.zoom) });
    if (unchanged(g, n.geometry)) continue;
    // one sub-path → each remaining piece becomes its own object (like the Scissors); a compound path stays one object
    const pieces = n.geometry.subpaths.length === 1 ? g.subpaths.map((sp) => ({ ...g, subpaths: [sp] })) : g.subpaths.length ? [g] : [];
    edits.push({ id, pieces });
  }
  if (!edits.length) return [];
  return applyPieces(s, 'history.pathErase', edits);
}

/** Smooth: refit the stretch of the selected paths within `r` of the stroke, within `maxError` (world units). */
export function smoothPathsAlong(engine: EditorEngine, line: ReadonlyArray<Vec2>, r: number, maxError: number): ID[] {
  const s = engine.requireActive();
  const ids = selectedPaths(engine, s);
  if (!ids.length) throw new Error('error.selectPath');
  const edits: Array<{ id: ID; pieces: PathGeometry[] }> = [];
  for (const id of ids) {
    const n = s.doc.nodes[id] as PathNode;
    const L = toLocal(s.doc, id, line);
    if (!L) continue;
    const g = smoothGeometry(n.geometry, nearPolyline(L.line, r * L.k), maxError * L.k);
    if (!unchanged(g, n.geometry)) edits.push({ id, pieces: [g] });
  }
  if (!edits.length) return [];
  return applyPieces(s, 'history.smooth', edits);
}

/**
 * Knife: cut filled shapes along the line. With a selection, the selected
 * closed paths; without one, every visible, unlocked closed path the line
 * crosses (inside the isolated group in isolation mode).
 */
export function knifeAlong(engine: EditorEngine, line: ReadonlyArray<Vec2>): ID[] {
  const s = engine.requireActive();
  if (line.length < 2) return [];
  let ids = selectedPaths(engine, s);
  if (!ids.length) {
    const xs = line.map((p) => p.x), ys = line.map((p) => p.y);
    const box = { x: Math.min(...xs), y: Math.min(...ys), width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) };
    ids = descendants(s.doc, isolationScope(s)).filter((id) => {
      const n = s.doc.nodes[id];
      if (n?.type !== 'path' || !isEffectivelyVisible(s.doc, id) || isEffectivelyLocked(s.doc, id)) return false;
      const b = worldBounds(s.doc, id, s.res.measurer, false);
      return !!b && rectsIntersect(b, box);
    });
  }
  const edits: Array<{ id: ID; pieces: PathGeometry[] }> = [];
  for (const id of ids) {
    const n = s.doc.nodes[id] as PathNode;
    const L = toLocal(s.doc, id, line);
    if (!L) continue;
    const pieces = knifePieces(n.geometry, L.line, 0.01 * L.k);
    if (pieces) edits.push({ id, pieces });
  }
  if (!edits.length) return [];
  return applyPieces(s, 'history.knife', edits);
}

/** the paths a stroke tool works on: the selected ones, or (nothing selected) every visible, unlocked one near the stroke */
function pathsNear(engine: EditorEngine, s: DocSession, line: ReadonlyArray<Vec2>, pad: number): ID[] {
  const sel = selectedPaths(engine, s);
  if (sel.length) return sel;
  const xs = line.map((p) => p.x), ys = line.map((p) => p.y);
  const box = { x: Math.min(...xs) - pad, y: Math.min(...ys) - pad, width: Math.max(...xs) - Math.min(...xs) + 2 * pad, height: Math.max(...ys) - Math.min(...ys) + 2 * pad };
  return descendants(s.doc, isolationScope(s)).filter((id) => {
    const n = s.doc.nodes[id];
    if (n?.type !== 'path' || !isEffectivelyVisible(s.doc, id) || isEffectivelyLocked(s.doc, id)) return false;
    const b = worldBounds(s.doc, id, s.res.measurer, false);
    return !!b && rectsIntersect(b, box);
  });
}

/**
 * Join tool: join open paths along a scrubbed stroke (world space) — trim
 * overhangs and join at the crossing, or bridge a gap between two ends (see
 * core/geometry/join). `tol` (world units): the reach — how near the stroke
 * an end must be (a gap the stroke crosses may be six reaches long). The
 * selected paths, or with nothing selected every path near the stroke.
 * Two objects joined become the upper one (its paint and effects);
 * the other is deleted, unless it is a compound path with more sub-paths.
 * One undo step; null when there was nothing to join.
 */
export function joinAlong(engine: EditorEngine, line: ReadonlyArray<Vec2>, tol: number): JoinResult | null {
  const s = engine.requireActive();
  if (!line.length) return null;
  const inputs: JoinInput[] = [];
  for (const id of pathsNear(engine, s, line, tol * MAX_GAP_REACHES)) {
    const n = s.doc.nodes[id] as PathNode;
    const g = transformGeometry(n.geometry, worldMatrix(s.doc, id));
    g.subpaths.forEach((sp, k) => {
      if (!sp.closed && sp.points.length >= 2) inputs.push({ key: `${id}#${k}`, sp });
    });
  }
  const r = joinAlongStroke(inputs, line, tol, Math.max(1e-4, (0.02 / s.viewport.zoom)));
  if (!r) return null;
  const A = splitKey(r.a), B = splitKey(r.b);
  const target = A.id === B.id ? A.id : sortByRenderOrder(s.doc, [A.id, B.id])[1];
  const other = target === A.id ? B : A;
  const mine = target === A.id ? A : B;
  replaceSubPath(s, 'history.join', mine, r.sub, other);
  return r;
}

const splitKey = (key: string) => {
  const i = key.lastIndexOf('#');
  return { id: key.slice(0, i), k: Number(key.slice(i + 1)) };
};

/**
 * One undo step: sub-path `mine.k` of `mine.id` becomes `sub` (world space);
 * `other` (a sub-path now part of it) is removed — its object is deleted when
 * nothing else is left of it. The edited object is selected.
 */
function replaceSubPath(s: DocSession, label: string, mine: { id: ID; k: number }, sub: SubPath, other?: { id: ID; k: number }): void {
  const target = mine.id;
  s.execute(label, (doc) => {
    const tn = doc.nodes[target] as PathNode;
    const inv = invert(worldMatrix(doc, target));
    if (!inv) return doc;
    const joined = transformGeometry({ subpaths: [sub], fillRule: tn.geometry.fillRule }, inv).subpaths[0];
    const drop = new Set<number>(other && other.id === target ? [other.k] : []);
    const subpaths = tn.geometry.subpaths.flatMap((sp, k) => (k === mine.k ? [joined] : drop.has(k) ? [] : [sp]));
    let d = updateNode<PathNode>(doc, target, { geometry: { ...tn.geometry, subpaths }, shape: null });
    if (other && other.id !== target) {
      const on = d.nodes[other.id] as PathNode;
      const rest = on.geometry.subpaths.filter((_, k) => k !== other.k);
      d = rest.length ? updateNode<PathNode>(d, other.id, { geometry: { ...on.geometry, subpaths: rest }, shape: null }) : removeNodes(d, [other.id]);
    }
    return d;
  });
  s.setSelection([target]);
}

/**
 * Pencil ▸ Edit selected paths: apply a pencil stroke (fitted, world space)
 * to the selected paths — extend, close, join or redraw (see
 * core/geometry/pencilEdit). `reach` in world units. One undo step; null
 * when the stroke does not start near a selected path (the pencil then
 * draws a new one). Joining two objects keeps the one the stroke started
 * from; the other is deleted unless it has more sub-paths.
 */
export function pencilEditSelected(engine: EditorEngine, S: SubPath, reach: number): PencilEditResult | null {
  const s = engine.requireActive();
  const targets: PencilTarget[] = [];
  for (const id of selectedPaths(engine, s)) {
    const n = s.doc.nodes[id] as PathNode;
    const g = transformGeometry(n.geometry, worldMatrix(s.doc, id));
    g.subpaths.forEach((sp, k) => {
      if (sp.points.length >= 2) targets.push({ key: `${id}#${k}`, sp });
    });
  }
  const r = pencilEdit(targets, S, reach);
  if (!r) return null;
  replaceSubPath(s, 'history.pencil', splitKey(r.key), r.sub, r.joined ? splitKey(r.joined) : undefined);
  return r;
}
