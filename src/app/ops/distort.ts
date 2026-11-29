import type { EditorEngine } from '../engine';
import type { DocSession } from '../session';
import type { ID, RasterNode, LayerMask } from '../../core/document/types';
import { type Vec2 } from '../../core/geometry/vec';
import { apply, invert, multiply, translate, IDENTITY } from '../../core/geometry/matrix';
import { worldMatrix, updateNode } from '../../core/document/tree';
import { Surface } from '../../engine/raster/surface';
import { homographyFromPoints, applyHomography, perspectiveWarp, meshWarp } from '../../engine/raster/warp';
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

/** Grid points of a pixel layer's content, (rows+1)·(cols+1), row by row, in world coordinates. */
export function rasterWorldGrid(s: DocSession, id: ID, cols: number, rows: number): Vec2[] | null {
  const n = s.doc.nodes[id];
  if (!n || n.type !== 'raster') return null;
  const m = worldMatrix(s.doc, id);
  const out: Vec2[] = [];
  for (let j = 0; j <= rows; j++) for (let i = 0; i <= cols; i++) out.push(apply(m, { x: (n.width * i) / cols, y: (n.height * j) / rows }));
  return out;
}

/** Where a node-local point goes under the piecewise-affine mesh (edge cells extrapolate). */
function meshMap(p: Vec2, w: number, h: number, grid: Vec2[], cols: number, rows: number): Vec2 {
  const fi = (p.x / w) * cols, fj = (p.y / h) * rows;
  const i = Math.min(cols - 1, Math.max(0, Math.floor(fi))), j = Math.min(rows - 1, Math.max(0, Math.floor(fj)));
  const u = fi - i, v = fj - j;
  const D = (a: number, b: number) => grid[b * (cols + 1) + a];
  // same triangulation as meshWarp: (TL, TR, BR) when u ≥ v, else (TL, BR, BL)
  const [p0, p1, p2] = u >= v ? [D(i, j), D(i + 1, j), D(i + 1, j + 1)] : [D(i, j), D(i + 1, j + 1), D(i, j + 1)];
  const [a, b] = u >= v ? [u - v, v] : [u, v - u];
  // (u, v) = p0 + a·(p1 − p0) + b·(p2 − p0) in the unit cell → same affine combination of the targets
  return { x: p0.x + a * (p1.x - p0.x) + b * (p2.x - p0.x), y: p0.y + a * (p1.y - p0.y) + b * (p2.y - p0.y) };
}

/**
 * Mesh warp of a pixel layer (FLT-06): moves the layer's grid points to
 * `gridWorld` (world coordinates); piecewise-affine resampling. The layer
 * mask follows the same mesh. One undo step.
 */
export function meshWarpRaster(engine: EditorEngine, id: ID, gridWorld: Vec2[], cols: number, rows: number): void {
  const s = engine.requireActive();
  const n = s.doc.nodes[id];
  if (!n || n.type !== 'raster') throw new Error('error.distortNeedsPixels');
  if (n.locked) throw new Error('error.layerLocked');
  if (gridWorld.length !== (cols + 1) * (rows + 1) || !gridWorld.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y))) throw new Error('error.distortInvalidQuad');
  const surf = s.res.rasters.get(n.rasterId);
  if (!surf) throw new Error('error.pixelsMissing');
  const out = outputRect(gridWorld);
  const warped = meshWarp(surf.toBuffer(), gridWorld.map((p) => ({ x: p.x - out.x, y: p.y - out.y })), cols, rows, out.w, out.h);
  const nsurf = new Surface(out.w, out.h);
  nsurf.fromBuffer(warped);

  let mask: { surface: Surface; meta: Omit<LayerMask, 'rasterId'> } | null = null;
  if (n.mask) {
    const ms = s.res.rasters.get(n.mask.rasterId);
    if (ms) {
      const m = n.mask;
      // a finer mesh over the mask rectangle, each point mapped through the layer mesh
      const mc = cols * 4, mr = rows * 4;
      const mgrid: Vec2[] = [];
      for (let j = 0; j <= mr; j++) for (let i = 0; i <= mc; i++) mgrid.push(meshMap({ x: m.x + (m.width * i) / mc, y: m.y + (m.height * j) / mr }, n.width, n.height, gridWorld, cols, rows));
      const mo = outputRect(mgrid);
      const src = ms.toBuffer();
      const rgba = new Uint8ClampedArray(src.width * src.height * 4);
      for (let i = 0; i < src.width * src.height; i++) {
        rgba[i * 4] = rgba[i * 4 + 1] = rgba[i * 4 + 2] = src.data[i];
        rgba[i * 4 + 3] = 255;
      }
      const w = meshWarp({ width: src.width, height: src.height, channels: 4, data: rgba }, mgrid.map((p) => ({ x: p.x - mo.x, y: p.y - mo.y })), mc, mr, mo.w, mo.h);
      const g = new Uint8ClampedArray(mo.w * mo.h);
      for (let i = 0; i < g.length; i++) {
        const a = w.data[i * 4 + 3] / 255;
        g[i] = Math.round(w.data[i * 4] * a + m.outside * (1 - a));
      }
      const surface = new Surface(mo.w, mo.h, 1, m.outside);
      surface.fromBuffer({ width: mo.w, height: mo.h, channels: 1, data: g });
      mask = { surface, meta: { x: mo.x - out.x, y: mo.y - out.y, width: mo.w, height: mo.h, enabled: m.enabled, inverted: m.inverted, outside: m.outside } };
    }
  }
  s.execute('history.meshWarp', (doc) => {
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
