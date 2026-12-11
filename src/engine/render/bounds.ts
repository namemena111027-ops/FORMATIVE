import type { FormativeDocument, GroupNode, ID, SceneNode, TextNode } from '../../core/document/types';
import { type Mat, multiply, meanScale } from '../../core/geometry/matrix';
import { geometryBounds } from '../../core/geometry/path';
import { BoundsBuilder, type Rect, transformRect, inflateRect } from '../../core/geometry/rect';
import { worldMatrix } from '../../core/document/tree';
import { symbolView } from '../../core/document/symbols';
import { layerStylePadding } from './layerStyles';
import { liveView, type LiveView } from '../../core/document/live';
import { layoutText, type Measurer, type TextLayout } from '../text/layout';
import { displayGeometry, paintGeometry } from '../../core/document/pathEffects';
import { hasPaintEffects } from '../../core/document/appearance';
import type { PathNode } from '../../core/document/types';
import { arrowReach } from '../../core/geometry/arrowheads';

/**
 * Cache text layouts by node identity (layout is the expensive part of text
 * rendering) and the measurer's epoch: a font that finished loading changes
 * the layout of the same node.
 */
const layoutCache = new WeakMap<TextNode, { layout: TextLayout; epoch: number; m: Measurer }>();
export function cachedLayout(node: TextNode, m: Measurer): TextLayout {
  const epoch = m.epoch ?? 0;
  const hit = layoutCache.get(node);
  if (hit && hit.epoch === epoch && hit.m === m) return hit.layout;
  const layout = layoutText(node, m);
  layoutCache.set(node, { layout, epoch, m });
  return layout;
}

/** Geometric bounds of a group's real children in the group's local space (the "tile" of a live Repeat). */
function sourceBounds(doc: FormativeDocument, g: GroupNode, m: Measurer): Rect | null {
  const b = new BoundsBuilder();
  for (const c of g.children) {
    const cn = doc.nodes[c];
    if (!cn || !cn.visible) continue;
    const r = worldBounds(doc, c, m, false, cn.transform);
    if (r) b.addRect(r);
  }
  return b.rect();
}

/** The live Repeat / Blend view of a group (null for ordinary groups); see core/document/live. */
export function liveViewOf(doc: FormativeDocument, g: GroupNode, m: Measurer): LiveView | null {
  return g.live ? liveView(doc, g, () => sourceBounds(doc, g, m)) : null;
}

/** Local-space content bounds (no stroke/effects). */
export function localBounds(doc: FormativeDocument, node: SceneNode, m: Measurer): Rect | null {
  switch (node.type) {
    case 'path':
      return geometryBounds(node.geometry);
    case 'text': {
      const l = cachedLayout(node, m);
      if (node.mode === 'area') return { x: 0, y: 0, width: node.boxWidth, height: node.boxHeight };
      return l.bounds.width || l.bounds.height ? l.bounds : { x: 0, y: 0, width: 1, height: node.runs[0]?.style.fontSize ?? 12 };
    }
    case 'image':
      return node.crop ? { x: 0, y: 0, width: node.crop.width, height: node.crop.height } : { x: 0, y: 0, width: node.width, height: node.height };
    case 'raster':
      return { x: 0, y: 0, width: node.width, height: node.height };
    case 'adjustment':
      return null;
    case 'symbol': {
      const v = symbolView(doc, node);
      return v ? localBounds(v.doc, v.group, m) : null;
    }
    case 'group': {
      const lv = liveViewOf(doc, node, m);
      if (lv) return localBounds(lv.doc, lv.group, m);
      const b = new BoundsBuilder();
      for (const c of node.children) {
        const cn = doc.nodes[c];
        if (!cn || !cn.visible) continue;
        const lb = localBounds(doc, cn, m);
        if (lb) b.addRect(transformRect(lb, cn.transform));
      }
      return b.rect();
    }
  }
}

/** Extra paint extent beyond geometry: strokes and effects, in local units. */
export function paintPadding(node: SceneNode): number {
  let pad = 0;
  if (node.type === 'path')
    for (const s of node.strokes)
      if (s.enabled) {
        if (s.brush) {
          // a calligraphic nib reaches at most half the width from the line, whatever the alignment
          pad = Math.max(pad, s.width / 2 + 1, arrowReach(s) + 1);
          continue;
        }
        const w = s.width * (s.widthProfile ? Math.max(...s.widthProfile.map((p) => p.w), 1) : 1);
        const k = s.join === 'miter' ? Math.max(1, s.miterLimit / 2) : 1;
        pad = Math.max(pad, (s.align === 'outside' ? w : s.align === 'center' ? w / 2 : 0) * k + 1, arrowReach(s) + 1);
      }
  if (node.type === 'text') pad = Math.max(pad, (node.runs[0]?.style.fontSize ?? 12) * 0.3);
  return pad;
}

export function effectPadding(node: SceneNode): number {
  let pad = 0;
  for (const e of node.effects) {
    if (!e.enabled) continue;
    if (e.type === 'gaussianBlur') pad = Math.max(pad, e.radius * 3);
    else if (e.type === 'motionBlur') pad = Math.max(pad, e.distance);
    else if (e.type === 'dropShadow') pad = Math.max(pad, Math.hypot(e.dx, e.dy) + e.blur * 3);
    else if (e.type === 'outerGlow') pad = Math.max(pad, e.blur * 3);
  }
  return Math.max(pad, layerStylePadding(node.effects));
}

/**
 * How far around a region the effects read pixels from: at least the visual
 * padding, and more for effects that look at neighbours without drawing
 * outside the object (Feather blurs the coverage with σ = radius / 2.5;
 * Unsharp Mask blurs with its radius). A layer rendered for a small part of
 * the canvas must include this much context, or the edges of the part fade.
 */
export function effectContextPadding(node: SceneNode): number {
  let pad = effectPadding(node);
  for (const e of node.effects) {
    if (!e.enabled) continue;
    if (e.type === 'feather') pad = Math.max(pad, (e.radius / 2.5) * 3);
    else if (e.type === 'unsharpMask') pad = Math.max(pad, e.radius * 3);
  }
  return pad;
}

/** World-space visual bounds (incl. stroke, effects). */
export function worldBounds(doc: FormativeDocument, id: ID, m: Measurer, includePaint = true, worldM?: Mat): Rect | null {
  const node = doc.nodes[id];
  if (!node) return null;
  const wm = worldM ?? worldMatrix(doc, id);
  if (node.type === 'symbol') {
    const v = symbolView(doc, node);
    return v ? worldBounds(v.doc, id, m, includePaint, wm) : null;
  }
  if (node.type === 'group') {
    const lv = liveViewOf(doc, node, m);
    if (lv) return worldBounds(lv.doc, id, m, includePaint, wm);
    const b = new BoundsBuilder();
    for (const c of node.children) {
      const cn = doc.nodes[c];
      if (!cn || !cn.visible) continue;
      b.addRect(worldBounds(doc, c, m, includePaint, multiply(wm, cn.transform)));
    }
    const r = b.rect();
    if (r && includePaint) return inflateRect(r, effectPadding(node) * meanScale(wm));
    return r;
  }
  const lb = localBounds(doc, node, m);
  if (!lb) return null;
  if (node.type === 'path' && !includePaint) return geometryBounds(node.geometry, wm);
  const pad = includePaint ? paintPadding(node) + effectPadding(node) : 0;
  const base = node.type === 'path' ? drawnPathBounds(node, wm) : transformRect(lb, wm);
  if (!base) return null;
  return pad ? inflateRect(base, pad * meanScale(wm)) : base;
}

/** the drawn outline's bounds, with the outlines of fills and strokes that have vector effects of their own (v20) */
function drawnPathBounds(node: PathNode, wm: Mat): Rect | null {
  const base = geometryBounds(displayGeometry(node), wm);
  let b: BoundsBuilder | null = null;
  for (const p of [...node.fills, ...node.strokes])
    if (p.enabled && hasPaintEffects(p)) {
      b ??= new BoundsBuilder();
      b.addRect(geometryBounds(paintGeometry(node, p), wm));
    }
  if (!b) return base;
  b.addRect(base);
  return b.rect();
}
