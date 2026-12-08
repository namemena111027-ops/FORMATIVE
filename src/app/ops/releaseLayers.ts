import type { EditorEngine } from '../engine';
import type { FormativeDocument, GroupNode, ID } from '../../core/document/types';
import { cloneSubtrees, groupNodes, insertSubtree, updateNode } from '../../core/document/tree';
import { cloneRasterResources } from './resources';

/**
 * Layers ▸ Release to Layers (takeover §12.1). The objects of the selected
 * group are each put into a group of their own, in the same stacking order:
 *
 * - Sequence: one object per new group.
 * - Build: the n-th new group holds the n-th object over copies of all the
 *   objects below it, so each group shows one more object than the last (the
 *   way frames of a build-up animation are laid out).
 *
 * The new groups pass through (Illustrator's layers do not isolate their
 * contents either): blend modes and adjustment layers inside them still act
 * on everything beneath, so Sequence draws exactly as before. An object
 * clipped to the one below it (a clipping set) stays with it in one group.
 * One undo step; the new groups are selected.
 */

export type ReleaseMode = 'sequence' | 'build';

/** the selected group to release, or why there is none */
export function releasableGroup(engine: EditorEngine): { id: ID } | { reason: string } {
  const s = engine.active();
  if (!s) return { reason: 'reason.noDocument' };
  if (s.readOnly) return { reason: 'reason.readOnly' };
  const ids = engine.editableSelection();
  if (ids.length !== 1) return { reason: ids.length ? 'reason.need.group' : 'reason.noSelection' };
  const g = s.doc.nodes[ids[0]];
  if (!g || g.type !== 'group' || g.id === s.doc.rootId) return { reason: 'reason.need.group' };
  // a live Repeat / Blend draws generated copies: expand it first
  if (g.live) return { reason: 'reason.notLiveGroup' };
  if (!g.children.length) return { reason: 'reason.emptyGroup' };
  return { id: g.id };
}

/** the group's children (bottom first) in clipping sets: an object clipped to the one below joins its set */
export function clippingSets(doc: FormativeDocument, groupId: ID): ID[][] {
  const g = doc.nodes[groupId] as GroupNode;
  const sets: ID[][] = [];
  for (const id of g.children) {
    if (doc.nodes[id]?.clipped && sets.length) sets[sets.length - 1].push(id);
    else sets.push([id]);
  }
  return sets;
}

export function releaseToLayers(engine: EditorEngine, mode: ReleaseMode): ID[] {
  const r = releasableGroup(engine);
  if ('reason' in r) throw new Error(r.reason);
  const s = engine.requireActive();
  const created: ID[] = [];
  s.execute(mode === 'build' ? 'history.releaseBuild' : 'history.releaseSequence', (doc) => {
    let d = doc;
    const sets = clippingSets(d, r.id);
    const groups: ID[] = [];
    sets.forEach((set, k) => {
      const w = groupNodes(d, set, `Layer ${k + 1}`);
      d = updateNode(w.doc, w.groupId, { passThrough: true });
      groups.push(w.groupId);
    });
    if (mode === 'build')
      groups.forEach((gid, k) => {
        // copies of every set below, under this group's own objects, in their order
        let at = 0;
        for (const set of sets.slice(0, k))
          for (const id of set) {
            const list = cloneSubtrees(d, [id]).roots[0];
            d = cloneRasterResources(s, d, list);
            d = insertSubtree(d, list, gid, at++);
          }
      });
    created.push(...groups);
    return d;
  });
  s.setSelection(created);
  return created;
}
