import type { EditorEngine } from '../engine';
import type { AppearanceRef, Fill, ID, PaintBlendMode, PathEffect, PathNode, Stroke } from '../../core/document/types';
import type { PathEffectBody, PathEffectType } from '../../core/geometry/vectorEffects';
import { updateNode } from '../../core/document/tree';
import { newId } from '../../core/document/ids';
import { movedOrder, paintStack, refOf, storedOrder } from '../../core/document/appearance';
import { defaultPathEffect } from './pathEffects';

/**
 * The Appearance stack (spec 1.2, format v20): the drawing order of one
 * path's fills and strokes, and each one's own blend mode and vector effects.
 * Every edit is one undo step; value drags on one effect coalesce.
 */

function pathOf(engine: EditorEngine, nodeId: ID): PathNode {
  const n = engine.requireActive().doc.nodes[nodeId];
  if (n?.type !== 'path') throw new Error('error.needPath');
  return n;
}

type Paint = Fill | Stroke;

/** `n` with the fill or stroke `ref` replaced by fn(it) */
function patchPaint(n: PathNode, ref: AppearanceRef, fn: (p: Paint) => Paint): Partial<PathNode> {
  if (ref.kind === 'fill') return { fills: n.fills.map((f) => (f.id === ref.id ? (fn(f) as Fill) : f)) };
  return { strokes: n.strokes.map((s) => (s.id === ref.id ? (fn(s) as Stroke) : s)) };
}

function findPaint(n: PathNode, ref: AppearanceRef): Paint {
  const p = ref.kind === 'fill' ? n.fills.find((f) => f.id === ref.id) : n.strokes.find((s) => s.id === ref.id);
  if (!p) throw new Error('error.noPaint');
  return p;
}

/** move the layer at stack position `from` (0 = bottom, drawn first) to position `to` */
export function movePaintLayer(engine: EditorEngine, nodeId: ID, from: number, to: number): void {
  const n = pathOf(engine, nodeId);
  const count = paintStack(n).length;
  if (from === to || from < 0 || from >= count || to < 0 || to >= count) return;
  engine.requireActive().execute('history.appearanceOrder', (doc) => updateNode<PathNode>(doc, nodeId, (x) => ({ appearance: movedOrder(x, from, to) })));
}

/** a fill's or stroke's own blend mode (normal removes it) */
export function setPaintBlend(engine: EditorEngine, nodeId: ID, ref: AppearanceRef, mode: PaintBlendMode): void {
  findPaint(pathOf(engine, nodeId), ref);
  engine.requireActive().execute('history.paintBlend', (doc) =>
    updateNode<PathNode>(doc, nodeId, (x) =>
      patchPaint(x, ref, (p) => {
        const { blendMode: _old, ...rest } = p;
        return mode === 'normal' ? rest : { ...rest, blendMode: mode };
      }),
    ),
  );
}

/** Duplicate Selected Item: a copy of the fill or stroke, drawn just above it; returns the copy's id */
export function duplicatePaint(engine: EditorEngine, nodeId: ID, ref: AppearanceRef): ID {
  const n = pathOf(engine, nodeId);
  const src = findPaint(n, ref);
  const id = newId(ref.kind === 'fill' ? 'f' : 's');
  const copy = { ...structuredClone(src), id, ...(src.pathEffects ? { pathEffects: src.pathEffects.map((e) => ({ ...structuredClone(e), id: newId('vfx') })) } : {}) };
  engine.requireActive().execute('history.duplicatePaint', (doc) =>
    updateNode<PathNode>(doc, nodeId, (x) => {
      const stack = paintStack(x).map(refOf);
      const at = stack.findIndex((r) => r.kind === ref.kind && r.id === ref.id);
      const fills = ref.kind === 'fill' ? [...x.fills, copy as Fill] : x.fills;
      const strokes = ref.kind === 'stroke' ? [...x.strokes, copy as Stroke] : x.strokes;
      stack.splice(at + 1, 0, { kind: ref.kind, id });
      return { fills, strokes, appearance: storedOrder({ fills, strokes }, stack) };
    }),
  );
  return id;
}

/** add a vector effect to one fill or stroke (after its other effects); returns the effect's id */
export function addPaintEffect(engine: EditorEngine, nodeId: ID, ref: AppearanceRef, type: PathEffectType, body?: PathEffectBody): ID {
  findPaint(pathOf(engine, nodeId), ref);
  const fx = { id: newId('vfx'), enabled: true, ...(body ?? defaultPathEffect(type)) } as PathEffect;
  engine.requireActive().execute('history.addVectorEffect', (doc) => updateNode<PathNode>(doc, nodeId, (x) => patchPaint(x, ref, (p) => ({ ...p, pathEffects: [...(p.pathEffects ?? []), fx] }))));
  return fx.id;
}

/** change (patch) or remove (null) one effect of a fill or stroke */
export function updatePaintEffect(engine: EditorEngine, nodeId: ID, ref: AppearanceRef, effectId: ID, patch: Partial<PathEffect> | null): void {
  const p0 = findPaint(pathOf(engine, nodeId), ref);
  if (!p0.pathEffects?.some((e) => e.id === effectId)) throw new Error('error.noVectorEffect');
  engine.requireActive().execute(
    patch ? 'history.editVectorEffect' : 'history.removeVectorEffect',
    (doc) =>
      updateNode<PathNode>(doc, nodeId, (x) =>
        patchPaint(x, ref, (p) => {
          const fx = patch ? (p.pathEffects ?? []).map((e) => (e.id === effectId ? ({ ...e, ...patch, id: e.id, type: e.type } as PathEffect) : e)) : (p.pathEffects ?? []).filter((e) => e.id !== effectId);
          const { pathEffects: _old, ...rest } = p;
          return fx.length ? { ...rest, pathEffects: fx } : rest;
        }),
      ),
    patch && !('enabled' in patch) ? `pvfx:${effectId}:${Object.keys(patch).sort().join(',')}` : undefined,
  );
}

export function movePaintEffect(engine: EditorEngine, nodeId: ID, ref: AppearanceRef, effectId: ID, dir: -1 | 1): void {
  findPaint(pathOf(engine, nodeId), ref);
  engine.requireActive().execute('history.reorderVectorEffect', (doc) =>
    updateNode<PathNode>(doc, nodeId, (x) =>
      patchPaint(x, ref, (p) => {
        const fx = (p.pathEffects ?? []).slice();
        const i = fx.findIndex((e) => e.id === effectId);
        const j = i + dir;
        if (i < 0 || j < 0 || j >= fx.length) return p;
        [fx[i], fx[j]] = [fx[j], fx[i]];
        return { ...p, pathEffects: fx };
      }),
    ),
  );
}
