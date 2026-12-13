import type { EditorEngine } from '../engine';
import type { DocSession } from '../session';
import type { ID, RasterNode, SceneNode, ImageNode, FormativeDocument, LayerMask } from '../../core/document/types';
import { type Mat, compose, invert, translate, apply, multiply, IDENTITY } from '../../core/geometry/matrix';
import { worldMatrix, insertNode, removeNodes, updateNode } from '../../core/document/tree';
import { createRaster } from '../../core/document/factory';
import { newId } from '../../core/document/ids';
import { Surface } from '../../engine/raster/surface';
import { renderRegion } from '../../engine/render/renderer';
import { ctx2d } from '../../engine/render/canvas';
import { SelectionMask } from '../../core/selections/selectionMask';
import { BoundsBuilder, type Rect } from '../../core/geometry/rect';
import { worldBounds } from '../../engine/render/bounds';
import type { PixelBuffer } from '../../engine/raster/surface';

export class PaintTargetError extends Error {
  constructor(message: string, readonly fix: 'new-layer' | 'rasterize' | 'none', readonly nodeId?: ID) {
    super(message);
  }
}

export interface PaintTarget {
  node: SceneNode;
  surface: Surface;
  isMask: boolean;
  /** world → surface pixel coordinates */
  worldToSurface: Mat;
  surfaceToWorld: Mat;
  /** the Quick Mask (not a layer or a layer mask) */
  quickMask?: boolean;
}

/** Resolve what a pixel tool paints on: the active pixel layer, or the active layer's mask. */
export function paintTarget(s: DocSession): PaintTarget {
  const id = s.activeLayer ?? s.selection[s.selection.length - 1];
  const n = id ? s.doc.nodes[id] : undefined;
  // Quick Mask mode: every paint tool paints the selection mask, whatever layer is active
  if (s.quickMask) {
    const q = s.quickMask;
    return { node: n ?? s.doc.nodes[s.doc.rootId], surface: q.surface, isMask: true, quickMask: true, surfaceToWorld: translate(q.x, q.y), worldToSurface: translate(-q.x, -q.y) };
  }
  if (!n) throw new PaintTargetError('error.noPixelLayer', 'new-layer');
  if (n.locked) throw new PaintTargetError('error.layerLocked', 'none');
  if (!n.visible) throw new PaintTargetError('error.layerHidden', 'none');
  const wm = worldMatrix(s.doc, n.id);
  if (s.maskTarget && n.mask) {
    const surf = s.res.rasters.get(n.mask.rasterId);
    if (!surf) throw new PaintTargetError('error.maskMissing', 'none');
    const surfaceToWorld = multiply(wm, translate(n.mask.x, n.mask.y));
    return { node: n, surface: surf, isMask: true, surfaceToWorld, worldToSurface: invert(surfaceToWorld) ?? IDENTITY };
  }
  if (n.type === 'raster') {
    const surf = s.res.rasters.get(n.rasterId);
    if (!surf) throw new PaintTargetError('error.pixelsMissing', 'none');
    return { node: n, surface: surf, isMask: false, surfaceToWorld: wm, worldToSurface: invert(wm) ?? IDENTITY };
  }
  if (n.type === 'image' || n.type === 'text' || n.type === 'path') throw new PaintTargetError('error.needsRasterize', 'rasterize', n.id);
  throw new PaintTargetError('error.noPixelLayer', 'new-layer');
}

/** Show a PaintTargetError with a one-click fix (§20.4). */
export function reportPaintError(engine: EditorEngine, e: unknown): void {
  if (!(e instanceof PaintTargetError)) {
    engine.toast('error', 'error.operation', e instanceof Error ? e.message : String(e));
    return;
  }
  const action =
    e.fix === 'new-layer'
      ? { label: 'action.newPixelLayer', run: () => engine.guard(() => newRasterLayer(engine)) }
      : e.fix === 'rasterize' && e.nodeId
        ? { label: 'action.rasterize', run: () => engine.guard(() => rasterizeNode(engine, e.nodeId!)) }
        : undefined;
  engine.toast('warning', e.message, undefined, action);
}

/** Pixel selection sampler in surface coordinates (undefined = no selection → paint everywhere). */
export function selectionSampler(s: DocSession, surfaceToWorld: Mat): ((x: number, y: number) => number) | undefined {
  const sel = s.rasterSelection;
  if (!sel) return undefined;
  const m = surfaceToWorld;
  return (x, y) => {
    const w = { x: m[0] * (x + 0.5) + m[2] * (y + 0.5) + m[4], y: m[1] * (x + 0.5) + m[3] * (y + 0.5) + m[5] };
    return sel.sample(w.x, w.y) / 255;
  };
}

/** Integer world rect covering all artboards (pixel selection canvas). */
export function canvasBounds(doc: FormativeDocument): Rect {
  const b = new BoundsBuilder();
  for (const ab of doc.artboards) b.addRect(ab);
  const r = b.rect() ?? { x: 0, y: 0, width: 1, height: 1 };
  const x = Math.floor(r.x), y = Math.floor(r.y);
  return { x, y, width: Math.ceil(r.x + r.width) - x, height: Math.ceil(r.y + r.height) - y };
}

export function activeArtboard(s: DocSession) {
  return s.doc.artboards.find((a) => a.id === s.artboardId) ?? s.doc.artboards[0];
}

export function registerRaster(s: DocSession, doc: FormativeDocument, surface: Surface, id = newId('r')): { doc: FormativeDocument; id: string } {
  s.res.rasters.set(id, surface);
  return { doc: { ...doc, rasters: { ...doc.rasters, [id]: { id, width: surface.width, height: surface.height, channels: surface.channels } } }, id };
}

/** New empty pixel layer covering the active artboard. */
export function newRasterLayer(engine: EditorEngine, name = 'Pixel Layer'): ID {
  const s = engine.requireActive();
  const ab = activeArtboard(s);
  const w = Math.max(1, Math.round(ab?.width ?? 1000));
  const h = Math.max(1, Math.round(ab?.height ?? 1000));
  const ip = engine.insertionPoint(s);
  let nodeId = '';
  s.execute('history.newPixelLayer', (doc) => {
    const r = registerRaster(s, doc, new Surface(w, h));
    const pinv = invert(ip.parent === doc.rootId ? doc.nodes[doc.rootId].transform : worldMatrix(doc, ip.parent));
    const node = createRaster(r.id, w, h, { name, transform: multiply(pinv ?? IDENTITY, translate(ab?.x ?? 0, ab?.y ?? 0)) });
    nodeId = node.id;
    return insertNode(r.doc, node, ip.parent, ip.index);
  });
  s.setSelection([nodeId]);
  return nodeId;
}

/** Render a single node in isolation to pixels in its own local raster space (rasterize). */
export function nodePixels(s: DocSession, id: ID, scale = 1, bakeOpacity = true): { buf: PixelBuffer; worldRect: Rect } | null {
  const wb = worldBounds(s.doc, id, s.res.measurer, true);
  if (!wb) return null;
  const rect = { x: Math.floor(wb.x), y: Math.floor(wb.y), width: Math.max(1, Math.ceil(wb.x + wb.width) - Math.floor(wb.x)), height: Math.max(1, Math.ceil(wb.y + wb.height) - Math.floor(wb.y)) };
  // a temporary document containing only this node (keeping its world transform and effects)
  const n = s.doc.nodes[id];
  const root = s.doc.nodes[s.doc.rootId];
  if (root.type !== 'group') return null;
  const collect: Record<string, SceneNode> = {};
  const visit = (nid: ID) => {
    const x = s.doc.nodes[nid];
    collect[nid] = x;
    if (x.type === 'group') x.children.forEach(visit);
  };
  visit(id);
  const solo: FormativeDocument = {
    ...s.doc,
    nodes: { ...collect, [root.id]: { ...root, children: [id] }, [id]: { ...n, parent: root.id, transform: worldMatrix(s.doc, id), opacity: bakeOpacity ? n.opacity : 1, blendMode: 'normal' } },
  };
  const { canvas } = renderRegion(solo, s.res, { region: rect, scale, backgrounds: false });
  const img = ctx2d(canvas).getImageData(0, 0, canvas.width, canvas.height);
  return { buf: { width: img.width, height: img.height, channels: 4, data: img.data }, worldRect: rect };
}

/** Convert an image/text/vector/group node into a pixel layer (same place in the stack). */
export function rasterizeNode(engine: EditorEngine, id: ID): ID {
  const s = engine.requireActive();
  const n = s.doc.nodes[id];
  if (!n) throw new Error('Nothing to rasterize');
  if (n.type === 'raster') return id;
  const px = nodePixels(s, id, 1, false);
  if (!px) throw new Error('error.nothingToRasterize');
  const surface = new Surface(px.buf.width, px.buf.height);
  surface.fromBuffer(px.buf);
  const parent = n.parent ?? s.doc.rootId;
  let newNodeId = '';
  s.execute('history.rasterize', (doc) => {
    const r = registerRaster(s, doc, surface);
    const pinv = invert(parent === doc.rootId ? doc.nodes[doc.rootId].transform : worldMatrix(doc, parent)) ?? IDENTITY;
    const node: RasterNode = createRaster(r.id, px.buf.width, px.buf.height, { name: n.name, transform: multiply(pinv, translate(px.worldRect.x, px.worldRect.y)) });
    // opacity was not baked into pixels: it stays a layer property
    node.opacity = n.opacity;
    node.blendMode = n.blendMode;
    node.clipped = n.clipped;
    newNodeId = node.id;
    const p = doc.nodes[parent];
    const idx = p.type === 'group' ? p.children.indexOf(id) : undefined;
    return insertNode(removeNodes(r.doc, [id]), node, parent, idx);
  });
  s.setSelection([newNodeId]);
  engine.toast('info', 'toast.rasterized');
  return newNodeId;
}

/** Composite pixels (all visible layers) of a world rect at 1 px/unit. */
export function mergedPixels(s: DocSession, rect: Rect): PixelBuffer {
  const { canvas } = renderRegion(s.doc, s.res, { region: rect, scale: 1, backgrounds: true });
  const img = ctx2d(canvas).getImageData(0, 0, canvas.width, canvas.height);
  return { width: img.width, height: img.height, channels: 4, data: img.data };
}

/** Pixels of a layer in its own pixel space (raster: surface; image: decoded bitmap). */
export function layerPixels(s: DocSession, n: SceneNode): { buf: PixelBuffer; toWorld: Mat } | null {
  if (n.type === 'raster') {
    const surf = s.res.rasters.get(n.rasterId);
    return surf ? { buf: surf.toBuffer(), toWorld: worldMatrix(s.doc, n.id) } : null;
  }
  if (n.type === 'image') {
    const img = s.res.imagePixels((n as ImageNode).assetId);
    if (!img) return null;
    return { buf: { width: img.width, height: img.height, channels: 4, data: img.data }, toWorld: worldMatrix(s.doc, n.id) };
  }
  const p = nodePixels(s, n.id);
  return p ? { buf: p.buf, toWorld: translate(p.worldRect.x, p.worldRect.y) } : null;
}

/** Build a world-space selection from a mask in some pixel space mapped by `toWorld`. */
export function maskToWorldSelection(doc: FormativeDocument, mask: Uint8Array, w: number, h: number, toWorld: Mat): SelectionMask {
  const out = SelectionMask.fromBounds(canvasBounds(doc));
  const inv = invert(toWorld);
  if (!inv) return out;
  const isTranslate = toWorld[0] === 1 && toWorld[1] === 0 && toWorld[2] === 0 && toWorld[3] === 1 && Number.isInteger(toWorld[4]) && Number.isInteger(toWorld[5]);
  for (let y = 0; y < out.height; y++)
    for (let x = 0; x < out.width; x++) {
      let lx: number, ly: number;
      if (isTranslate) {
        lx = out.x + x - toWorld[4];
        ly = out.y + y - toWorld[5];
      } else {
        const p = apply(inv, { x: out.x + x + 0.5, y: out.y + y + 0.5 });
        lx = Math.floor(p.x);
        ly = Math.floor(p.y);
      }
      if (lx >= 0 && ly >= 0 && lx < w && ly < h) out.data[y * out.width + x] = mask[ly * w + lx];
    }
  return out;
}

/** Layer mask bitmap covering the node's local bounds. */
export function makeMaskFor(s: DocSession, n: SceneNode, fill: 0 | 255): { surface: Surface; mask: Omit<LayerMask, 'rasterId'> } {
  let x = 0, y = 0, w = 1, h = 1;
  if (n.type === 'raster' || n.type === 'image') {
    w = n.width;
    h = n.height;
  } else {
    const wb = worldBounds(s.doc, n.id, s.res.measurer, true);
    const inv = invert(worldMatrix(s.doc, n.id));
    if (wb && inv) {
      const bb = new BoundsBuilder();
      for (const c of [{ x: wb.x, y: wb.y }, { x: wb.x + wb.width, y: wb.y }, { x: wb.x, y: wb.y + wb.height }, { x: wb.x + wb.width, y: wb.y + wb.height }]) bb.addPoint(apply(inv, c));
      const r = bb.rect()!;
      x = Math.floor(r.x);
      y = Math.floor(r.y);
      w = Math.max(1, Math.ceil(r.x + r.width) - x);
      h = Math.max(1, Math.ceil(r.y + r.height) - y);
    }
    if (n.type === 'adjustment') {
      const cb = canvasBounds(s.doc);
      x = cb.x;
      y = cb.y;
      w = cb.width;
      h = cb.height;
    }
  }
  w = Math.min(w, 16384);
  h = Math.min(h, 16384);
  return { surface: new Surface(w, h, 1, fill), mask: { x, y, width: w, height: h, enabled: true, inverted: false, outside: fill } };
}

export function maskWorldMatrix(s: DocSession, n: SceneNode): Mat {
  return compose(worldMatrix(s.doc, n.id), translate(n.mask?.x ?? 0, n.mask?.y ?? 0));
}

export { updateNode };
