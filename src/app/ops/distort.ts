import type { EditorEngine } from '../engine';
import type { DocSession } from '../session';
import type { ID, RasterNode, LayerMask } from '../../core/document/types';
import { type Vec2 } from '../../core/geometry/vec';
import { apply, invert, multiply, translate, IDENTITY } from '../../core/geometry/matrix';
import { worldMatrix, updateNode } from '../../core/document/tree';
import { Surface } from '../../engine/raster/surface';
import { homographyFromPoints, applyHomography, perspectiveWarp } from '../../engine/raster/warp';
import { registerRaster } from './raster';

/** TL, TR, BR, BL corners of a pixel layer's content, in world coordinates. */
export function rasterWorldCorners(s: DocSession, id: ID): Vec2[] | null {
  const n = s.doc.nodes[id];
  if (!n || n.type !== 'raster') return null;
  const m = worldMatrix(s.doc, id);
  return [{ x: 0, y: 0 }, { x: n.width, y: 0 }, { x: n.width, y: n.height }, { x: 0, y: n.height }].map((p) => apply(m, p));
}

const MAX_AREA = 16384 * 16384;

function outputRect(pts: Vec2[]) {
  const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y);
  const x = Math.floor(Math.min(...xs)), y = Math.floor(Math.min(...ys));
  const w = Math.max(1, Math.ceil(Math.max(...xs)) - x), h = Math.max(1, Math.ceil(Math.max(...ys)) - y);
  if (w * h > MAX_AREA) throw new Error('error.distortTooLarge');
  return { x, y, w, h };
}

/** A convex, non-degenerate quad (corners in order) — otherwise the warp is undefined or folds over. */
export function isValidQuad(q: Vec2[]): boolean {
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const a = q[i], b = q[(i + 1) % 4], c = q[(i + 2) % 4];
    const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    if (Math.abs(cross) < 1e-6) return false;
    const sg = Math.sign(cross);
    if (sign && sg !== sign) return false;
    sign = sg;
  }
  return true;
}

/**
 * Distort / perspective (§12, RAS-18): maps the pixel layer's corners
 * (TL, TR, BR, BL) to `dst` (world coordinates) with a projective transform,
 * resampling bilinearly. The layer mask is warped with the same transform;
 * effects stay editable. One undo step.
 */
export function distortRaster(engine: EditorEngine, id: ID, dst: Vec2[]): void {
  const s = engine.requireActive();
  const n = s.doc.nodes[id];
  if (!n || n.type !== 'raster') throw new Error('error.distortNeedsPixels');
  if (n.locked) throw new Error('error.layerLocked');
  if (dst.length !== 4 || !isValidQuad(dst)) throw new Error('error.distortInvalidQuad');
  const surf = s.res.rasters.get(n.rasterId);
  if (!surf) throw new Error('error.pixelsMissing');
  const local = [{ x: 0, y: 0 }, { x: n.width, y: 0 }, { x: n.width, y: n.height }, { x: 0, y: n.height }];
  const H = homographyFromPoints(local, dst);
  if (!H) throw new Error('error.distortInvalidQuad');

  const out = outputRect(dst);
  const warped = perspectiveWarp(surf.toBuffer(), dst.map((p) => ({ x: p.x - out.x, y: p.y - out.y })), out.w, out.h);
  const nsurf = new Surface(out.w, out.h);
  nsurf.fromBuffer(warped);

  let mask: { surface: Surface; meta: Omit<LayerMask, 'rasterId'> } | null = null;
  if (n.mask) {
    const ms = s.res.rasters.get(n.mask.rasterId);
    if (ms) {
      const m = n.mask;
      const mdst = [{ x: m.x, y: m.y }, { x: m.x + m.width, y: m.y }, { x: m.x + m.width, y: m.y + m.height }, { x: m.x, y: m.y + m.height }].map((p) => applyHomography(H, p));
      const mo = outputRect(mdst);
      const src = ms.toBuffer();
      // the mask as opaque grey RGBA, so the generic warp can resample it
      const rgba = new Uint8ClampedArray(src.width * src.height * 4);
      for (let i = 0; i < src.width * src.height; i++) {
        const v = src.data[i];
        rgba[i * 4] = rgba[i * 4 + 1] = rgba[i * 4 + 2] = v;
        rgba[i * 4 + 3] = 255;
      }
      const w = perspectiveWarp({ width: src.width, height: src.height, channels: 4, data: rgba }, mdst.map((p) => ({ x: p.x - mo.x, y: p.y - mo.y })), mo.w, mo.h);
      const g = new Uint8ClampedArray(mo.w * mo.h);
      // outside the warped quad the mask's "outside" value applies
      for (let i = 0; i < g.length; i++) {
        const a = w.data[i * 4 + 3] / 255;
        g[i] = Math.round(w.data[i * 4] * a + m.outside * (1 - a));
      }
      const surface = new Surface(mo.w, mo.h, 1, m.outside);
      surface.fromBuffer({ width: mo.w, height: mo.h, channels: 1, data: g });
      mask = { surface, meta: { x: mo.x - out.x, y: mo.y - out.y, width: mo.w, height: mo.h, enabled: m.enabled, inverted: m.inverted, outside: m.outside } };
    }
  }

  s.execute('history.distort', (doc) => {
    const reg = registerRaster(s, doc, nsurf);
    let d = reg.doc;
    let maskPatch: LayerMask | null = n.mask;
    if (mask) {
      const mr = registerRaster(s, d, mask.surface);
      d = mr.doc;
      maskPatch = { ...mask.meta, rasterId: mr.id };
    }
    const parent = n.parent ?? doc.rootId;
    const pinv = invert(parent === doc.rootId ? doc.nodes[doc.rootId].transform : worldMatrix(doc, parent)) ?? IDENTITY;
    return updateNode<RasterNode>(d, id, () => ({ rasterId: reg.id, width: out.w, height: out.h, transform: multiply(pinv, translate(out.x, out.y)), mask: maskPatch }));
  });
}
