import type { EditorEngine } from '../engine';
import type { Adjustment, AdjustmentNode, Effect, EffectBody, FormativeDocument, ID, SceneNode, GroupNode, BlendMode, RasterNode } from '../../core/document/types';
import type { DocSession } from '../session';
import { createAdjustmentLayer, createGroup, defaultAdjustment } from '../../core/document/factory';
import { ancestors, removeNodes, updateNode, groupNodes, reorder, type ReorderOp, cloneSubtrees, insertSubtree, topLevelOnly, sortByRenderOrder, insertNode, isEffectivelyLocked } from '../../core/document/tree';
import { newId } from '../../core/document/ids';
import { translate, multiply, invert, IDENTITY } from '../../core/geometry/matrix';
import { cloneRasterResources } from './resources';
import { deleteSelectedAnchors } from '../../tools/pathTools';
import { paintTarget, registerRaster, makeMaskFor, selectionSampler, maskWorldMatrix, reportPaintError } from './raster';
import { clearSurface, fillSurface, replacePixels } from '../../engine/raster/brush';
import { Surface, grayToRgba, rgbaToGray } from '../../engine/raster/surface';
import { QUICK_MASK_PREVIEW } from '../preview';
import { filterById, runAdjustment } from '../../features/filterRegistry';
import { worldMatrix, parentWorldMatrix } from '../../core/document/tree';
import type { RGBA } from '../../core/document/types';
import { ungroupKeepingLive } from './live';

/** Delete on selected anchors breaks the path (Illustrator) or bridges the gap; unset, it follows the keyboard preset. */
export function anchorDeleteSplits(engine: EditorEngine): boolean {
  return engine.state.options.direct?.deleteSplits ?? engine.state.keymap.preset === 'illustrator';
}

export function deleteSelection(engine: EditorEngine): void {
  const s = engine.requireActive();
  if (s.pathEdit?.points.length && deleteSelectedAnchors(s, anchorDeleteSplits(engine))) return;
  if (s.rasterSelection) {
    // Delete with a pixel selection clears pixels (Photoshop behaviour)
    try {
      const t = paintTarget(s);
      s.begin('history.clearPixels');
      s.addEffect(clearSurface(t.surface, selectionSampler(s, t.surfaceToWorld), t.isMask ? 0 : 0));
      s.commit();
      return;
    } catch (e) {
      if (s.inTransaction) s.cancel();
      if (!s.selection.length) {
        reportPaintError(engine, e);
        return;
      }
    }
  }
  const ids = topLevelOnly(s.doc, s.selection).filter((id) => !isEffectivelyLocked(s.doc, id));
  if (!ids.length) {
    if (s.selection.length) engine.toast('warning', 'error.layerLocked');
    return;
  }
  s.execute('history.delete', (doc) => removeNodes(doc, ids));
  s.setSelection([]);
}

/**
 * Copies of `ids` (whole subtrees, pixel data included), each placed directly
 * above its original. Used inside a transaction; returns the copies' ids in
 * the same order.
 */
export function duplicateInDoc(s: DocSession, doc: FormativeDocument, ids: ID[], offset = 0): { doc: FormativeDocument; ids: ID[] } {
  let d = doc;
  const out: ID[] = [];
  const { roots } = cloneSubtrees(d, ids);
  roots.forEach((list, i) => {
    const src = d.nodes[ids[i]];
    const parent = src.parent ?? d.rootId;
    const p = d.nodes[parent] as GroupNode;
    const rootCopy = list[0];
    rootCopy.name = `${src.name} copy`;
    if (offset) {
      const pinv = invert(parentWorldMatrix(d, src.id)) ?? IDENTITY;
      rootCopy.transform = multiply(pinv, multiply(translate(offset, offset), worldMatrix(d, src.id)));
    }
    d = cloneRasterResources(s, d, list);
    d = insertSubtree(d, list, parent, p.children.indexOf(src.id) + 1);
    out.push(rootCopy.id);
  });
  return { doc: d, ids: out };
}

export function duplicateSelection(engine: EditorEngine, offset = 10): ID[] {
  const s = engine.requireActive();
  const ids = sortByRenderOrder(s.doc, topLevelOnly(s.doc, s.selection));
  if (!ids.length) throw new Error('error.nothingSelected');
  let out: ID[] = [];
  s.execute('history.duplicate', (doc) => {
    const r = duplicateInDoc(s, doc, ids, offset);
    out = r.ids;
    return r.doc;
  });
  s.setSelection(out);
  return out;
}

export function groupSelection(engine: EditorEngine): ID {
  const s = engine.requireActive();
  const ids = engine.editableSelection();
  if (!ids.length) throw new Error('error.nothingSelected');
  const r = s.execute<ID>('history.group', (doc) => {
    const g = groupNodes(doc, ids);
    return { doc: g.doc, result: g.groupId };
  })!;
  s.setSelection([r]);
  return r;
}

export function ungroupSelection(engine: EditorEngine): void {
  const s = engine.requireActive();
  const groups = engine.editableSelection().filter((id) => s.doc.nodes[id]?.type === 'group');
  if (!groups.length) throw new Error('error.noGroup');
  const kids: ID[] = [];
  s.execute('history.ungroup', (doc) => {
    let d = doc;
    for (const g of groups) {
      // a live Repeat / Blend is expanded first, so ungrouping never hides its copies
      const r = ungroupKeepingLive(d, g, s.res.measurer);
      d = r.doc;
      kids.push(...r.childIds);
    }
    return d;
  });
  s.setSelection(kids);
}

export function reorderSelection(engine: EditorEngine, op: ReorderOp): void {
  const s = engine.requireActive();
  const ids = engine.editableSelection();
  if (!ids.length) return;
  s.execute(`history.arrange.${op}`, (doc) => reorder(doc, ids, op));
}

export function setNodeProps(engine: EditorEngine, ids: ID[], patch: Partial<Pick<SceneNode, 'visible' | 'locked' | 'opacity' | 'blendMode' | 'name' | 'clipped' | 'fillOpacity'>>, coalesce?: string): void {
  const s = engine.requireActive();
  if (!ids.length) return;
  if (patch.opacity !== undefined) patch.opacity = Math.max(0, Math.min(1, patch.opacity));
  if (patch.fillOpacity !== undefined) patch.fillOpacity = Math.max(0, Math.min(1, Number.isFinite(patch.fillOpacity) ? patch.fillOpacity : 1));
  s.execute('history.layerProps', (doc) => {
    let d = doc;
    for (const id of ids) if (d.nodes[id]) d = updateNode(d, id, patch);
    return d;
  }, coalesce);
}

/** What the last Alt+click on an eye hid, so the next one on the same layer can bring it back. */
let solo: { session: DocSession; id: ID; hidden: ID[] } | null = null;

/**
 * Alt+click on a layer's eye (Photoshop, Illustrator): show only that layer —
 * its siblings and its groups' siblings are hidden, it and its groups shown.
 * The same again shows what that hid. One undo step each.
 */
export function soloVisibility(engine: EditorEngine, id: ID): void {
  const s = engine.requireActive();
  if (!s.doc.nodes[id]) return;
  if (solo && solo.session === s && solo.id === id) {
    const back = solo.hidden.filter((h) => s.doc.nodes[h]);
    solo = null;
    setNodeProps(engine, back, { visible: true });
    return;
  }
  const keep = new Set([id, ...ancestors(s.doc, id)]);
  const hide: ID[] = [];
  for (const k of keep) {
    const p = s.doc.nodes[k].parent;
    if (!p) continue;
    for (const c of (s.doc.nodes[p] as GroupNode).children) if (!keep.has(c) && s.doc.nodes[c].visible) hide.push(c);
  }
  const show = [...keep].filter((k) => k !== s.doc.rootId && !s.doc.nodes[k].visible);
  s.execute('history.layerProps', (doc) => {
    let d = doc;
    for (const h of hide) d = updateNode(d, h, { visible: false });
    for (const k of show) d = updateNode(d, k, { visible: true });
    return d;
  });
  solo = { session: s, id, hidden: hide };
}

/** Pass Through on/off for the selected groups. */
export function setPassThrough(engine: EditorEngine, on: boolean): void {
  const s = engine.requireActive();
  const ids = engine.editableSelection().filter((id) => s.doc.nodes[id]?.type === 'group');
  if (!ids.length) throw new Error('error.noGroup');
  s.execute('history.layerProps', (doc) => ids.reduce((d, id) => updateNode<GroupNode>(d, id, { passThrough: on }), doc));
}

export function setBlendMode(engine: EditorEngine, mode: BlendMode): void {
  setNodeProps(engine, engine.editableSelection(), { blendMode: mode });
}

export function toggleClipping(engine: EditorEngine): void {
  const s = engine.requireActive();
  const ids = engine.editableSelection();
  if (!ids.length) throw new Error('error.nothingSelected');
  const on = !s.doc.nodes[ids[0]].clipped;
  setNodeProps(engine, ids, { clipped: on });
}

export function newGroup(engine: EditorEngine): ID {
  const g = createGroup('Group');
  engine.addNodes('history.newGroup', [g]);
  return g.id;
}

// ── layer masks (§8.1) ─────────────────────────────────────────────────────

export function addLayerMask(engine: EditorEngine, mode: 'reveal' | 'hide' | 'selection'): void {
  const s = engine.requireActive();
  const id = s.activeLayer ?? s.selection[s.selection.length - 1];
  const n = id ? s.doc.nodes[id] : undefined;
  if (!n) throw new Error('error.nothingSelected');
  if (n.mask) throw new Error('error.hasMask');
  const fill = mode === 'hide' ? 0 : 255;
  const { surface, mask } = makeMaskFor(s, n, fill as 0 | 255);
  if (mode === 'selection') {
    if (!s.rasterSelection) throw new Error('error.noPixelSelection');
    const sel = s.rasterSelection;
    const m = multiplyMask(maskWorldMatrix(s, { ...n, mask: { ...mask, rasterId: '' } }));
    const buf = new Uint8ClampedArray(surface.width * surface.height);
    for (let y = 0; y < surface.height; y++)
      for (let x = 0; x < surface.width; x++) {
        const wx = m[0] * (x + 0.5) + m[2] * (y + 0.5) + m[4];
        const wy = m[1] * (x + 0.5) + m[3] * (y + 0.5) + m[5];
        buf[y * surface.width + x] = sel.sample(wx, wy);
      }
    surface.fromBuffer({ width: surface.width, height: surface.height, channels: 1, data: buf });
    mask.outside = 0;
  }
  s.execute('history.addMask', (doc) => {
    const r = registerRaster(s, doc, surface);
    return updateNode(r.doc, n.id, { mask: { ...mask, rasterId: r.id } });
  });
  s.maskTarget = true;
  s.touch();
}

function multiplyMask(m: ReturnType<typeof maskWorldMatrix>) {
  return m;
}

export function deleteLayerMask(engine: EditorEngine): void {
  const s = engine.requireActive();
  const ids = engine.layerTargets().filter((id) => s.doc.nodes[id]?.mask);
  if (!ids.length) throw new Error('error.noMask');
  s.execute('history.deleteMask', (doc) => {
    let d = doc;
    for (const id of ids) d = updateNode(d, id, { mask: null });
    return d;
  });
  s.maskTarget = false;
}

export function patchLayerMask(engine: EditorEngine, patch: Partial<{ enabled: boolean; inverted: boolean }>): void {
  const s = engine.requireActive();
  const ids = engine.layerTargets().filter((id) => s.doc.nodes[id]?.mask);
  if (!ids.length) throw new Error('error.noMask');
  s.execute(patch.enabled !== undefined ? 'history.toggleMask' : 'history.invertMask', (doc) => {
    let d = doc;
    for (const id of ids) d = updateNode(d, id, (n) => ({ mask: { ...n.mask!, ...patch } }));
    return d;
  });
}

/** Apply mask: bake mask into pixel alpha (raster layers only; destructive, undoable). */
export function applyLayerMask(engine: EditorEngine): void {
  const s = engine.requireActive();
  const id = engine.layerTargets().find((x) => s.doc.nodes[x]?.mask && s.doc.nodes[x]?.type === 'raster');
  if (!id) throw new Error('error.applyMaskRaster');
  const n = s.doc.nodes[id] as RasterNode;
  const surf = s.res.rasters.get(n.rasterId)!;
  const maskSurf = s.res.rasters.get(n.mask!.rasterId)!;
  const m = n.mask!;
  const buf = surf.toBuffer();
  for (let y = 0; y < surf.height; y++)
    for (let x = 0; x < surf.width; x++) {
      const mx = x - m.x, my = y - m.y;
      let v = mx >= 0 && my >= 0 && mx < maskSurf.width && my < maskSurf.height ? maskSurf.getPixel(mx, my)[0] : m.outside;
      if (m.inverted) v = 255 - v;
      const o = (y * surf.width + x) * 4 + 3;
      buf.data[o] = (buf.data[o] * v) / 255;
    }
  s.begin('history.applyMask');
  s.addEffect(replacePixels(surf, buf.data));
  s.update((doc) => updateNode(doc, id, { mask: null }));
  s.commit();
  s.maskTarget = false;
}

export function setMaskTarget(engine: EditorEngine, id: ID, mask: boolean): void {
  const s = engine.requireActive();
  s.setSelection([id]);
  s.maskTarget = mask && !!s.doc.nodes[id]?.mask;
  s.touch();
}

// ── adjustment layers & effects (§8.4, §46) ────────────────────────────────

export function addAdjustmentLayer(engine: EditorEngine, kind: Adjustment['kind']): ID {
  const n = createAdjustmentLayer(defaultAdjustment(kind));
  engine.addNodes('history.addAdjustment', [n]);
  return n.id;
}

export function updateAdjustment(engine: EditorEngine, id: ID, adjustment: Adjustment): void {
  const s = engine.requireActive();
  s.execute('history.editAdjustment', (doc) => updateNode<AdjustmentNode>(doc, id, { adjustment }), `adj:${id}`);
}

export function defaultEffect(type: Effect['type']): EffectBody {
  switch (type) {
    case 'gaussianBlur':
      return { type, radius: 4 };
    case 'feather':
      return { type, radius: 10 };
    case 'motionBlur':
      return { type, angle: 0, distance: 12 };
    case 'dropShadow':
      return { type, dx: 6, dy: 8, blur: 8, color: { r: 0, g: 0, b: 0, a: 1 }, opacity: 0.45 };
    case 'outerGlow':
      return { type, blur: 10, color: { r: 255, g: 220, b: 120, a: 1 }, opacity: 0.8 };
    case 'noise':
      return { type, amount: 8, monochrome: true, seed: 7 };
    case 'unsharpMask':
      return { type, amount: 80, radius: 1.5, threshold: 0 };
    case 'adjustment':
      return { type, adjustment: defaultAdjustment('hueSaturation') };
    case 'innerShadow':
      return { type, dx: 4, dy: 4, blur: 6, choke: 0, color: { r: 0, g: 0, b: 0, a: 1 }, opacity: 0.6 };
    case 'innerGlow':
      return { type, blur: 8, choke: 0, source: 'edge', color: { r: 255, g: 240, b: 190, a: 1 }, opacity: 0.75 };
    case 'bevel':
      return { type, style: 'inner', direction: 'up', depth: 100, size: 6, soften: 0, angle: 120, altitude: 30, highlight: { r: 255, g: 255, b: 255, a: 1 }, highlightOpacity: 0.75, shadow: { r: 0, g: 0, b: 0, a: 1 }, shadowOpacity: 0.75 };
    case 'layerStroke':
      return { type, size: 3, position: 'outside', color: { r: 0, g: 0, b: 0, a: 1 }, opacity: 1 };
    case 'colorOverlay':
      return { type, color: { r: 230, g: 57, b: 70, a: 1 }, opacity: 1 };
    case 'gradientOverlay':
      return { type, stops: [{ offset: 0, color: { r: 0, g: 0, b: 0, a: 1 } }, { offset: 1, color: { r: 255, g: 255, b: 255, a: 1 } }], angle: 90, style: 'linear', reverse: false, opacity: 1 };
    case 'satin':
      return { type, dx: 8, dy: 8, blur: 10, invert: true, color: { r: 0, g: 0, b: 0, a: 1 }, opacity: 0.5 };
  }
}

export function addEffect(engine: EditorEngine, type: Effect['type']): void {
  const s = engine.requireActive();
  const ids = engine.editableSelection().filter((id) => s.doc.nodes[id]?.type !== 'adjustment');
  if (!ids.length) throw new Error('error.nothingSelected');
  s.execute('history.addEffect', (doc) => {
    let d = doc;
    for (const id of ids) d = updateNode(d, id, (n) => ({ effects: [...n.effects, { id: newId('fx'), enabled: true, ...defaultEffect(type) } as Effect] }));
    return d;
  });
}

export function updateEffect(engine: EditorEngine, nodeId: ID, effectId: ID, patch: Partial<Effect> | null): void {
  const s = engine.requireActive();
  s.execute(patch ? 'history.editEffect' : 'history.removeEffect', (doc) =>
    updateNode(doc, nodeId, (n) => ({ effects: patch ? n.effects.map((e) => (e.id === effectId ? ({ ...e, ...patch } as Effect) : e)) : n.effects.filter((e) => e.id !== effectId) })),
    patch ? `fx:${effectId}` : undefined,
  );
}

export function moveEffect(engine: EditorEngine, nodeId: ID, effectId: ID, dir: -1 | 1): void {
  const s = engine.requireActive();
  s.execute('history.reorderEffect', (doc) =>
    updateNode(doc, nodeId, (n) => {
      const fx = n.effects.slice();
      const i = fx.findIndex((e) => e.id === effectId);
      const j = i + dir;
      if (i < 0 || j < 0 || j >= fx.length) return {};
      [fx[i], fx[j]] = [fx[j], fx[i]];
      return { effects: fx };
    }),
  );
}

// ── destructive pixel operations (§9) ──────────────────────────────────────

/** Apply a computed buffer to the paint target as one undoable step (respects the pixel selection). */
export function commitPixels(engine: EditorEngine, label: string, data: Uint8ClampedArray, rasterId?: string): void {
  const s = engine.requireActive();
  const t = paintTarget(s);
  if (rasterId && (t.quickMask ? QUICK_MASK_PREVIEW : t.isMask ? (t.node.mask?.rasterId ?? '') : (t.node as RasterNode).rasterId) !== rasterId) throw new Error('error.targetChanged');
  s.begin(label);
  s.addEffect(replacePixels(t.surface, data, selectionSampler(s, t.surfaceToWorld)));
  s.commit();
}

export function applyFilterNow(engine: EditorEngine, filterId: string, params: Record<string, number | boolean | string>): void {
  const s = engine.requireActive();
  const t = paintTarget(s);
  // the Quick Mask runs filters as a gray image (a blur softens the selection's edge); layer masks do not yet
  if (t.isMask && !t.quickMask) throw new Error('error.filterOnMask');
  const f = filterById(filterId);
  if (!f) throw new Error(`Unknown filter ${filterId}`);
  const out = f.run(grayToRgba(t.surface.toBuffer()), params);
  commitPixels(engine, `history.filter`, t.isMask ? rgbaToGray(out).data : out.data);
}

export function applyAdjustmentNow(engine: EditorEngine, adj: Adjustment): void {
  const s = engine.requireActive();
  const t = paintTarget(s);
  if (t.isMask && !t.quickMask) throw new Error('error.filterOnMask');
  const out = runAdjustment(grayToRgba(t.surface.toBuffer()), adj);
  commitPixels(engine, 'history.adjust', t.isMask ? rgbaToGray(out).data : out.data);
}

export function fillPixels(engine: EditorEngine, color: RGBA): void {
  const s = engine.requireActive();
  const t = paintTarget(s);
  s.begin('history.fillPixels');
  if (t.isMask) {
    const v = Math.round(0.299 * color.r + 0.587 * color.g + 0.114 * color.b);
    s.addEffect(clearSurface(t.surface, selectionSampler(s, t.surfaceToWorld), v));
  } else s.addEffect(fillSurface(t.surface, color, selectionSampler(s, t.surfaceToWorld)));
  s.commit();
}

/** Copy selected pixels into a new layer (Ctrl+J with a pixel selection). */
export function layerViaCopy(engine: EditorEngine): ID {
  const s = engine.requireActive();
  const t = paintTarget(s);
  if (t.isMask || t.node.type !== 'raster') throw new Error('error.noPixelLayer');
  const src = t.surface;
  const sel = selectionSampler(s, t.surfaceToWorld);
  const ns = new Surface(src.width, src.height);
  const buf = src.toBuffer();
  if (sel) for (let y = 0; y < src.height; y++) for (let x = 0; x < src.width; x++) buf.data[(y * src.width + x) * 4 + 3] *= sel(x, y);
  ns.fromBuffer(buf);
  const n = t.node as RasterNode;
  let newId_ = '';
  s.execute('history.layerViaCopy', (doc) => {
    const r = registerRaster(s, doc, ns);
    const copy: RasterNode = { ...structuredClone(n), id: newId('n'), rasterId: r.id, name: `${n.name} copy`, mask: null, effects: [], rev: 0 };
    newId_ = copy.id;
    const p = r.doc.nodes[n.parent ?? r.doc.rootId] as GroupNode;
    return insertNode(r.doc, copy, p.id, p.children.indexOf(n.id) + 1);
  });
  s.setSelection([newId_]);
  return newId_;
}

export { worldMatrix };
