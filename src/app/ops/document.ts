import type { EditorEngine } from '../engine';
import type { Artboard, Bleed, ID, RasterNode, FormativeDocument, GroupNode, ImageNode } from '../../core/document/types';
import type { Rect } from '../../core/geometry/rect';
import { intersectRect, rectsIntersect, unionRect } from '../../core/geometry/rect';
import { SIZE_PRESETS, toPx } from '../../core/document/units';
import { worldBounds } from '../../engine/render/bounds';
import { selectionBounds } from '../../tools/common';
import { currentArtboard } from './selection';
import { newId } from '../../core/document/ids';
import { updateNode, worldMatrix, parentWorldMatrix } from '../../core/document/tree';
import { compose, invert, multiply, scaling, translate, IDENTITY } from '../../core/geometry/matrix';
import { Surface } from '../../engine/raster/surface';
import { resample, cropBuffer, type ResampleMethod } from '../../engine/raster/resample';
import { fitRectView } from '../viewportOps';
import { activeArtboard, registerRaster } from './raster';

export function addArtboard(engine: EditorEngine, r: Rect, name?: string): ID {
  const s = engine.requireActive();
  const ab: Artboard = { id: newId('ab'), name: name ?? `Artboard ${s.doc.artboards.length + 1}`, ...r, background: { r: 255, g: 255, b: 255, a: 1 } };
  s.execute('history.addArtboard', (doc) => ({ ...doc, artboards: [...doc.artboards, ab] }));
  s.artboardId = ab.id;
  return ab.id;
}

/** Artboards panel ▸ New Artboard: the size of the active artboard, to the right of all artboards. */
export function newArtboard(engine: EditorEngine): ID {
  const s = engine.requireActive();
  const src = s.doc.artboards.find((a) => a.id === s.artboardId) ?? s.doc.artboards[0];
  const size = src ? { width: src.width, height: src.height } : { width: 800, height: 600 };
  const right = s.doc.artboards.length ? Math.max(...s.doc.artboards.map((a) => a.x + a.width)) + 80 : 0;
  const used = new Set(s.doc.artboards.map((a) => a.name));
  let k = s.doc.artboards.length + 1;
  while (used.has(`Artboard ${k}`)) k++;
  return addArtboard(engine, { x: right, y: src?.y ?? 0, ...size }, `Artboard ${k}`);
}

/**
 * Artboards panel ▸ Move Up / Move Down: the order is the artboard number,
 * the page order of a PDF and the order of "export all artboards".
 */
export function moveArtboard(engine: EditorEngine, id: ID, delta: -1 | 1): void {
  const s = engine.requireActive();
  const i = s.doc.artboards.findIndex((a) => a.id === id);
  if (i < 0) throw new Error('error.noArtboard');
  const j = i + delta;
  if (j < 0 || j >= s.doc.artboards.length) return;
  s.execute('history.reorderArtboards', (doc) => {
    const list = [...doc.artboards];
    [list[i], list[j]] = [list[j], list[i]];
    return { ...doc, artboards: list };
  });
}

export function renameArtboard(engine: EditorEngine, id: ID, name: string): void {
  const n = name.trim();
  if (!n) return;
  updateArtboard(engine, id, { name: n.slice(0, 200) });
}

/** Make an artboard the active one (and show it, when `show`). Not an undo step: it is a view setting. */
export function activateArtboard(engine: EditorEngine, id: ID, show = false): void {
  const s = engine.requireActive();
  const ab = s.doc.artboards.find((a) => a.id === id);
  if (!ab) throw new Error('error.noArtboard');
  s.artboardId = id;
  if (show) s.viewport = fitRectView(ab, engine.ui.viewportSize);
  s.touch();
}

export function duplicateArtboard(engine: EditorEngine, id?: ID): ID {
  const s = engine.requireActive();
  const src = s.doc.artboards.find((a) => a.id === (id ?? s.artboardId)) ?? s.doc.artboards[0];
  const right = Math.max(...s.doc.artboards.map((a) => a.x + a.width));
  return addArtboard(engine, { x: right + 80, y: src.y, width: src.width, height: src.height }, `${src.name} copy`);
}

export function deleteArtboard(engine: EditorEngine, id?: ID): void {
  const s = engine.requireActive();
  if (s.doc.artboards.length <= 1) throw new Error('error.lastArtboard');
  const target = id ?? s.artboardId ?? s.doc.artboards[0].id;
  s.execute('history.deleteArtboard', (doc) => ({ ...doc, artboards: doc.artboards.filter((a) => a.id !== target) }));
  s.artboardId = s.doc.artboards[0]?.id ?? null;
}

export function updateArtboard(engine: EditorEngine, id: ID, patch: Partial<Artboard>): void {
  const s = engine.requireActive();
  if (patch.width !== undefined && !(patch.width >= 1)) throw new Error('error.sizeZero');
  if (patch.height !== undefined && !(patch.height >= 1)) throw new Error('error.sizeZero');
  s.execute('history.artboard', (doc) => ({ ...doc, artboards: doc.artboards.map((a) => (a.id === id ? { ...a, ...patch } : a)) }), `artboard:${id}`);
}

/** Document bleed (four sides, document pixels); written to PDF as the bleed box. */
export function setBleed(engine: EditorEngine, patch: Partial<Bleed>): void {
  const s = engine.requireActive();
  for (const v of Object.values(patch)) if (!(Number.isFinite(v) && v >= 0 && v <= 1e5)) throw new Error('error.invalidNumber');
  s.execute('history.bleed', (doc) => ({ ...doc, bleed: { ...doc.bleed, ...patch } }), 'bleed');
}

/** A size preset in document pixels (at the document's ppi), portrait or landscape as defined. */
export function presetSize(doc: FormativeDocument, presetId: string): { width: number; height: number } {
  const p = SIZE_PRESETS.find((x) => x.id === presetId);
  if (!p) throw new Error('error.unknownPreset');
  return { width: Math.max(1, Math.round(toPx(p.width, p.units, doc.ppi))), height: Math.max(1, Math.round(toPx(p.height, p.units, doc.ppi))) };
}

/** The preset an artboard's size matches in either orientation, or null (custom size). */
export function matchPreset(doc: FormativeDocument, ab: Pick<Artboard, 'width' | 'height'>): string | null {
  for (const p of SIZE_PRESETS) {
    const z = presetSize(doc, p.id);
    if ((z.width === ab.width && z.height === ab.height) || (z.width === ab.height && z.height === ab.width)) return p.id;
  }
  return null;
}

export type Orientation = 'portrait' | 'landscape';
export const orientationOf = (ab: Pick<Artboard, 'width' | 'height'>): Orientation | null => (ab.width === ab.height ? null : ab.width > ab.height ? 'landscape' : 'portrait');

/** Resize an artboard to a preset, keeping its current orientation (its top-left corner stays). */
export function applyArtboardPreset(engine: EditorEngine, id: ID, presetId: string): void {
  const s = engine.requireActive();
  const ab = s.doc.artboards.find((a) => a.id === id);
  if (!ab) throw new Error('error.noArtboard');
  let z = presetSize(s.doc, presetId);
  if (orientationOf(ab) === 'landscape' && z.height > z.width) z = { width: z.height, height: z.width };
  if (orientationOf(ab) === 'portrait' && z.width > z.height) z = { width: z.height, height: z.width };
  resizeArtboard(engine, id, z);
}

/** A discrete resize (preset, orientation): its own undo step, never merged with typing in the size fields. */
function resizeArtboard(engine: EditorEngine, id: ID, z: { width: number; height: number }): void {
  const s = engine.requireActive();
  s.execute('history.artboard', (doc) => ({ ...doc, artboards: doc.artboards.map((a) => (a.id === id ? { ...a, ...z } : a)) }));
}

/** Portrait ↔ landscape: swaps width and height (the top-left corner stays). */
export function setArtboardOrientation(engine: EditorEngine, id: ID, o: Orientation): void {
  const s = engine.requireActive();
  const ab = s.doc.artboards.find((a) => a.id === id);
  if (!ab) throw new Error('error.noArtboard');
  const cur = orientationOf(ab);
  if (!cur || cur === o) return;
  resizeArtboard(engine, id, { width: ab.height, height: ab.width });
}

/**
 * Object ▸ Artboards ▸ Fit to Artwork Bounds (the visible objects that overlap
 * the active artboard) / Fit to Selected Art. Edges are rounded outward to
 * whole pixels.
 */
export function fitArtboard(engine: EditorEngine, to: 'artwork' | 'selection'): void {
  const s = engine.requireActive();
  const ab = currentArtboard(engine);
  if (!ab) throw new Error('error.noArtboard');
  let r: Rect | null = null;
  if (to === 'selection') {
    if (!s.selection.length) throw new Error('error.nothingSelected');
    r = selectionBounds(s, s.selection);
  } else {
    const root = s.doc.nodes[s.doc.rootId] as GroupNode;
    for (const id of root.children) {
      if (!s.doc.nodes[id].visible) continue;
      const b = worldBounds(s.doc, id, s.res.measurer, true);
      if (b && rectsIntersect(b, ab)) r = r ? unionRect(r, b) : b;
    }
  }
  if (!r || !(r.width > 0 && r.height > 0)) throw new Error(to === 'selection' ? 'error.sizeZero' : 'error.noArtworkOnArtboard');
  const x = Math.floor(r.x), y = Math.floor(r.y);
  const width = Math.max(1, Math.ceil(r.x + r.width) - x), height = Math.max(1, Math.ceil(r.y + r.height) - y);
  s.execute('history.fitArtboard', (doc) => ({ ...doc, artboards: doc.artboards.map((a) => (a.id === ab.id ? { ...a, x, y, width, height } : a)) }));
  s.artboardId = ab.id;
}

/** Arrange artboards in a grid (§12.1). */
export function arrangeArtboards(engine: EditorEngine, columns = 3, gap = 80): void {
  const s = engine.requireActive();
  s.execute('history.arrangeArtboards', (doc) => {
    let x = 0, y = 0, rowH = 0;
    const artboards = doc.artboards.map((a, i) => {
      if (i % columns === 0 && i > 0) {
        x = 0;
        y += rowH + gap;
        rowH = 0;
      }
      const r = { ...a, x, y };
      x += a.width + gap;
      rowH = Math.max(rowH, a.height);
      return r;
    });
    return { ...doc, artboards };
  });
}

/**
 * Crop the active artboard to `r`. Non-destructive by default (pixels outside
 * stay in the layers); with deletePixels the pixel layers are trimmed (§51.1).
 */
export function cropToRect(engine: EditorEngine, r: Rect, deletePixels: boolean): void {
  const s = engine.requireActive();
  const ab = activeArtboard(s);
  if (!ab) throw new Error('error.noArtboard');
  s.execute('history.crop', (doc) => {
    let d: FormativeDocument = { ...doc, artboards: doc.artboards.map((a) => (a.id === ab.id ? { ...a, ...r } : a)) };
    if (deletePixels)
      for (const n of Object.values(d.nodes)) {
        if (n.type !== 'raster') continue;
        const wm = worldMatrix(d, n.id);
        // only axis-aligned unscaled layers are trimmed exactly
        if (wm[0] !== 1 || wm[1] !== 0 || wm[2] !== 0 || wm[3] !== 1) continue;
        const surf = s.res.rasters.get(n.rasterId);
        if (!surf) continue;
        const lx = Math.round(r.x - wm[4]), ly = Math.round(r.y - wm[5]);
        const overlap = intersectRect({ x: 0, y: 0, width: surf.width, height: surf.height }, { x: lx, y: ly, width: r.width, height: r.height });
        if (!overlap) continue;
        const buf = cropBuffer(surf.toBuffer(), lx, ly, r.width, r.height);
        const ns = new Surface(r.width, r.height);
        ns.fromBuffer(buf);
        const reg = registerRaster(s, d, ns);
        d = reg.doc;
        const pinv = invert(parentWorldMatrix(d, n.id)) ?? IDENTITY;
        d = updateNode<RasterNode>(d, n.id, { rasterId: reg.id, width: r.width, height: r.height, transform: multiply(pinv, translate(r.x, r.y)) });
      }
    return d;
  });
}

/**
 * Image Size (§51.2): resample the whole document by `scale`. Pixel layers are
 * resampled with the chosen kernel; vectors and text are scaled exactly.
 * With resample=false only the ppi changes (physical size changes, pixels don't).
 */
export function imageSize(engine: EditorEngine, scale: number, method: ResampleMethod, resampleOn = true, ppi?: number): void {
  const s = engine.requireActive();
  if (!(scale > 0) || !Number.isFinite(scale)) throw new Error('error.sizeZero');
  s.execute('history.imageSize', (doc) => {
    if (!resampleOn) return { ...doc, ppi: ppi ?? doc.ppi };
    const S = scaling(scale);
    let d: FormativeDocument = {
      ...doc,
      ppi: ppi ?? doc.ppi,
      bleed: { top: doc.bleed.top * scale, right: doc.bleed.right * scale, bottom: doc.bleed.bottom * scale, left: doc.bleed.left * scale },
      artboards: doc.artboards.map((a) => ({ ...a, x: a.x * scale, y: a.y * scale, width: Math.max(1, Math.round(a.width * scale)), height: Math.max(1, Math.round(a.height * scale)) })),
    };
    const root = d.nodes[d.rootId] as GroupNode;
    for (const id of root.children) d = updateNode(d, id, (n) => ({ transform: multiply(S, n.transform) }));
    for (const n of Object.values(d.nodes)) {
      if (n.type !== 'raster') continue;
      const surf = s.res.rasters.get(n.rasterId);
      if (!surf) continue;
      const w = Math.max(1, Math.round(n.width * scale)), h = Math.max(1, Math.round(n.height * scale));
      const out = resample(surf.toBuffer(), w, h, method);
      const ns = new Surface(w, h);
      ns.fromBuffer(out);
      const reg = registerRaster(s, d, ns);
      d = reg.doc;
      // keep the visual size: the layer's own scale compensates the larger pixel grid
      d = updateNode<RasterNode>(d, n.id, (rn) => ({ rasterId: reg.id, width: w, height: h, transform: compose(rn.transform, scaling(n.width / w, n.height / h)) }));
    }
    return d;
  });
}

/** Canvas Size (§51.3): change the artboard bounds without resampling, anchored at one of 9 positions. */
export function canvasSize(engine: EditorEngine, width: number, height: number, anchor: [number, number]): void {
  const s = engine.requireActive();
  const ab = activeArtboard(s);
  if (!ab) throw new Error('error.noArtboard');
  if (!(width >= 1 && height >= 1)) throw new Error('error.sizeZero');
  const x = ab.x - (width - ab.width) * anchor[0];
  const y = ab.y - (height - ab.height) * anchor[1];
  s.execute('history.canvasSize', (doc) => ({ ...doc, artboards: doc.artboards.map((a) => (a.id === ab.id ? { ...a, x, y, width, height } : a)) }));
}

export function setDocumentProps(engine: EditorEngine, patch: Partial<Pick<FormativeDocument, 'name' | 'units' | 'ppi'>>): void {
  const s = engine.requireActive();
  s.execute('history.documentSettings', (doc) => ({ ...doc, ...patch }));
}

export function addGuide(engine: EditorEngine, axis: 'x' | 'y', position: number): void {
  const s = engine.requireActive();
  s.execute('history.guide', (doc) => ({ ...doc, guides: [...doc.guides, { id: newId('g'), axis, position }] }));
}

export function clearGuides(engine: EditorEngine): void {
  const s = engine.requireActive();
  s.execute('history.clearGuides', (doc) => ({ ...doc, guides: [] }));
}

export function moveGuide(engine: EditorEngine, id: ID, position: number | null): void {
  const s = engine.requireActive();
  s.execute('history.guide', (doc) => ({ ...doc, guides: position === null ? doc.guides.filter((g) => g.id !== id) : doc.guides.map((g) => (g.id === id && g.axis !== 'path' ? { ...g, position } : g)) }), `guide:${id}`);
}

export type { ImageNode };
