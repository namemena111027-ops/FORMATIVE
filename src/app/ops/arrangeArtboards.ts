import type { EditorEngine } from '../engine';
import type { Artboard, FormativeDocument, GroupNode, ID } from '../../core/document/types';
import type { Measurer } from '../../engine/text/layout';
import { parentWorldMatrix, updateNode, worldMatrix } from '../../core/document/tree';
import { invert, multiply, translate } from '../../core/geometry/matrix';
import { worldBounds } from '../../engine/render/bounds';

/**
 * Object ▸ Artboards ▸ Rearrange (takeover §4.1, §15). The artboards are laid
 * out in document order:
 *
 * - gridByRow: rows of `count` artboards, left to right, then down;
 * - gridByCol: columns of `count` artboards, top to bottom, then right;
 * - row / column: all in one row / one column.
 *
 * Each column is as wide as its widest artboard and each row as tall as its
 * tallest, with `spacing` between them; the artboards sit at the top left of
 * their cells. Right-to-left mirrors the columns. The arrangement keeps the
 * top-left corner the artboards had. With "Move Artwork with Artboard" each
 * top-level object whose centre lies on an artboard moves with that artboard.
 * One undo step.
 */

export type ArrangeLayout = 'gridByRow' | 'gridByCol' | 'row' | 'column';

export interface ArrangeOptions {
  layout: ArrangeLayout;
  /** columns (grid by row) or rows (grid by column); ignored for a single row or column */
  count: number;
  spacing: number;
  rtl: boolean;
  moveArtwork: boolean;
}

export const DEFAULT_ARRANGE: ArrangeOptions = { layout: 'gridByRow', count: 3, spacing: 80, rtl: false, moveArtwork: true };

/** the new top-left corner of each artboard, in document order */
export function arrangedPositions(artboards: ReadonlyArray<Pick<Artboard, 'x' | 'y' | 'width' | 'height'>>, o: ArrangeOptions): Array<{ x: number; y: number }> {
  const n = artboards.length;
  if (!n) return [];
  const k = Math.max(1, Math.floor(o.count) || 1);
  const cell = (i: number): [number, number] =>
    o.layout === 'gridByRow' ? [Math.floor(i / k), i % k] : o.layout === 'gridByCol' ? [i % k, Math.floor(i / k)] : o.layout === 'row' ? [0, i] : [i, 0];
  const cells = artboards.map((_, i) => cell(i));
  const cols = Math.max(...cells.map(([, c]) => c)) + 1;
  const rows = Math.max(...cells.map(([r]) => r)) + 1;
  if (o.rtl) for (const c of cells) c[1] = cols - 1 - c[1];
  const colW = new Array<number>(cols).fill(0), rowH = new Array<number>(rows).fill(0);
  cells.forEach(([r, c], i) => {
    colW[c] = Math.max(colW[c], artboards[i].width);
    rowH[r] = Math.max(rowH[r], artboards[i].height);
  });
  const gap = Math.max(0, o.spacing);
  const colX: number[] = [], rowY: number[] = [];
  let acc = Math.min(...artboards.map((a) => a.x));
  for (let c = 0; c < cols; c++) {
    colX.push(acc);
    acc += colW[c] + gap;
  }
  acc = Math.min(...artboards.map((a) => a.y));
  for (let r = 0; r < rows; r++) {
    rowY.push(acc);
    acc += rowH[r] + gap;
  }
  return cells.map(([r, c]) => ({ x: colX[c], y: rowY[r] }));
}

/** the document with its artboards rearranged (and, if asked, the artwork on them moved along) */
export function arrangeDocument(doc: FormativeDocument, o: ArrangeOptions, measurer: Measurer): FormativeDocument {
  const pos = arrangedPositions(doc.artboards, o);
  const moved = doc.artboards.map((a, i) => ({ ...a, x: pos[i].x, y: pos[i].y }));
  let d: FormativeDocument = { ...doc, artboards: moved };
  if (!o.moveArtwork) return d;
  const root = doc.nodes[doc.rootId] as GroupNode;
  for (const id of root.children as ID[]) {
    const b = worldBounds(doc, id, measurer, false);
    if (!b) continue;
    const cx = b.x + b.width / 2, cy = b.y + b.height / 2;
    const i = doc.artboards.findIndex((a) => cx >= a.x && cx <= a.x + a.width && cy >= a.y && cy <= a.y + a.height);
    if (i < 0) continue;
    const dx = pos[i].x - doc.artboards[i].x, dy = pos[i].y - doc.artboards[i].y;
    if (!dx && !dy) continue;
    const pinv = invert(parentWorldMatrix(d, id));
    if (!pinv) continue;
    d = updateNode(d, id, { transform: multiply(pinv, multiply(translate(dx, dy), worldMatrix(d, id))) });
  }
  return d;
}

export function arrangeArtboards(engine: EditorEngine, o: ArrangeOptions = DEFAULT_ARRANGE): void {
  const s = engine.requireActive();
  if (!s.doc.artboards.length) throw new Error('error.noArtboard');
  s.execute('history.arrangeArtboards', (doc) => arrangeDocument(doc, o, s.res.measurer));
}
