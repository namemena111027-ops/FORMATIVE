import type { EditorEngine } from '../engine';
import type { DocSession } from '../session';
import type { FormativeDocument, GroupNode, ID, RasterNode, SceneNode } from '../../core/document/types';
import { invert, multiply, translate, IDENTITY } from '../../core/geometry/matrix';
import { insertNode, isEffectivelyLocked, removeNodes, sortByRenderOrder, topLevelOnly, worldMatrix } from '../../core/document/tree';
import { createRaster } from '../../core/document/factory';
import { Surface } from '../../engine/raster/surface';
import { renderRegion } from '../../engine/render/renderer';
import { ctx2d } from '../../engine/render/canvas';
import { worldBounds } from '../../engine/render/bounds';
import { BoundsBuilder, type Rect } from '../../core/geometry/rect';
import { canvasBounds, registerRaster } from './raster';

/**
 * Merging layers into one pixel layer (Photoshop Layer ▸ Merge Down / Merge
 * Layers / Merge Visible / Flatten Image). The layers are rendered together,
 * so their blend modes, opacity, masks and styles act on each other as they
 * did; the result takes the bottom layer's place, name, opacity and blend
 * mode (the bottom layer's own opacity and blend mode are not baked in).
 * Hidden layers among those merged are discarded. One undo step.
 */
function render(s: DocSession, ids: ID[], rect: Rect, opts: { bottomAsIs: boolean; backgrounds: boolean }): Surface {
  const root = s.doc.nodes[s.doc.rootId] as GroupNode;
  const nodes: Record<string, SceneNode> = {};
  const visit = (id: ID) => {
    const n = s.doc.nodes[id];
    nodes[id] = n;
    if (n.type === 'group') n.children.forEach(visit);
  };
  ids.forEach(visit);
  ids.forEach((id, i) => {
    const n = s.doc.nodes[id];
    // each merged layer drawn where it is in the world, directly under the root
    nodes[id] = { ...n, parent: root.id, transform: worldMatrix(s.doc, id), ...(i === 0 && !opts.bottomAsIs ? { opacity: 1, blendMode: 'normal' as const } : {}) };
  });
  const solo: FormativeDocument = { ...s.doc, nodes: { ...nodes, [root.id]: { ...root, children: ids } } };
  const { canvas } = renderRegion(solo, s.res, { region: rect, scale: 1, backgrounds: opts.backgrounds });
  const img = ctx2d(canvas).getImageData(0, 0, canvas.width, canvas.height);
  const surface = new Surface(img.width, img.height);
  surface.fromBuffer({ width: img.width, height: img.height, channels: 4, data: img.data });
  return surface;
}

function unionBounds(s: DocSession, ids: ID[]): Rect | null {
  const b = new BoundsBuilder();
  for (const id of ids) {
    const r = worldBounds(s.doc, id, s.res.measurer, true);
    if (r) b.addRect(r);
  }
  const r = b.rect();
  if (!r) return null;
  const x = Math.floor(r.x), y = Math.floor(r.y);
  return { x, y, width: Math.max(1, Math.ceil(r.x + r.width) - x), height: Math.max(1, Math.ceil(r.y + r.height) - y) };
}

function replaceWith(engine: EditorEngine, label: string, all: ID[], bottom: ID, surface: Surface, rect: Rect, props: Partial<RasterNode>): ID {
  const s = engine.requireActive();
  const b = s.doc.nodes[bottom];
  const parent = b.parent ?? s.doc.rootId;
  let out = '';
  s.execute(label, (doc) => {
    const r = registerRaster(s, doc, surface);
    const pinv = invert(parent === doc.rootId ? doc.nodes[doc.rootId].transform : worldMatrix(doc, parent)) ?? IDENTITY;
    const node = createRaster(r.id, rect.width, rect.height, { name: b.name, transform: multiply(pinv, translate(rect.x, rect.y)) });
    Object.assign(node, props);
    out = node.id;
    const p = r.doc.nodes[parent] as GroupNode;
    // just below the bottom layer, then the merged layers go
    return removeNodes(insertNode(r.doc, node, parent, p.children.indexOf(bottom)), all);
  });
  s.setSelection([out]);
  return out;
}

/** The layers Merge would combine: 2+ selected layers, or the selected one and the one directly below it. */
export function mergeCandidates(s: DocSession): ID[] | string {
  const sel = topLevelOnly(s.doc, s.selection.filter((id) => s.doc.nodes[id]));
  if (sel.some((id) => isEffectivelyLocked(s.doc, id))) return 'error.layerLocked';
  if (sel.length >= 2) return sortByRenderOrder(s.doc, sel);
  if (sel.length !== 1) return 'reason.noSelection';
  const n = s.doc.nodes[sel[0]];
  const p = s.doc.nodes[n.parent ?? s.doc.rootId] as GroupNode;
  const below = p.children[p.children.indexOf(n.id) - 1];
  if (!below) return 'error.nothingBelow';
  if (isEffectivelyLocked(s.doc, below)) return 'error.layerLocked';
  return [below, n.id];
}

/** Merge Down (one layer selected) or Merge Layers (several). */
export function mergeLayers(engine: EditorEngine): ID {
  const s = engine.requireActive();
  const ids = mergeCandidates(s);
  if (typeof ids === 'string') throw new Error(ids);
  const visible = ids.filter((id) => s.doc.nodes[id].visible);
  const rect = unionBounds(s, visible);
  const bottom = s.doc.nodes[visible[0] ?? ids[0]];
  if (!rect || !visible.length) {
    // nothing visible to keep: the merged result is an empty layer (as in Photoshop)
    const r = canvasBounds(s.doc);
    return replaceWith(engine, 'history.mergeLayers', ids, ids[0], new Surface(Math.max(1, Math.round(r.width)), Math.max(1, Math.round(r.height))), { ...r, x: Math.round(r.x), y: Math.round(r.y), width: Math.max(1, Math.round(r.width)), height: Math.max(1, Math.round(r.height)) }, {});
  }
  const surface = render(s, visible, rect, { bottomAsIs: false, backgrounds: false });
  return replaceWith(engine, 'history.mergeLayers', ids, bottom.id, surface, rect, { opacity: bottom.opacity, blendMode: bottom.blendMode, clipped: bottom.clipped });
}

/** Merge Visible: every visible top-level layer into one pixel layer; hidden layers stay. */
export function mergeVisible(engine: EditorEngine): ID {
  const s = engine.requireActive();
  const root = s.doc.nodes[s.doc.rootId] as GroupNode;
  const ids = root.children.filter((id) => s.doc.nodes[id].visible);
  if (ids.some((id) => isEffectivelyLocked(s.doc, id))) throw new Error('error.layerLocked');
  if (ids.length < 2) throw new Error('error.nothingToMerge');
  const rect = unionBounds(s, ids);
  if (!rect) throw new Error('error.nothingToMerge');
  const bottom = s.doc.nodes[ids[0]];
  const surface = render(s, ids, rect, { bottomAsIs: false, backgrounds: false });
  return replaceWith(engine, 'history.mergeVisible', ids, bottom.id, surface, rect, { opacity: bottom.opacity, blendMode: bottom.blendMode });
}

/** Flatten Image: everything visible, over the artboard background, into one pixel layer; hidden layers are discarded. */
export function flattenImage(engine: EditorEngine): ID {
  const s = engine.requireActive();
  const root = s.doc.nodes[s.doc.rootId] as GroupNode;
  const ids = root.children.slice();
  if (!ids.length) throw new Error('error.nothingToMerge');
  if (ids.some((id) => isEffectivelyLocked(s.doc, id))) throw new Error('error.layerLocked');
  const c = canvasBounds(s.doc);
  const rect = { x: Math.floor(c.x), y: Math.floor(c.y), width: Math.max(1, Math.ceil(c.x + c.width) - Math.floor(c.x)), height: Math.max(1, Math.ceil(c.y + c.height) - Math.floor(c.y)) };
  const visible = ids.filter((id) => s.doc.nodes[id].visible);
  const surface = render(s, visible, rect, { bottomAsIs: true, backgrounds: true });
  return replaceWith(engine, 'history.flatten', ids, ids[0], surface, rect, { name: 'Background' });
}
