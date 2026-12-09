import type { EditorEngine } from '../engine';
import { SelectionMask, type SelectionOp } from '../../core/selections/selectionMask';
import { canvasBounds, layerPixels, maskToWorldSelection } from './raster';
import type { DocSession } from '../session';
import { colorRange } from '../../engine/raster/select';
import { mergedPixels } from './raster';
import type { Artboard, GroupNode, ID, RGBA } from '../../core/document/types';
import { selectionBounds } from '../../tools/common';
import { worldBounds } from '../../engine/render/bounds';
import { isolationScope } from './isolation';
import { rectsIntersect } from '../../core/geometry/rect';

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

/**
 * The artboard Illustrator calls "active": the one targeted with the artboard
 * tool, else the one under the selection's centre, else the one nearest the
 * centre of the view.
 */
export function currentArtboard(engine: EditorEngine): Artboard | null {
  const s = engine.requireActive();
  const abs = s.doc.artboards;
  if (!abs.length) return null;
  const targeted = abs.find((a) => a.id === s.artboardId);
  if (targeted) return targeted;
  const sb = s.selection.length ? selectionBounds(s, s.selection) : null;
  const vs = engine.ui.viewportSize;
  const p = sb ? { x: sb.x + sb.width / 2, y: sb.y + sb.height / 2 } : s.screenToWorld({ x: vs.width / 2, y: vs.height / 2 });
  const inside = abs.find((a) => p.x >= a.x && p.x <= a.x + a.width && p.y >= a.y && p.y <= a.y + a.height);
  if (inside) return inside;
  const d = (a: Artboard) => Math.hypot(Math.max(a.x - p.x, 0, p.x - a.x - a.width), Math.max(a.y - p.y, 0, p.y - a.y - a.height));
  return abs.reduce((best, a) => (d(a) < d(best) ? a : best));
}

/** Select All on Active Artboard: every visible, unlocked top-level object overlapping it. */
export function selectAllOnArtboard(engine: EditorEngine): ID[] {
  const s = engine.requireActive();
  const ab = currentArtboard(engine);
  if (!ab) throw new Error('error.noArtboard');
  const root = s.doc.nodes[isolationScope(s)] as GroupNode;
  const ids = root.children.filter((id) => {
    const n = s.doc.nodes[id];
    if (!n.visible || n.locked) return false;
    const b = worldBounds(s.doc, id, s.res.measurer, true);
    return !!b && rectsIntersect(b, ab);
  });
  engine.select(ids);
  return ids;
}
