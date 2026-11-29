import type { EditorEngine } from '../engine';
import { SelectionMask, type SelectionOp } from '../../core/selections/selectionMask';
import { canvasBounds, layerPixels, maskToWorldSelection } from './raster';
import type { DocSession } from '../session';
import { colorRange } from '../../engine/raster/select';
import { mergedPixels } from './raster';
import type { RGBA } from '../../core/document/types';

/** Change the pixel selection as an undoable editor-state step (does not dirty the document). */
export function setPixelSelection(engine: EditorEngine, mask: SelectionMask | null, op: SelectionOp = 'replace', label = 'history.selection'): void {
  const s = engine.active();
  if (!s) return;
  const prev = s.rasterSelection;
  let next: SelectionMask | null;
  if (!mask) next = op === 'replace' ? null : prev;
  else if (!prev || op === 'replace') next = op === 'subtract' ? null : op === 'intersect' ? null : mask;
  else next = prev.combine(mask, op);
  if (next && next.isEmpty()) next = null;
  if (next === prev) return;
  s.begin(label, undefined, true);
  s.rasterSelection = next;
  s.addEffect({ undo: () => (s.rasterSelection = prev), redo: () => (s.rasterSelection = next), bytes: (next?.data.byteLength ?? 0) + (prev?.data.byteLength ?? 0) });
  s.commit();
  s.touch();
}

export function requireSelection(s: DocSession): SelectionMask {
  if (!s.rasterSelection) throw new Error('error.noPixelSelection');
  return s.rasterSelection;
}

export function selectAllPixels(engine: EditorEngine): void {
  const s = engine.requireActive();
  setPixelSelection(engine, SelectionMask.fromBounds(canvasBounds(s.doc)).all(), 'replace', 'history.selectAll');
}

export function deselectPixels(engine: EditorEngine): void {
  setPixelSelection(engine, null, 'replace', 'history.deselect');
}

export function modifySelection(engine: EditorEngine, kind: 'invert' | 'feather' | 'expand' | 'contract', amount = 0): void {
  const s = engine.requireActive();
  const cur = s.rasterSelection ?? (kind === 'invert' ? SelectionMask.fromBounds(canvasBounds(s.doc)) : null);
  if (!cur) throw new Error('error.noPixelSelection');
  const next = kind === 'invert' ? cur.invert() : kind === 'feather' ? cur.feather(amount) : kind === 'expand' ? cur.expand(amount) : cur.contract(amount);
  setPixelSelection(engine, next, 'replace', `history.selection.${kind}`);
}

/** Load a layer's transparency as a selection (Ctrl+click on a thumbnail). */
export function selectionFromLayer(engine: EditorEngine, id: string): void {
  const s = engine.requireActive();
  const n = s.doc.nodes[id];
  const px = n ? layerPixels(s, n) : null;
  if (!px) throw new Error('error.wandNeedsLayer');
  const a = new Uint8Array(px.buf.width * px.buf.height);
  for (let i = 0; i < a.length; i++) a[i] = px.buf.data[i * 4 + 3];
  setPixelSelection(engine, maskToWorldSelection(s.doc, a, px.buf.width, px.buf.height, px.toWorld), 'replace', 'history.selectLayer');
}

export function selectColorRange(engine: EditorEngine, color: RGBA, fuzziness: number): void {
  const s = engine.requireActive();
  const r = canvasBounds(s.doc);
  const buf = mergedPixels(s, r);
  const m = colorRange(buf, color, fuzziness);
  const mask = new SelectionMask(r.x, r.y, r.width, r.height, m);
  setPixelSelection(engine, mask, 'replace', 'history.colorRange');
}
