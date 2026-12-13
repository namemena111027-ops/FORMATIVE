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
import { Surface, TILE } from '../../engine/raster/surface';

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

/**
 * Select ▸ Edit in Quick Mask Mode (Q): the pixel selection becomes a gray mask that the
 * paint tools paint on (black masks, white selects, grays select partly), shown as a red
 * overlay on the masked areas; Q again turns the mask back into the selection. With no
 * selection the whole canvas starts selected (no overlay), as in Photoshop. Entering and
 * leaving are undo steps; painting on the mask is undone like any other stroke.
 */
export function toggleQuickMask(engine: EditorEngine): void {
  const s = engine.requireActive();
  if (s.quickMask) exitQuickMask(engine);
  else enterQuickMask(engine);
}

export function enterQuickMask(engine: EditorEngine): void {
  const s = engine.requireActive();
  if (s.quickMask) return;
  const b = canvasBounds(s.doc);
  const sel = s.rasterSelection;
  const surface = new Surface(b.width, b.height, 1, sel ? 0 : 255);
  if (sel) {
    // copy the selection one tile row at a time (only tiles with selected pixels are allocated)
    for (let ty = 0; ty < surface.rows; ty++)
      for (let tx = 0; tx < surface.cols; tx++) {
        const i = surface.tileIndex(tx, ty);
        const r = surface.tileRect(i);
        let any = false;
        const vals = new Uint8Array(r.width * r.height);
        for (let y = 0; y < r.height; y++)
          for (let x = 0; x < r.width; x++) {
            const v = sel.sample(b.x + r.x + x, b.y + r.y + y);
            if (v) {
              vals[y * r.width + x] = v;
              any = true;
            }
          }
        if (!any) continue;
        const t = surface.writableTile(i);
        for (let y = 0; y < r.height; y++) t.set(vals.subarray(y * r.width, (y + 1) * r.width), y * TILE);
      }
  }
  const qm = { surface, x: b.x, y: b.y, fromNone: !sel };
  s.begin('history.quickMask', undefined, true);
  s.quickMask = qm;
  s.rasterSelection = null;
  s.addEffect({
    undo: () => {
      s.quickMask = null;
      s.rasterSelection = sel;
    },
    redo: () => {
      s.quickMask = qm;
      s.rasterSelection = null;
    },
    bytes: surface.tiles.reduce((n, t) => n + (t?.byteLength ?? 0), 0),
  });
  s.commit();
  s.touch();
}

export function exitQuickMask(engine: EditorEngine): void {
  const s = engine.requireActive();
  const qm = s.quickMask;
  if (!qm) return;
  const surf = qm.surface;
  const mask = new SelectionMask(qm.x, qm.y, surf.width, surf.height, new Uint8Array(surf.toBuffer().data.buffer));
  // nothing selected → no selection; and entering with no selection and leaving everything selected keeps none
  const next = mask.isEmpty() || (qm.fromNone && mask.data.every((v) => v === 255)) ? null : mask;
  // a selection made while in Quick Mask only limited the painting; it is replaced
  const temp = s.rasterSelection;
  s.begin('history.quickMaskExit', undefined, true);
  s.quickMask = null;
  s.rasterSelection = next;
  s.addEffect({
    undo: () => {
      s.quickMask = qm;
      s.rasterSelection = temp;
    },
    redo: () => {
      s.quickMask = null;
      s.rasterSelection = next;
    },
    bytes: next?.data.byteLength ?? 0,
  });
  s.commit();
  s.touch();
}
