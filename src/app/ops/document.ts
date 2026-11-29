import type { EditorEngine } from '../engine';
import type { Artboard, ID, RasterNode, FormativeDocument, GroupNode, ImageNode } from '../../core/document/types';
import type { Rect } from '../../core/geometry/rect';
import { intersectRect } from '../../core/geometry/rect';
import { newId } from '../../core/document/ids';
import { updateNode, worldMatrix, parentWorldMatrix } from '../../core/document/tree';
import { compose, invert, multiply, scaling, translate, IDENTITY } from '../../core/geometry/matrix';
import { Surface } from '../../engine/raster/surface';
import { resample, cropBuffer, type ResampleMethod } from '../../engine/raster/resample';
import { activeArtboard, registerRaster } from './raster';

export function addArtboard(engine: EditorEngine, r: Rect, name?: string): ID {
  const s = engine.requireActive();
  const ab: Artboard = { id: newId('ab'), name: name ?? `Artboard ${s.doc.artboards.length + 1}`, ...r, background: { r: 255, g: 255, b: 255, a: 1 } };
  s.execute('history.addArtboard', (doc) => ({ ...doc, artboards: [...doc.artboards, ab] }));
  s.artboardId = ab.id;
  return ab.id;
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
    if (!resampleOn) return { ...doc, ppi: ppi ?? doc.ppi, rev: doc.rev + 1 };
    const S = scaling(scale);
    let d: FormativeDocument = {
      ...doc,
      ppi: ppi ?? doc.ppi,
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
  s.execute('history.guide', (doc) => ({ ...doc, guides: position === null ? doc.guides.filter((g) => g.id !== id) : doc.guides.map((g) => (g.id === id ? { ...g, position } : g)) }), `guide:${id}`);
}

export type { ImageNode };
