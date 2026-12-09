import type { EditorEngine } from '../engine';
import type { ID, PathEffect, PathNode } from '../../core/document/types';
import type { PathEffectBody, PathEffectType } from '../../core/geometry/vectorEffects';
import { updateNode } from '../../core/document/tree';
import { newId } from '../../core/document/ids';
import { displayGeometry, hasPathEffects } from '../../core/document/pathEffects';

/** Effect ▸ vector effects (takeover §13): live outline changes on paths, edited in the Effects panel. */

export function defaultPathEffect(type: PathEffectType): PathEffectBody {
  switch (type) {
    case 'roundCorners':
      return { type, radius: 10 };
    case 'zigZag':
      return { type, size: 10, ridges: 4, smooth: false };
    case 'roughen':
      return { type, size: 5, detail: 10, smooth: false, seed: Math.floor(Math.random() * 0xffffffff) };
    case 'puckerBloat':
      return { type, amount: 30 };
    case 'transform':
      // Illustrator's defaults: no change until a value is set
      return { type, scaleX: 100, scaleY: 100, moveX: 0, moveY: 0, angle: 0, reflectX: false, reflectY: false, copies: 0 };
    case 'warp':
      // Illustrator's Warp Options defaults: Arc, horizontal, bend 50 %
      return { type, style: 'arc', vertical: false, bend: 50, distortH: 0, distortV: 0 };
  }
}

function selectedPathIds(engine: EditorEngine): ID[] {
  const s = engine.requireActive();
  const ids = engine.editableSelection().filter((id) => s.doc.nodes[id]?.type === 'path');
  if (!ids.length) throw new Error('error.needPath');
  return ids;
}

/** adds the effect at the end of every selected path's list; returns the new effect ids */
export function addPathEffect(engine: EditorEngine, type: PathEffectType, body?: PathEffectBody): ID[] {
  const s = engine.requireActive();
  const ids = selectedPathIds(engine);
  const added: ID[] = [];
  s.execute('history.addVectorEffect', (doc) => {
    let d = doc;
    for (const id of ids) {
      const fx = { id: newId('vfx'), enabled: true, ...(body ?? defaultPathEffect(type)) } as PathEffect;
      added.push(fx.id);
      d = updateNode<PathNode>(d, id, (n) => ({ pathEffects: [...(n.pathEffects ?? []), fx] }));
    }
    return d;
  });
  return added;
}

/**
 * change (patch) or remove (null) one vector effect; value edits of the same
 * effect in a row are one undo step, switching it on or off is a step of its own
 */
export function updatePathEffect(engine: EditorEngine, nodeId: ID, effectId: ID, patch: Partial<PathEffect> | null): void {
  const s = engine.requireActive();
  const n = s.doc.nodes[nodeId];
  if (n?.type !== 'path' || !n.pathEffects?.some((e) => e.id === effectId)) throw new Error('error.noVectorEffect');
  s.execute(
    patch ? 'history.editVectorEffect' : 'history.removeVectorEffect',
    (doc) =>
      updateNode<PathNode>(doc, nodeId, (p) => {
        const fx = patch ? (p.pathEffects ?? []).map((e) => (e.id === effectId ? ({ ...e, ...patch, id: e.id, type: e.type } as PathEffect) : e)) : (p.pathEffects ?? []).filter((e) => e.id !== effectId);
        return { pathEffects: fx.length ? fx : undefined };
      }),
    // a drag on one value (a slider) is one step; another value, or the on/off switch, is a new step
    patch && !('enabled' in patch) ? `vfx:${effectId}:${Object.keys(patch).sort().join(',')}` : undefined,
  );
}

export function movePathEffect(engine: EditorEngine, nodeId: ID, effectId: ID, dir: -1 | 1): void {
  const s = engine.requireActive();
  s.execute('history.reorderVectorEffect', (doc) =>
    updateNode<PathNode>(doc, nodeId, (n) => {
      const fx = (n.pathEffects ?? []).slice();
      const i = fx.findIndex((e) => e.id === effectId);
      const j = i + dir;
      if (i < 0 || j < 0 || j >= fx.length) return {};
      [fx[i], fx[j]] = [fx[j], fx[i]];
      return { pathEffects: fx };
    }),
  );
}

/**
 * Object ▸ Expand Appearance: the drawn outline becomes the path's own
 * anchors and its vector effects are removed (a live shape becomes a plain
 * path). Disabled effects are removed too, as they would no longer apply.
 */
export function expandAppearance(engine: EditorEngine): ID[] {
  const s = engine.requireActive();
  const ids = engine.editableSelection().filter((id) => {
    const n = s.doc.nodes[id];
    return n?.type === 'path' && !!n.pathEffects?.length;
  });
  if (!ids.length) throw new Error('error.noVectorEffect');
  s.execute('history.expandAppearance', (doc) => {
    let d = doc;
    for (const id of ids) {
      const n = d.nodes[id] as PathNode;
      d = updateNode<PathNode>(d, id, { geometry: hasPathEffects(n) ? displayGeometry(n) : n.geometry, shape: hasPathEffects(n) ? null : n.shape, pathEffects: undefined });
    }
    return d;
  });
  return ids;
}
