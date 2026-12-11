import type { BlendMode, FormativeDocument, ID, OpacityMask, Paint, PathNode, RGBA, SceneNode, Stroke, TextNode, AdjustmentNode, GroupNode, Artboard } from '../../core/document/types';
import { multiplyByLuminance } from './opacityMask';
import { type Mat, IDENTITY, multiply, translate, scaling, meanScale, compose } from '../../core/geometry/matrix';
import { tracePath, type PathGeometry } from '../../core/geometry/path';
import { type Rect, intersectRect, transformRect, inflateRect } from '../../core/geometry/rect';
import { variableWidthOutline } from '../../core/geometry/offset';
import { cachedCalligraphicOutline } from '../../core/geometry/calligraphic';
import { cachedAlignedDashes, hasAlignedDashes } from '../../core/geometry/dashAlign';
import { cachedArrowParts, hasArrowheads } from '../../core/geometry/arrowheads';
import { applyAdjustment } from '../filters/adjustments';
import { cssColor } from '../raster/color';
import { type AnyCanvas, type Ctx2D, createCanvas, ctx2d, MAX_LAYER_PIXELS } from './canvas';
import { cachedLayout, effectContextPadding, worldBounds } from './bounds';
import { cssFont, type RenderResources } from './resources';
import { symbolView } from '../../core/document/symbols';
import { liveViewOf } from './bounds';
import { applyEffectChain } from './effects';
import { NATIVE_BLEND_MODES } from '../../core/document/types';
import { ancestors } from '../../core/document/tree';
import { compositeSoftware } from '../compositing/blend';
import { paintGeometry } from '../../core/document/pathEffects';
import { hasPaintBlend, paintStack } from '../../core/document/appearance';
import type { Glyph } from '../text/layout';
import type { OTFace } from '../text/opentype';
import { renderStops } from '../../core/document/gradients';

/**
 * The single compositor used for the editor viewport, layer thumbnails and
 * raster export (§17.3, §39): identical geometry, compositing and colour
 * rules everywhere. Editor overlays are drawn elsewhere and never reach exports.
 */

export interface RenderOptions {
  /** world → device pixels */
  view: Mat;
  /** device canvas size (culling + layer clipping) */
  width: number;
  height: number;
  /** draw artboard backgrounds (export of a transparent artboard passes false) */
  backgrounds?: boolean | Set<ID>;
  /** nodes not drawn (e.g. while a live preview draws them elsewhere) */
  hide?: Set<ID>;
  /** substitute canvases for rasters (live filter preview without touching the document) */
  rasterOverride?: Map<string, AnyCanvas>;
  /** device pixels per CSS pixel (Outline view lines are one CSS pixel wide) */
  pixelRatio?: number;
  /** isolation mode (editor only): everything outside the group `keep` is drawn faded to `alpha` */
  dim?: { keep: ID; alpha: number };
}

interface RC {
  doc: FormativeDocument;
  res: RenderResources;
  opts: RenderOptions;
  clip: Rect;
  warnings: Set<string>;
  /** Outline view: text in solid black */
  mono?: boolean;
  /** isolation mode: the ancestors of the kept group (drawn as usual, their other children faded) */
  dimPath?: Set<ID>;
  /** inside the kept group, or inside something already faded: no further fading */
  undimmed?: boolean;
}

interface Origin {
  x: number;
  y: number;
}

const blendOp = (m: BlendMode): GlobalCompositeOperation => (m === 'normal' ? 'source-over' : (m as GlobalCompositeOperation));

const setT = (ctx: Ctx2D, m: Mat) => ctx.setTransform(m[0], m[1], m[2], m[3], m[4], m[5]);

export function renderScene(ctx: Ctx2D, doc: FormativeDocument, res: RenderResources, opts: RenderOptions): { warnings: string[] } {
  const rc: RC = { doc, res, opts, clip: { x: 0, y: 0, width: opts.width, height: opts.height }, warnings: new Set() };
  if (opts.dim && doc.nodes[opts.dim.keep]) rc.dimPath = new Set(ancestors(doc, opts.dim.keep));
  ctx.save();
  if (opts.backgrounds !== false)
    for (const ab of doc.artboards) {
      if (!ab.background) continue;
      if (opts.backgrounds instanceof Set && !opts.backgrounds.has(ab.id)) continue;
      setT(ctx, opts.view);
      ctx.fillStyle = cssColor(ab.background);
      ctx.fillRect(ab.x, ab.y, ab.width, ab.height);
    }
  const root = doc.nodes[doc.rootId] as GroupNode;
  renderChildren(rc, ctx, root.children, IDENTITY, { x: 0, y: 0 });
  ctx.restore();
  return { warnings: [...rc.warnings] };
}

/** colour of Outline view lines and text */
export const OUTLINE_INK = '#000000';

/**
 * Outline view (View ▸ Outline, Illustrator's Ctrl+Y): every vector path as a
 * one-CSS-pixel line with no fill, stroke style or effect; text as solid
 * black glyphs; images and pixel layers as a box with a cross. Clipping is
 * not applied, so paths hidden by a clipping group show too. Artboards are
 * white. Only the editor viewport uses this; exports always render normally.
 */
export function renderOutline(ctx: Ctx2D, doc: FormativeDocument, res: RenderResources, opts: RenderOptions): void {
  const rc: RC = { doc, res, opts, clip: { x: 0, y: 0, width: opts.width, height: opts.height }, warnings: new Set(), mono: true };
  ctx.save();
  setT(ctx, opts.view);
  ctx.fillStyle = '#ffffff';
  for (const ab of doc.artboards) ctx.fillRect(ab.x, ab.y, ab.width, ab.height);
  outlineChildren(rc, ctx, (doc.nodes[doc.rootId] as GroupNode).children, IDENTITY);
  ctx.restore();
}

function outlineChildren(rc0: RC, ctx: Ctx2D, children: ID[], parentWorld: Mat): void {
  for (const id of children) {
    const n0 = rc0.doc.nodes[id];
    if (!n0 || !n0.visible || rc0.opts.hide?.has(id) || n0.type === 'adjustment') continue;
    const r = resolveSymbol(rc0, n0);
    if (!r) continue;
    const [rc, n] = r;
    const world = multiply(parentWorld, n.transform);
    if (n.type === 'group') {
      outlineChildren(rc, ctx, n.children, world);
      continue;
    }
    if (!visibleOnCanvas(rc, n.id, world)) continue;
    const m = multiply(rc.opts.view, world);
    if (n.type === 'text') {
      ctx.save();
      setT(ctx, m);
      ctx.globalAlpha = 1;
      drawText(rc, ctx, n);
      ctx.restore();
      continue;
    }
    // build the path in world → device space, then stroke it with an identity transform: the same width at any zoom
    ctx.save();
    setT(ctx, m);
    ctx.beginPath();
    if (n.type === 'path') tracePath(ctx as CanvasRenderingContext2D, n.geometry);
    else {
      const w = n.type === 'image' ? (n.crop?.width ?? n.width) : n.type === 'raster' ? n.width : 0;
      const h = n.type === 'image' ? (n.crop?.height ?? n.height) : n.type === 'raster' ? n.height : 0;
      ctx.rect(0, 0, w, h);
      ctx.moveTo(0, 0);
      ctx.lineTo(w, h);
      ctx.moveTo(w, 0);
      ctx.lineTo(0, h);
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    ctx.lineWidth = rc.opts.pixelRatio ?? 1;
    ctx.setLineDash([]);
    ctx.strokeStyle = OUTLINE_INK;
    ctx.stroke();
    ctx.restore();
  }
}

function deviceMatrix(rc: RC, world: Mat, origin: Origin): Mat {
  return multiply(translate(-origin.x, -origin.y), multiply(rc.opts.view, world));
}

function renderChildren(rc: RC, target: Ctx2D, children: ID[], parentWorld: Mat, origin: Origin): void {
  const hide = rc.opts.hide;
  let i = 0;
  while (i < children.length) {
    const n = rc.doc.nodes[children[i]];
    if (!n || !n.visible || hide?.has(n.id)) {
      i++;
      continue;
    }
    if (n.type === 'adjustment') {
      applyAdjustmentLayer(rc, target, n, parentWorld, origin);
      i++;
      continue;
    }
    let j = i + 1;
    const clipped: SceneNode[] = [];
    while (j < children.length) {
      const c = rc.doc.nodes[children[j]];
      if (!c || !c.clipped) break;
      if (c.visible && !hide?.has(c.id)) clipped.push(c);
      j++;
    }
    if (clipped.length) {
      const r = resolveSymbol(rc, n);
      if (r) renderClipGroup(r[0], target, r[1], clipped, parentWorld, origin);
    } else renderNode(rc, target, n, parentWorld, origin);
    i = j;
  }
}

/** A Pass Through group that can really pass through (otherwise it is isolated like any group). */
export function passesThrough(n: SceneNode): boolean {
  return n.type === 'group' && !!n.passThrough && n.opacity >= 1 && n.blendMode === 'normal' && !n.mask?.enabled && !n.vectorMask?.enabled && !n.opacityMask?.enabled && !n.effects.some((e) => e.enabled);
}

function needsLayer(rc: RC, n: SceneNode): boolean {
  if (passesThrough(n)) return false;
  if (n.opacity < 1 || n.blendMode !== 'normal') return true;
  if ((n.fillOpacity ?? 1) < 1) return true;
  if (n.mask?.enabled || n.vectorMask?.enabled || n.opacityMask?.enabled) return true;
  if (n.effects.some((e) => e.enabled)) return true;
  // fills / strokes with blend modes of their own blend inside the object (an isolated group)
  if (n.type === 'path' && hasPaintBlend(n)) return true;
  if (n.type === 'group') return n.children.some((c) => rc.doc.nodes[c]?.type === 'adjustment' || rc.doc.nodes[c]?.clipped);
  return false;
}

/**
 * A symbol instance renders as a group over its definition's content (see
 * core/document/symbols); a live Repeat / Blend group renders as a group that
 * also lists its generated nodes (core/document/live).
 */
function resolveSymbol(rc: RC, n: SceneNode): [RC, SceneNode] | null {
  if (n.type === 'group' && n.live) {
    const v = liveViewOf(rc.doc, n, rc.res.measurer);
    return v ? [{ ...rc, doc: v.doc }, v.group] : [rc, n];
  }
  if (n.type !== 'symbol') return [rc, n];
  const v = symbolView(rc.doc, n);
  return v ? [{ ...rc, doc: v.doc }, v.group] : null;
}

function renderNode(rc00: RC, target: Ctx2D, n0: SceneNode, parentWorld: Mat, origin: Origin): void {
  let rc0 = rc00;
  if (rc0.dimPath && !rc0.undimmed) {
    if (n0.id === rc0.opts.dim!.keep) rc0 = { ...rc0, undimmed: true };
    else if (!rc0.dimPath.has(n0.id)) {
      // outside the isolated group: one faded layer (opacity × alpha), same content as usual
      const r = resolveSymbol({ ...rc0, undimmed: true }, n0);
      if (!r) return;
      const [rc, n] = r;
      const world = multiply(parentWorld, n.transform);
      const layer = renderToLayer(rc, n, world);
      if (layer) drawComposited(target, layer.canvas, layer.w, layer.h, layer.x - origin.x, layer.y - origin.y, n.opacity * rc0.opts.dim!.alpha, n.blendMode, ditherAnchor(rc, world, origin));
      return;
    }
  }
  const r = resolveSymbol(rc0, n0);
  if (!r) return;
  const [rc, n] = r;
  const world = multiply(parentWorld, n.transform);
  if (!needsLayer(rc, n)) {
    if (n.type === 'group') {
      renderChildren(rc, target, n.children, world, origin);
      return;
    }
    if (!visibleOnCanvas(rc, n.id, world)) return;
    target.save();
    setT(target, deviceMatrix(rc, world, origin));
    drawContent(rc, target, n, world, origin);
    target.restore();
    return;
  }
  const layer = renderToLayer(rc, n, world);
  if (!layer) return;
  drawComposited(target, layer.canvas, layer.w, layer.h, layer.x - origin.x, layer.y - origin.y, n.opacity, n.blendMode, ditherAnchor(rc, world, origin));
}

/** Where the object's own origin lands on `target`: anchors the Dissolve pattern to the object (not to the visible crop). */
function ditherAnchor(rc: RC, world: Mat, origin: Origin): { x: number; y: number } {
  const dev = multiply(rc.opts.view, world);
  return { x: Math.round(dev[4] - origin.x), y: Math.round(dev[5] - origin.y) };
}

/**
 * Composite a rendered layer onto `target` (device pixels, identity
 * transform). The 16 W3C modes use Canvas 2D; Photoshop's other modes
 * (dissolve, linear burn, vivid light, …) are composited in software with
 * the same formulas the tests check.
 */
function drawComposited(target: Ctx2D, src: AnyCanvas, w: number, h: number, dx: number, dy: number, opacity: number, mode: BlendMode, anchor = { x: 0, y: 0 }): void {
  if (NATIVE_BLEND_MODES.has(mode)) {
    target.save();
    target.setTransform(1, 0, 0, 1, 0, 0);
    target.globalAlpha = opacity;
    target.globalCompositeOperation = blendOp(mode);
    target.drawImage(src as CanvasImageSource, 0, 0, w, h, dx, dy, w, h);
    target.restore();
    return;
  }
  const ix = Math.round(dx), iy = Math.round(dy);
  const x0 = Math.max(0, ix), y0 = Math.max(0, iy);
  const x1 = Math.min(target.canvas.width, ix + w), y1 = Math.min(target.canvas.height, iy + h);
  if (x1 <= x0 || y1 <= y0) return;
  const sx = x0 - ix, sy = y0 - iy, cw = x1 - x0, ch = y1 - y0;
  const sd = ctx2d(src).getImageData(sx, sy, cw, ch);
  const dd = target.getImageData(x0, y0, cw, ch);
  compositeSoftware(dd.data, sd.data, cw, ch, mode, opacity, x0 - anchor.x, y0 - anchor.y);
  target.putImageData(dd, x0, y0);
}

function visibleOnCanvas(rc: RC, id: ID, world: Mat): boolean {
  const wb = worldBounds(rc.doc, id, rc.res.measurer, true, world);
  if (!wb) return false;
  const db = transformRect(wb, rc.opts.view);
  return !!intersectRect(inflateRect(db, 2), rc.clip);
}

interface Layer {
  canvas: AnyCanvas;
  ctx: Ctx2D;
  x: number;
  y: number;
  w: number;
  h: number;
}

function layerBounds(rc: RC, n: SceneNode, world: Mat): Rect | null {
  const wb = worldBounds(rc.doc, n.id, rc.res.measurer, true, world);
  if (!wb) return null;
  const db = transformRect(wb, rc.opts.view);
  const pad = effectContextPadding(n) * meanScale(multiply(rc.opts.view, world)) + 2;
  const clip = inflateRect(rc.clip, pad);
  const r = intersectRect(inflateRect(db, 1), clip);
  if (!r) return null;
  const x = Math.floor(r.x), y = Math.floor(r.y);
  const w = Math.ceil(r.x + r.width) - x, h = Math.ceil(r.y + r.height) - y;
  if (w <= 0 || h <= 0) return null;
  return { x, y, width: w, height: h };
}

function newLayer(rc: RC, r: Rect): Layer | null {
  if (r.width * r.height > MAX_LAYER_PIXELS) {
    rc.warnings.add('A layer was too large to composite at this zoom; it was skipped.');
    return null;
  }
  const canvas = createCanvas(r.width, r.height);
  return { canvas, ctx: ctx2d(canvas), x: r.x, y: r.y, w: r.width, h: r.height };
}

function contentKey(rc: RC, n: SceneNode): string {
  if (n.type === 'group') return `${n.rev}[${n.children.map((c) => (rc.doc.nodes[c] ? contentKey(rc, rc.doc.nodes[c]) : '')).join(',')}]`;
  let k = `${n.id}:${n.rev}`;
  if (n.type === 'raster') k += `:${rc.res.rasters.get(n.rasterId)?.version ?? 0}`;
  if (n.mask) k += `:m${rc.res.rasters.get(n.mask.rasterId)?.version ?? 0}`;
  if (n.type === 'image') k += `:${rc.res.images.get(n.assetId)?.status}`;
  if (n.type === 'text') k += `:f${rc.res.measurer.epoch ?? 0}`; // a font that finished loading sets the text again
  return k;
}

/** Render a node isolated into its own device-space layer, applying masks and effects (not opacity/blend). */
function renderToLayer(rc: RC, n: SceneNode, world: Mat): Layer | null {
  const r = layerBounds(rc, n, world);
  if (!r) return null;
  const fill = n.fillOpacity ?? 1;
  const hasEffects = n.effects.some((e) => e.enabled) || fill < 1;
  const dev = multiply(rc.opts.view, world);
  let cacheKey = '';
  if (hasEffects) {
    cacheKey = `${contentKey(rc, n)}|${JSON.stringify(n.effects)}|f${fill}|${dev.slice(0, 4).map((v) => v.toFixed(5)).join(',')}|${(dev[4] - r.x).toFixed(2)},${(dev[5] - r.y).toFixed(2)}|${r.width}x${r.height}|${JSON.stringify(n.mask)}|${n.vectorMask ? 'v' : ''}`;
    const hit = rc.res.effectCache.get(n.id);
    if (hit && hit.key === cacheKey) return { canvas: hit.canvas, ctx: ctx2d(hit.canvas), x: r.x, y: r.y, w: r.width, h: r.height };
  }
  const L = newLayer(rc, r);
  if (!L) return null;
  const origin = { x: r.x, y: r.y };
  if (n.type === 'group') renderChildren(rc, L.ctx, n.children, world, origin);
  else {
    L.ctx.save();
    setT(L.ctx, deviceMatrix(rc, world, origin));
    drawContent(rc, L.ctx, n, world, origin);
    L.ctx.restore();
  }
  applyMasks(rc, L, n, world);
  if (hasEffects) {
    const img = L.ctx.getImageData(0, 0, L.w, L.h);
    const out = applyEffectChain({ width: L.w, height: L.h, channels: 4, data: img.data }, n.effects, meanScale(dev), fill);
    L.ctx.putImageData(new ImageData(new Uint8ClampedArray(out.data), L.w, L.h), 0, 0);
    rc.res.effectCache.set(n.id, { key: cacheKey, canvas: L.canvas, x: r.x, y: r.y });
  }
  return L;
}

function applyMasks(rc: RC, L: Layer, n: SceneNode, world: Mat): void {
  const origin = { x: L.x, y: L.y };
  const dev = deviceMatrix(rc, world, origin);
  if (n.vectorMask?.enabled) {
    const ctx = L.ctx;
    ctx.save();
    setT(ctx, dev);
    ctx.globalCompositeOperation = n.vectorMask.inverted ? 'destination-out' : 'destination-in';
    ctx.fillStyle = '#000';
    ctx.beginPath();
    tracePath(ctx, n.vectorMask.geometry);
    ctx.fill(n.vectorMask.geometry.fillRule);
    ctx.restore();
  }
  const m = n.mask;
  if (m?.enabled) {
    const mc = rc.res.rasterCanvas(m.rasterId, m.inverted ? 'mask-inverted' : 'mask');
    if (!mc) {
      rc.warnings.add('A layer mask is missing its pixel data.');
      return;
    }
    const outside = m.inverted ? 255 - m.outside : m.outside;
    const M = createCanvas(L.w, L.h);
    const mx = ctx2d(M);
    if (outside) {
      mx.fillStyle = '#000';
      mx.fillRect(0, 0, L.w, L.h);
      setT(mx, dev);
      mx.clearRect(m.x, m.y, m.width, m.height);
    }
    setT(mx, dev);
    mx.imageSmoothingEnabled = true;
    mx.drawImage(mc as CanvasImageSource, m.x, m.y, m.width, m.height);
    L.ctx.save();
    L.ctx.setTransform(1, 0, 0, 1, 0, 0);
    L.ctx.globalCompositeOperation = 'destination-in';
    L.ctx.drawImage(M as CanvasImageSource, 0, 0);
    L.ctx.restore();
  }
  if (n.opacityMask?.enabled) applyOpacityMask(rc, L, n.opacityMask, world);
}

/**
 * Opacity mask: the mask artwork (in the object's local space) drawn over
 * black (Clip) or white into a canvas the size of the layer; the layer's
 * alpha is multiplied by its luminance (see ./opacityMask).
 */
function applyOpacityMask(rc: RC, L: Layer, om: OpacityMask, world: Mat): void {
  const root = om.nodes[om.rootId];
  const M = createCanvas(L.w, L.h);
  const mx = ctx2d(M);
  mx.fillStyle = om.clip ? '#000' : '#fff';
  mx.fillRect(0, 0, L.w, L.h);
  if (root?.type === 'group') {
    const mrc: RC = { ...rc, doc: { ...rc.doc, nodes: om.nodes }, dimPath: undefined, undimmed: true, opts: { ...rc.opts, hide: undefined } };
    renderChildren(mrc, mx, root.children, world, { x: L.x, y: L.y });
  }
  const md = mx.getImageData(0, 0, L.w, L.h);
  const ld = L.ctx.getImageData(0, 0, L.w, L.h);
  multiplyByLuminance(ld.data, md.data, om.inverted);
  L.ctx.putImageData(ld, 0, 0);
}

/** Clipping mask group: clipped layers composite onto the base's pixels and inherit its alpha exactly. */
function renderClipGroup(rc: RC, target: Ctx2D, base: SceneNode, clipped: SceneNode[], parentWorld: Mat, origin: Origin): void {
  const world = multiply(parentWorld, base.transform);
  const r = layerBounds(rc, base, world);
  if (!r) return;
  const L = newLayer(rc, r);
  if (!L) return;
  const lo = { x: r.x, y: r.y };
  if (base.type === 'group') renderChildren(rc, L.ctx, base.children, world, lo);
  else {
    L.ctx.save();
    setT(L.ctx, deviceMatrix(rc, world, lo));
    drawContent(rc, L.ctx, base, world, lo);
    L.ctx.restore();
  }
  applyMasks(rc, L, base, world);
  // make the base opaque, composite clipped content with blend modes, then restore base alpha
  const img = L.ctx.getImageData(0, 0, L.w, L.h);
  const alpha = new Uint8ClampedArray(L.w * L.h);
  for (let i = 0, p = 0; i < img.data.length; i += 4, p++) {
    alpha[p] = img.data[i + 3];
    img.data[i + 3] = 255;
  }
  L.ctx.putImageData(img, 0, 0);
  for (const c of clipped) renderNode(rc, L.ctx, c, parentWorld, lo);
  const out = L.ctx.getImageData(0, 0, L.w, L.h);
  for (let i = 0, p = 0; i < out.data.length; i += 4, p++) out.data[i + 3] = alpha[p];
  L.ctx.putImageData(out, 0, 0);
  if (base.effects.some((e) => e.enabled) || (base.fillOpacity ?? 1) < 1) {
    const eff = applyEffectChain({ width: L.w, height: L.h, channels: 4, data: out.data }, base.effects, meanScale(multiply(rc.opts.view, world)), base.fillOpacity ?? 1);
    L.ctx.putImageData(new ImageData(new Uint8ClampedArray(eff.data), L.w, L.h), 0, 0);
  }
  drawComposited(target, L.canvas, L.w, L.h, L.x - origin.x, L.y - origin.y, base.opacity, base.blendMode, ditherAnchor(rc, world, origin));
}

/** Adjustment layer: recolours everything already composited beneath it in the same group. */
function applyAdjustmentLayer(rc: RC, target: Ctx2D, n: AdjustmentNode, parentWorld: Mat, origin: Origin): void {
  const W = target.canvas.width, H = target.canvas.height;
  if (!W || !H) return;
  const src = target.getImageData(0, 0, W, H);
  const adj = new Uint8ClampedArray(src.data);
  applyAdjustment(adj, n.adjustment);
  const T = createCanvas(W, H);
  const tx = ctx2d(T);
  tx.putImageData(new ImageData(adj, W, H), 0, 0);
  const world = multiply(parentWorld, n.transform);
  applyMasks(rc, { canvas: T, ctx: tx, x: origin.x, y: origin.y, w: W, h: H }, n, world);
  drawComposited(target, T, W, H, 0, 0, n.opacity, n.blendMode);
}

export function paintToStyle(ctx: Ctx2D, paint: Paint, res: RenderResources): string | CanvasGradient | CanvasPattern | null {
  switch (paint.type) {
    case 'none':
      return null;
    case 'solid':
      return cssColor(paint.color);
    case 'linear': {
      const g = ctx.createLinearGradient(paint.x1, paint.y1, paint.x2, paint.y2);
      for (const s of renderStops(paint.stops)) g.addColorStop(Math.max(0, Math.min(1, s.offset)), cssColor(s.color));
      return g;
    }
    case 'radial': {
      const g = ctx.createRadialGradient(paint.fx, paint.fy, 0, paint.cx, paint.cy, Math.max(0.0001, paint.r));
      for (const s of renderStops(paint.stops)) g.addColorStop(Math.max(0, Math.min(1, s.offset)), cssColor(s.color));
      return g;
    }
    case 'pattern': {
      const img = res.image(paint.assetId);
      if (!img) return null;
      const p = ctx.createPattern(img as CanvasImageSource, 'repeat');
      if (!p) return null;
      const m = compose(translate(paint.offsetX, paint.offsetY), [Math.cos(paint.rotation), Math.sin(paint.rotation), -Math.sin(paint.rotation), Math.cos(paint.rotation), 0, 0], scaling(paint.scale));
      p.setTransform(new DOMMatrix([m[0], m[1], m[2], m[3], m[4], m[5]]));
      return p;
    }
  }
}

function pathOf(rc: RC, g: PathGeometry): Path2D {
  let p = rc.res.path2d.get(g);
  if (!p) {
    p = new Path2D();
    tracePath(p, g);
    rc.res.path2d.set(g, p);
  }
  return p;
}

const outlineCache = new WeakMap<object, PathGeometry>();

function drawPath(rc: RC, ctx: Ctx2D, n: PathNode): void {
  const op0 = ctx.globalCompositeOperation;
  // the Appearance stack (v20): fills and strokes bottom to top, each on its own outline and in its own blend mode
  for (const layer of paintStack(n)) {
    const p = layer.paint;
    if (!p.enabled) continue;
    ctx.globalCompositeOperation = p.blendMode && p.blendMode !== 'normal' ? blendOp(p.blendMode) : op0;
    const geo = paintGeometry(n, p);
    const path = pathOf(rc, geo);
    if (layer.kind === 'fill') {
      const st = paintToStyle(ctx, p.paint, rc.res);
      if (!st) continue;
      ctx.globalAlpha = p.opacity;
      ctx.fillStyle = st;
      ctx.fill(path, geo.fillRule);
      continue;
    }
    const s = layer.paint;
    if (s.width <= 0) continue;
    const st = paintToStyle(ctx, s.paint, rc.res);
    if (!st) continue;
    ctx.globalAlpha = s.opacity;
    // arrowheads: the line is shortened where a head sits on it, the heads are filled with the stroke's paint
    const arrows = hasArrowheads(s) ? cachedArrowParts(geo, s) : null;
    const line = arrows ? arrows.line : geo;
    if (arrows && arrows.heads.subpaths.length) {
      ctx.fillStyle = st;
      ctx.fill(pathOf(rc, arrows.heads), 'nonzero');
    }
    if (s.brush) {
      // a calligraphic brush: the area an elliptical nib sweeps along the line, filled
      ctx.fillStyle = st;
      ctx.fill(pathOf(rc, cachedCalligraphicOutline(line, s)), 'nonzero');
      continue;
    }
    if (s.widthProfile && s.widthProfile.length) {
      let outline = outlineCache.get(s);
      const key = line;
      if (!outline || (outline as PathGeometry & { _src?: object })._src !== key) {
        const prof = s.widthProfile.slice().sort((a, b) => a.t - b.t);
        const fn = (t: number) => {
          if (t <= prof[0].t) return prof[0].w * s.width;
          for (let i = 0; i < prof.length - 1; i++)
            if (t <= prof[i + 1].t) {
              const k = (t - prof[i].t) / Math.max(1e-9, prof[i + 1].t - prof[i].t);
              return (prof[i].w + (prof[i + 1].w - prof[i].w) * k) * s.width;
            }
          return prof[prof.length - 1].w * s.width;
        };
        outline = Object.assign(variableWidthOutline(line, fn), { _src: key });
        outlineCache.set(s, outline);
      }
      ctx.fillStyle = st;
      ctx.fill(pathOf(rc, outline), 'nonzero');
      continue;
    }
    const linePath = arrows ? pathOf(rc, line) : path;
    // dashes fitted to corners and ends: the dashes themselves, stroked solid (inside / outside still clip to the path)
    if (hasAlignedDashes(s)) strokePath(ctx, pathOf(rc, cachedAlignedDashes(line, s)), s, st, linePath);
    else strokePath(ctx, linePath, s, st);
  }
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = op0;
}

/** stroke `path`; `dashes`: it is already the dashes (draw it solid), clipped for inside / outside by `shape` */
function strokePath(ctx: Ctx2D, path: Path2D, s: Stroke, style: string | CanvasGradient | CanvasPattern, shape?: Path2D): void {
  ctx.strokeStyle = style;
  ctx.lineCap = s.cap;
  ctx.lineJoin = s.join;
  ctx.miterLimit = s.miterLimit;
  ctx.setLineDash(!shape && s.dash.length ? s.dash : []);
  ctx.lineDashOffset = shape ? 0 : s.dashOffset;
  if (s.align === 'center') {
    ctx.lineWidth = s.width;
    ctx.stroke(path);
    return;
  }
  ctx.save();
  const clip = shape ?? path;
  if (s.align === 'inside') ctx.clip(clip, 'nonzero');
  else {
    const outside = new Path2D();
    outside.rect(-1e7, -1e7, 2e7, 2e7);
    outside.addPath(clip);
    ctx.clip(outside, 'evenodd');
  }
  ctx.lineWidth = s.width * 2;
  ctx.stroke(path);
  ctx.restore();
}

const glyphPaths = new WeakMap<OTFace, Map<number, Path2D>>();

/** a glyph outline of a font file (font units, y downwards) */
export function glyphPath(face: OTFace, id: number): Path2D {
  let m = glyphPaths.get(face);
  if (!m) glyphPaths.set(face, (m = new Map()));
  let p = m.get(id);
  if (!p) {
    p = new Path2D(face.pathData(id));
    if (m.size > 5000) m.clear();
    m.set(id, p);
  }
  return p;
}

/** a cluster shaped with OpenType features: its glyphs' outlines from the font file */
function drawShaped(ctx: Ctx2D, g: Glyph): void {
  const ot = g.ot!, s = g.style, k = s.fontSize / ot.face.upm;
  ctx.save();
  ctx.translate(g.x, g.y);
  if (g.rotation) ctx.rotate(g.rotation);
  ctx.scale(s.horizontalScale, s.verticalScale);
  for (const gl of ot.glyphs) {
    ctx.save();
    ctx.translate(gl.x, 0);
    ctx.scale(k, k);
    ctx.fill(glyphPath(ot.face, gl.id), 'nonzero');
    ctx.restore();
  }
  ctx.restore();
}

function drawText(rc: RC, ctx: Ctx2D, n: TextNode): void {
  const layout = cachedLayout(n, rc.res.measurer);
  if ('fontKerning' in ctx) (ctx as CanvasRenderingContext2D).fontKerning = 'none';
  ctx.textBaseline = 'alphabetic';
  for (const line of layout.lines) {
    if (n.mode === 'area' && line.baseline + line.descent > n.boxHeight + 0.5 && line !== layout.lines[0]) break;
    for (const g of line.glyphs) {
      if (g.text === '\n') continue;
      const s = g.style;
      const color = rc.mono ? OUTLINE_INK : cssColor(s.color);
      if (g.ot && !g.isSpace) {
        ctx.fillStyle = color;
        drawShaped(ctx, g);
      } else if (!g.isSpace) {
        ctx.font = cssFont(s);
        ctx.fillStyle = color;
        if (g.rotation || s.horizontalScale !== 1 || s.verticalScale !== 1) {
          ctx.save();
          ctx.translate(g.x, g.y);
          if (g.rotation) ctx.rotate(g.rotation);
          ctx.scale(s.horizontalScale, s.verticalScale);
          ctx.fillText(g.text, 0, 0);
          ctx.restore();
        } else ctx.fillText(g.text, g.x, g.y);
      }
      if ((s.underline || s.strikethrough) && !g.vertical) {
        const th = Math.max(0.5, s.fontSize / 15);
        ctx.save();
        ctx.translate(g.x, g.y);
        if (g.rotation) ctx.rotate(g.rotation);
        ctx.fillStyle = color;
        if (s.underline) ctx.fillRect(0, s.fontSize * 0.12, g.advance, th);
        if (s.strikethrough) ctx.fillRect(0, -s.fontSize * 0.3, g.advance, th);
        ctx.restore();
      }
    }
  }
}

function drawContent(rc: RC, ctx: Ctx2D, n: SceneNode, _world: Mat, _origin: Origin): void {
  switch (n.type) {
    case 'path':
      drawPath(rc, ctx, n);
      return;
    case 'text':
      drawText(rc, ctx, n);
      return;
    case 'image': {
      const img = rc.res.image(n.assetId);
      if (!img) {
        // decoding or missing: draw a neutral placeholder so layout is visible
        ctx.fillStyle = 'rgba(128,128,128,0.25)';
        ctx.fillRect(0, 0, n.width, n.height);
        if (rc.res.images.get(n.assetId)?.status === 'error') rc.warnings.add(`Image “${n.name}” could not be decoded.`);
        return;
      }
      ctx.imageSmoothingEnabled = n.smoothing;
      ctx.imageSmoothingQuality = 'high';
      if (n.crop) ctx.drawImage(img as CanvasImageSource, n.crop.x, n.crop.y, n.crop.width, n.crop.height, 0, 0, n.crop.width, n.crop.height);
      else ctx.drawImage(img as CanvasImageSource, 0, 0, n.width, n.height);
      return;
    }
    case 'raster': {
      const c = rc.opts.rasterOverride?.get(n.rasterId) ?? rc.res.rasterCanvas(n.rasterId);
      if (!c) {
        rc.warnings.add(`Pixel data for “${n.name}” is not loaded.`);
        return;
      }
      const t = ctx.getTransform();
      // smooth when minifying, show crisp pixels when zoomed in (≥ 200 %)
      ctx.imageSmoothingEnabled = Math.sqrt(Math.abs(t.a * t.d - t.b * t.c)) < 2;
      ctx.drawImage(c as CanvasImageSource, 0, 0);
      return;
    }
    case 'group':
    case 'adjustment':
      return;
  }
}

export interface RasterExportOptions {
  region: Rect;
  /** output px per document px */
  scale: number;
  /** artboard backgrounds to draw (false = transparent export) */
  backgrounds: boolean | Set<ID>;
  /** solid matte under everything (JPEG has no alpha) */
  matte?: RGBA | null;
}

/** Render a world region to a new canvas (used by PNG/JPEG/WebP export and thumbnails). */
export function renderRegion(doc: FormativeDocument, res: RenderResources, o: RasterExportOptions): { canvas: AnyCanvas; warnings: string[] } {
  const w = Math.max(1, Math.round(o.region.width * o.scale));
  const h = Math.max(1, Math.round(o.region.height * o.scale));
  if (w * h > 16384 * 16384) throw new RangeError(`Export size ${w}×${h} exceeds the supported maximum.`);
  const canvas = createCanvas(w, h);
  const ctx = ctx2d(canvas);
  if (o.matte) {
    ctx.fillStyle = cssColor(o.matte);
    ctx.fillRect(0, 0, w, h);
  }
  const view = compose(scaling(w / o.region.width, h / o.region.height), translate(-o.region.x, -o.region.y));
  const r = renderScene(ctx, doc, res, { view, width: w, height: h, backgrounds: o.backgrounds });
  return { canvas, warnings: r.warnings };
}

export function artboardRegion(ab: Artboard): Rect {
  return { x: ab.x, y: ab.y, width: ab.width, height: ab.height };
}
