import type { EditorEngine } from '../engine';
import type { ID } from '../../core/document/types';
import type { Rect } from '../../core/geometry/rect';
import type { Vec2 } from '../../core/geometry/vec';
import { corner } from '../../core/geometry/path';
import { createGroup, createPath, makeStroke, solid } from '../../core/document/factory';
import { insertSubtree, worldMatrix } from '../../core/document/tree';
import { IDENTITY, type Mat, invert } from '../../core/geometry/matrix';
import { selectionBounds } from '../../tools/common';
import { currentArtboard } from './selection';

/**
 * Object ▸ Create Trim Marks (takeover §15): eight short lines just outside
 * the corners of the selection's bounds (nothing selected: the current
 * artboard) that show where to cut the printed sheet. They are ordinary
 * black hairline paths in a group named "Trim Marks", one undo step; they
 * print and export like any other artwork.
 *
 * Sizes are this product's own (Illustrator does not document the ones it
 * uses): lines 18 pt long, starting 9 pt out from the corner, 0.3 pt wide,
 * converted to pixels at the document's resolution.
 */

export const TRIM_LENGTH_PT = 18;
export const TRIM_OFFSET_PT = 9;
export const TRIM_STROKE_PT = 0.3;

/** the eight lines (start, end) around `r`: at each corner one along the top or bottom edge's line, one along the side's */
export function trimMarkLines(r: Rect, length: number, offset: number): Array<[Vec2, Vec2]> {
  const L = r.x, R = r.x + r.width, T = r.y, B = r.y + r.height;
  const a = offset, b = offset + length;
  return [
    [{ x: L - b, y: T }, { x: L - a, y: T }], [{ x: L, y: T - b }, { x: L, y: T - a }],
    [{ x: R + a, y: T }, { x: R + b, y: T }], [{ x: R, y: T - b }, { x: R, y: T - a }],
    [{ x: R + a, y: B }, { x: R + b, y: B }], [{ x: R, y: B + a }, { x: R, y: B + b }],
    [{ x: L - b, y: B }, { x: L - a, y: B }], [{ x: L, y: B + a }, { x: L, y: B + b }],
  ];
}

/** Create Trim Marks around the selection (or the current artboard); returns the new group's id */
export function createTrimMarks(engine: EditorEngine): ID {
  const s = engine.requireActive();
  const ids = engine.editableSelection();
  const ab = ids.length ? null : currentArtboard(engine);
  const r = ids.length ? selectionBounds(s, ids) : ab ? { x: ab.x, y: ab.y, width: ab.width, height: ab.height } : null;
  if (!r || !(r.width > 0) || !(r.height > 0)) throw new Error('error.trimMarksNothing');
  const pt = s.doc.ppi / 72;
  const stroke = () => makeStroke(solid({ r: 0, g: 0, b: 0, a: 1 }), TRIM_STROKE_PT * pt, { cap: 'butt' });
  const lines = trimMarkLines(r, TRIM_LENGTH_PT * pt, TRIM_OFFSET_PT * pt).map(([p, q]) =>
    createPath({ fillRule: 'nonzero', subpaths: [{ closed: false, points: [corner(p.x, p.y), corner(q.x, q.y)] }] }, { name: 'Trim Mark', fills: [], strokes: [stroke()] }),
  );
  const ip = engine.insertionPoint(s);
  // the lines are in world coordinates: the group undoes its parent's transform
  const [a0, b0, c0, d0, e0, f0] = invert(worldMatrix(s.doc, ip.parent)) ?? IDENTITY;
  const pinv: Mat = [a0 + 0, b0 + 0, c0 + 0, d0 + 0, e0 + 0, f0 + 0]; // + 0: no -0 in the file
  const group = { ...createGroup('Trim Marks', lines.map((n) => n.id)), transform: pinv };
  s.execute('history.trimMarks', (doc) =>
    insertSubtree(doc, [{ ...group, parent: ip.parent }, ...lines.map((n) => ({ ...n, parent: group.id }))], ip.parent, ip.index),
  );
  s.setSelection([group.id]);
  return group.id;
}
