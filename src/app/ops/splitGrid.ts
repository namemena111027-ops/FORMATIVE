import type { EditorEngine } from '../engine';
import type { FormativeDocument, ID, PathNode, SceneNode } from '../../core/document/types';
import type { Rect } from '../../core/geometry/rect';
import { createShape } from '../../core/document/factory';
import { newId } from '../../core/document/ids';
import { insertNode, removeNodes, worldMatrix } from '../../core/document/tree';
import { IDENTITY, type Mat, invert } from '../../core/geometry/matrix';
import { selectionBounds } from '../../tools/common';

/**
 * Object ▸ Path ▸ Split Into Grid: each selected path is replaced by rows ×
 * columns of rectangles that keep its paint, laid out from its top-left
 * corner. A track's size, gutter and total are tied together:
 * total = number × size + (number − 1) × gutter. "Add Guides" also adds a
 * guide along every cell edge. One undo step; the rectangles are selected.
 */

export interface GridTrack {
  /** number of rows (or columns), 1–200 */
  count: number;
  /** one cell's height (or width), document px */
  size: number;
  /** space between cells, document px (≥ 0) */
  gutter: number;
}
export interface SplitGridOptions {
  rows: GridTrack;
  cols: GridTrack;
  addGuides: boolean;
}

export const MAX_GRID_TRACKS = 200;

/** total = n·size + (n − 1)·gutter */
export const trackTotal = (t: GridTrack): number => t.count * t.size + (t.count - 1) * t.gutter;
/** the cell size that fills `total` with `count` cells and `gutter` between them (may be ≤ 0: invalid) */
export const sizeForTotal = (total: number, count: number, gutter: number): number => (total - (count - 1) * gutter) / count;

/** a track that splits `total` evenly into `count` cells */
export function fitTrack(total: number, count: number, gutter: number): GridTrack {
  return { count, gutter, size: sizeForTotal(total, count, gutter) };
}

/** why the options cannot be used (an i18n key), or null */
export function gridError(o: SplitGridOptions): string | null {
  for (const t of [o.rows, o.cols]) {
    if (!Number.isInteger(t.count) || t.count < 1 || t.count > MAX_GRID_TRACKS) return 'splitGrid.errorCount';
    if (!(t.gutter >= 0) || !Number.isFinite(t.gutter)) return 'splitGrid.errorGutter';
    if (!(t.size > 0) || !Number.isFinite(t.size)) return 'splitGrid.errorSize';
  }
  return null;
}

/** the cells, row by row from the top-left corner (x, y) */
export function gridCells(x: number, y: number, o: Pick<SplitGridOptions, 'rows' | 'cols'>): Rect[] {
  const out: Rect[] = [];
  for (let r = 0; r < o.rows.count; r++) {
    for (let c = 0; c < o.cols.count; c++) {
      out.push({ x: x + c * (o.cols.size + o.cols.gutter), y: y + r * (o.rows.size + o.rows.gutter), width: o.cols.size, height: o.rows.size });
    }
  }
  return out;
}

/** guide positions along every cell edge (vertical lines at x, horizontal at y), without repeats */
export function gridGuides(cells: Rect[]): Array<{ axis: 'x' | 'y'; position: number }> {
  const xs = new Set<number>();
  const ys = new Set<number>();
  const r6 = (v: number) => Math.round(v * 1e6) / 1e6;
  for (const c of cells) {
    xs.add(r6(c.x)).add(r6(c.x + c.width));
    ys.add(r6(c.y)).add(r6(c.y + c.height));
  }
  return [...[...xs].sort((a, b) => a - b).map((position) => ({ axis: 'x' as const, position })), ...[...ys].sort((a, b) => a - b).map((position) => ({ axis: 'y' as const, position }))];
}

/** a path to split and its bounds (measured before any change) */
export interface SplitTarget {
  node: PathNode;
  bounds: Rect;
}

/** the paths Split Into Grid works on (the editable selection's paths) with their bounds */
export function splitGridTargets(engine: EditorEngine): SplitTarget[] {
  const s = engine.active();
  if (!s) return [];
  const out: SplitTarget[] = [];
  for (const id of engine.editableSelection()) {
    const n = s.doc.nodes[id];
    if (!n || n.type !== 'path') continue;
    const b = selectionBounds(s, [id]);
    if (b && b.width > 0 && b.height > 0) out.push({ node: n, bounds: b });
  }
  return out;
}

/** the options a target is split with: as given for a single path; with several, each fills its own bounds */
function optionsFor(t: SplitTarget, o: SplitGridOptions, many: boolean): Pick<SplitGridOptions, 'rows' | 'cols'> {
  return many ? { rows: fitTrack(t.bounds.height, o.rows.count, o.rows.gutter), cols: fitTrack(t.bounds.width, o.cols.count, o.cols.gutter) } : o;
}

/**
 * The document with each target replaced by its grid of rectangles (and the
 * guides, when asked), plus the new rectangles' ids. Pure: used both for the
 * dialog's preview and for the change itself.
 */
export function splitDoc(doc: FormativeDocument, targets: SplitTarget[], o: SplitGridOptions): { doc: FormativeDocument; ids: ID[] } {
  const err = gridError(o);
  if (err) throw new Error(err);
  if (!targets.length) throw new Error('splitGrid.errorNothing');
  const many = targets.length > 1;
  const plans: Array<{ id: ID; cells: SceneNode[]; parent: ID; index: number }> = [];
  const allCells: Rect[] = [];
  for (const t of targets) {
    const node = doc.nodes[t.node.id] as PathNode | undefined;
    if (!node) continue;
    const opts = optionsFor(t, o, many);
    if (gridError({ ...opts, addGuides: false })) throw new Error('splitGrid.errorSize');
    const cells = gridCells(t.bounds.x, t.bounds.y, opts);
    allCells.push(...cells);
    const parent = node.parent ?? doc.rootId;
    // the cells are in world coordinates: undo the parent's transform
    const [a0, b0, c0, d0, e0, f0] = invert(worldMatrix(doc, parent)) ?? IDENTITY;
    const pinv: Mat = [a0 + 0, b0 + 0, c0 + 0, d0 + 0, e0 + 0, f0 + 0];
    const siblings = (doc.nodes[parent] as { children?: ID[] }).children ?? [];
    const made = cells.map((c) => {
      const rect = createShape({ kind: 'rect', x: c.x, y: c.y, width: c.width, height: c.height, radius: 0 });
      // a copy of the path (its paint, opacity, effects and appearance) with a rectangle's outline
      const copy = structuredClone(node);
      return { ...copy, id: newId('n'), parent, rev: 0, transform: pinv, geometry: rect.geometry, shape: rect.shape } as SceneNode;
    });
    plans.push({ id: node.id, cells: made, parent, index: siblings.indexOf(node.id) });
  }
  let d = doc;
  // each grid goes where its path was; back to front so the indices stay right
  for (const p of [...plans].sort((a, b) => b.index - a.index)) {
    p.cells.forEach((c, i) => {
      d = insertNode(d, c, p.parent, Math.max(0, p.index) + i);
    });
  }
  d = removeNodes(d, plans.map((p) => p.id));
  if (o.addGuides) d = { ...d, guides: [...d.guides, ...gridGuides(allCells).map((g) => ({ id: newId('g'), ...g }))] };
  return { doc: d, ids: plans.flatMap((p) => p.cells.map((c) => c.id)) };
}

/** Split Into Grid as one undo step; the rectangles are selected. Returns their ids. */
export function splitIntoGrid(engine: EditorEngine, o: SplitGridOptions, targets = splitGridTargets(engine)): ID[] {
  const s = engine.requireActive();
  if (!targets.length) throw new Error('splitGrid.errorNothing');
  let ids: ID[] = [];
  const err = gridError(o);
  if (err) throw new Error(err);
  s.execute('history.splitGrid', (doc) => {
    const r = splitDoc(doc, targets, o);
    ids = r.ids;
    return r.doc;
  });
  s.setSelection(ids);
  return ids;
}
