import type { EditorEngine } from '../engine';
import type { DocSession } from '../session';
import type { FormativeDocument, Guide, ID, PathGuide, PathNode } from '../../core/document/types';
import { insertNode, removeNodes, sortByRenderOrder, worldMatrix } from '../../core/document/tree';
import { createPath } from '../../core/document/factory';
import { transformGeometry, type PathGeometry } from '../../core/geometry/path';
import { multiply, translate } from '../../core/geometry/matrix';
import { newId } from '../../core/document/ids';

/**
 * Guides beyond the ruler guides (View ▸ Guides, takeover §14):
 * - Make Guides: selected paths become guides of the same shape; their
 *   geometry, world transform, name, fills and strokes are kept, so Release
 *   Guides gives the same paths back (gradients and stroke widths included)
 * - Release Guides: path guides become paths again (the chosen guide, or all
 *   of them); ruler guides stay guides (Clear Guides removes them)
 * - a guide can be chosen (click with the Selection tool), moved, nudged and
 *   deleted; Lock Guides stops that
 */

export const isPathGuide = (g: Guide): g is PathGuide => g.axis === 'path';

/** Guides can be chosen and moved when they are shown and not locked (View ▸ Guides). */
export function guidesEditable(engine: EditorEngine): boolean {
  return engine.state.view.guides && !engine.state.view.guidesLocked;
}

/** the chosen guide, if it still exists and guides can be edited (else the choice is forgotten) */
export function chosenGuide(engine: EditorEngine, s: DocSession): Guide | null {
  const g = s.selectedGuide ? s.doc.guides.find((x) => x.id === s.selectedGuide) ?? null : null;
  if (!g) s.selectedGuide = null;
  return g && guidesEditable(engine) ? g : null;
}

/** paths in the selection that can become guides */
export function guideablePaths(engine: EditorEngine): ID[] {
  const s = engine.active();
  if (!s) return [];
  return sortByRenderOrder(s.doc, engine.editableSelection()).filter((id) => s.doc.nodes[id]?.type === 'path');
}

export function makeGuides(engine: EditorEngine): number {
  const s = engine.requireActive();
  const ids = guideablePaths(engine);
  if (!ids.length) throw new Error('error.guidesNeedPaths');
  s.execute('history.makeGuides', (doc) => {
    const guides: Guide[] = ids.map((id) => {
      const n = doc.nodes[id] as PathNode;
      return { id: newId('g'), axis: 'path', geometry: n.geometry, transform: worldMatrix(doc, id), name: n.name, fills: n.fills, strokes: n.strokes, ...(n.appearance ? { appearance: n.appearance } : {}) };
    });
    return { ...removeNodes(doc, ids), guides: [...doc.guides, ...guides] };
  });
  s.setSelection([]);
  return ids.length;
}

export function releaseGuides(engine: EditorEngine): number {
  const s = engine.requireActive();
  const chosen = chosenGuide(engine, s);
  const which = (chosen ? [chosen] : s.doc.guides).filter(isPathGuide);
  if (!which.length) throw new Error('error.noPathGuides');
  const gone = new Set(which.map((g) => g.id));
  const created: ID[] = [];
  s.execute('history.releaseGuides', (doc) => {
    let d: FormativeDocument = { ...doc, guides: doc.guides.filter((g) => !gone.has(g.id)) };
    for (const g of which) {
      const p = { ...createPath(g.geometry, { name: g.name, fills: g.fills ?? [], strokes: g.strokes ?? [], transform: g.transform }), ...(g.appearance ? { appearance: g.appearance } : {}) };
      d = insertNode(d, p);
      created.push(p.id);
    }
    return d;
  });
  s.setSelection(created);
  return created.length;
}

export function deleteGuide(engine: EditorEngine, id: ID): void {
  const s = engine.requireActive();
  s.execute('history.deleteGuide', (doc) => ({ ...doc, guides: doc.guides.filter((g) => g.id !== id) }));
  if (s.selectedGuide === id) s.selectedGuide = null;
}

/** Arrow keys on a chosen guide: moves it (consecutive presses are one undo step). */
export function nudgeGuide(engine: EditorEngine, id: ID, dx: number, dy: number): void {
  const s = engine.requireActive();
  s.execute('history.moveGuide', (doc) => ({ ...doc, guides: doc.guides.map((g) => (g.id === id ? movedGuide(g, dx, dy) : g)) }), `nudge-guide:${id}`);
}

/** a guide moved by (dx, dy): a ruler guide only along its axis (rounded to whole units, as when it is dragged from a ruler) */
export function movedGuide(g: Guide, dx: number, dy: number): Guide {
  if (isPathGuide(g)) return { ...g, transform: multiply(translate(dx, dy), g.transform) };
  return { ...g, position: Math.round(g.position + (g.axis === 'x' ? dx : dy)) };
}

export function replaceGuide(doc: FormativeDocument, g: Guide): FormativeDocument {
  return { ...doc, guides: doc.guides.map((x) => (x.id === g.id ? g : x)) };
}

const worldCache = new WeakMap<PathGuide, PathGeometry>();
/** a path guide's outline in world coordinates */
export function pathGuideWorld(g: PathGuide): PathGeometry {
  let w = worldCache.get(g);
  if (!w) worldCache.set(g, (w = transformGeometry(g.geometry, g.transform)));
  return w;
}

/**
 * View ▸ Guides ▸ New Guides (Photoshop's New Guide and New Guide Layout):
 * one guide at a position, or a layout of guides on the active artboard —
 * margins, then columns and rows with gutters between them (Photoshop puts
 * guides on both sides of every gutter, and on the margins).
 */
export interface GuideLayout {
  /** 0–100 columns across the space inside the margins; 0: none */
  columns: number;
  columnGutter: number;
  rows: number;
  rowGutter: number;
  margin: { top: number; right: number; bottom: number; left: number };
}
export const DEFAULT_GUIDE_LAYOUT: GuideLayout = { columns: 8, columnGutter: 20, rows: 0, rowGutter: 20, margin: { top: 0, right: 0, bottom: 0, left: 0 } };

/** the edges of n bands with gutters g between them across [a, b] (deduplicated, in order) */
function bands(a: number, b: number, n: number, g: number): number[] {
  if (n <= 0) return [];
  const w = (b - a - (n - 1) * g) / n;
  if (!(w > 1e-9)) throw new Error('error.guideLayoutTooSmall');
  const out: number[] = [];
  for (let i = 0; i < n; i++) out.push(a + i * (w + g), a + i * (w + g) + w);
  return out;
}
const dedupe = (xs: number[]) => xs.filter((x, i) => xs.findIndex((y) => Math.abs(y - x) < 1e-6) === i).sort((p, q) => p - q);

/** the positions (document px) of the guides a layout puts on an artboard */
export function layoutGuidePositions(ab: { x: number; y: number; width: number; height: number }, l: GuideLayout): { x: number[]; y: number[] } {
  const n = [l.columns, l.rows, l.columnGutter, l.rowGutter, l.margin.top, l.margin.right, l.margin.bottom, l.margin.left];
  if (!n.every(Number.isFinite)) throw new Error('error.invalidNumber');
  if (!Number.isInteger(l.columns) || !Number.isInteger(l.rows) || l.columns < 0 || l.rows < 0 || l.columns > 100 || l.rows > 100) throw new Error('error.guideLayoutCount');
  if (n.slice(2).some((v) => v < 0)) throw new Error('error.guideLayoutNegative');
  const left = ab.x + l.margin.left, right = ab.x + ab.width - l.margin.right;
  const top = ab.y + l.margin.top, bottom = ab.y + ab.height - l.margin.bottom;
  if (!(right - left > 1e-9) || !(bottom - top > 1e-9)) throw new Error('error.guideLayoutTooSmall');
  const xs = [...(l.margin.left > 0 ? [left] : []), ...(l.margin.right > 0 ? [right] : []), ...bands(left, right, l.columns, l.columnGutter)];
  const ys = [...(l.margin.top > 0 ? [top] : []), ...(l.margin.bottom > 0 ? [bottom] : []), ...bands(top, bottom, l.rows, l.rowGutter)];
  return { x: dedupe(xs), y: dedupe(ys) };
}

/** add ruler guides in one undo step; `clear` removes the existing ruler guides first (path guides stay); returns how many were added */
export function addGuides(engine: EditorEngine, guides: Array<{ axis: 'x' | 'y'; position: number }>, clear = false): number {
  const s = engine.requireActive();
  if (!guides.every((g) => Number.isFinite(g.position))) throw new Error('error.invalidNumber');
  if (!guides.length && !clear) return 0;
  s.execute('history.newGuides', (doc) => {
    const kept = clear ? doc.guides.filter(isPathGuide) : doc.guides;
    // a guide already at the same place is not added twice
    const exists = (a: 'x' | 'y', p: number) => kept.some((g) => g.axis === a && Math.abs(g.position - p) < 1e-6);
    const fresh = guides.filter((g) => !exists(g.axis, g.position)).map((g) => ({ id: newId('g'), axis: g.axis, position: g.position }));
    return { ...doc, guides: [...kept, ...fresh] };
  });
  return guides.length;
}

/** View ▸ Grid Options: gridline spacing (document px) and subdivisions between gridlines; one undo step, saved with the document */
export function setGridOptions(engine: EditorEngine, size: number, subdivisions: number): void {
  const s = engine.requireActive();
  if (!Number.isFinite(size) || size < 0.01 || size > 100000) throw new Error('error.invalidNumber');
  if (!Number.isInteger(subdivisions) || subdivisions < 1 || subdivisions > 100) throw new Error('error.invalidNumber');
  if (s.doc.grid.size === size && s.doc.grid.subdivisions === subdivisions) return;
  s.execute('history.gridOptions', (doc) => ({ ...doc, grid: { size, subdivisions } }));
}

/** distance between the lines the pointer snaps to: the subdivisions, as in Illustrator and Photoshop */
export const gridStep = (grid: { size: number; subdivisions: number }): number => grid.size / Math.max(1, grid.subdivisions);
