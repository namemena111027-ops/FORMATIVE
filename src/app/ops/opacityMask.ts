import type { EditorEngine } from '../engine';
import type { FormativeDocument, GroupNode, ID, OpacityMask, SceneNode } from '../../core/document/types';
import { groupNodes, insertSubtree, parentWorldMatrix, removeNodes, sortByRenderOrder, topLevelOnly, updateNode, walk, worldMatrix } from '../../core/document/tree';
import { createGroup } from '../../core/document/factory';
import { invert, multiply } from '../../core/geometry/matrix';
import { newId } from '../../core/document/ids';

/**
 * Opacity masks (Illustrator's Transparency panel, takeover §12.3–12.4):
 * - Make: of the selected objects, the topmost becomes the mask of the others
 *   (grouped first when there are several). The mask artwork moves into the
 *   masked object (its own small scene, in the object's local coordinates),
 *   so it moves, scales and rotates with it. Where the mask is white the
 *   object shows, where it is black the object is hidden, grey in between.
 * - Clip (on by default, as in Illustrator): outside the mask artwork the
 *   object is hidden; off: shown. Invert: dark shows, light hides.
 * - Release: the mask artwork comes back as ordinary objects above the
 *   object, at the same place.
 * Mask artwork is vector only (paths, text and groups of them).
 */

const MASKABLE = new Set(['path', 'text', 'group']);

/** the nodes of a subtree (the node and all its descendants) */
function subtree(doc: FormativeDocument, id: ID): Record<ID, SceneNode> {
  const out: Record<ID, SceneNode> = {};
  walk(doc, (n) => {
    out[n.id] = n;
  }, id);
  return out;
}

export function canMakeOpacityMask(engine: EditorEngine): true | string {
  const s = engine.active();
  if (!s) return 'reason.noDocument';
  const sel = topLevelOnly(s.doc, engine.editableSelection());
  if (sel.length < 2) return 'reason.needTwoObjects';
  return true;
}

export function makeOpacityMask(engine: EditorEngine): ID {
  const s = engine.requireActive();
  const sel = sortByRenderOrder(s.doc, topLevelOnly(s.doc, engine.editableSelection()));
  if (sel.length < 2) throw new Error('error.opacityMaskNeedsTwo');
  const maskId = sel[sel.length - 1];
  const targets = sel.slice(0, -1);
  const art = subtree(s.doc, maskId);
  if (Object.values(art).some((n) => !MASKABLE.has(n.type) || (n.type === 'group' && n.live))) throw new Error('error.opacityMaskVectorOnly');
  if (Object.values(art).some((n) => n.opacityMask)) throw new Error('error.opacityMaskNested');
  if (targets.length === 1 && s.doc.nodes[targets[0]].opacityMask) throw new Error('error.alreadyOpacityMask');
  let target = targets[0];
  s.execute('history.makeOpacityMask', (doc) => {
    let d = doc;
    if (targets.length > 1) {
      const g = groupNodes(d, targets);
      d = g.doc;
      target = g.groupId;
    }
    const inv = invert(worldMatrix(d, target));
    if (!inv) throw new Error('error.degenerateTransform');
    const root: GroupNode = { ...createGroup('Opacity Mask'), parent: null };
    const nodes: Record<ID, SceneNode> = { ...art };
    // the mask artwork, in the masked object's local coordinates
    nodes[maskId] = { ...art[maskId], parent: root.id, transform: multiply(inv, worldMatrix(d, maskId)), clipped: false };
    nodes[root.id] = { ...root, children: [maskId] };
    d = removeNodes(d, [maskId]);
    const om: OpacityMask = { rootId: root.id, nodes, enabled: true, clip: true, inverted: false };
    return updateNode(d, target, { opacityMask: om });
  });
  s.setSelection([target]);
  return target;
}

export function releaseOpacityMask(engine: EditorEngine): ID[] {
  const s = engine.requireActive();
  const ids = sortByRenderOrder(s.doc, engine.editableSelection()).filter((id) => s.doc.nodes[id]?.opacityMask);
  if (!ids.length) throw new Error('error.noOpacityMask');
  const released: ID[] = [];
  s.execute('history.releaseOpacityMask', (doc) => {
    let d = doc;
    for (const id of ids) {
      const n = d.nodes[id];
      const om = n.opacityMask!;
      const root = om.nodes[om.rootId];
      const parent = n.parent ?? d.rootId;
      const toParent = invert(parentWorldMatrix(d, id));
      if (!toParent) throw new Error('error.degenerateTransform');
      const into = multiply(toParent, worldMatrix(d, id));
      d = updateNode(d, id, { opacityMask: null });
      if (!root || root.type !== 'group') continue;
      let at = (d.nodes[parent] as GroupNode).children.indexOf(id) + 1;
      for (const c of root.children) {
        if (!om.nodes[c]) continue;
        // fresh ids: a duplicated object carries a copy of the same mask
        const fresh = new Map<ID, ID>();
        const list: SceneNode[] = [];
        const visit = (k: ID, p: ID) => {
          const src = om.nodes[k];
          if (!src) return;
          const nid = newId(src.type === 'group' ? 'grp' : 'n');
          fresh.set(k, nid);
          const copy = { ...src, id: nid, parent: p, rev: 0 } as SceneNode;
          list.push(copy);
          if (src.type === 'group') {
            (copy as GroupNode).children = [];
            for (const kid of src.children) {
              visit(kid, nid);
              if (fresh.has(kid)) (copy as GroupNode).children.push(fresh.get(kid)!);
            }
          }
        };
        visit(c, parent);
        if (!list.length) continue;
        list[0] = { ...list[0], transform: multiply(into, list[0].transform) };
        d = insertSubtree(d, list, parent, at++);
        released.push(list[0].id);
      }
    }
    return d;
  });
  s.setSelection([...ids, ...released]);
  return released;
}

export function patchOpacityMask(engine: EditorEngine, patch: Partial<Pick<OpacityMask, 'enabled' | 'clip' | 'inverted'>>): void {
  const s = engine.requireActive();
  const ids = engine.editableSelection().filter((id) => s.doc.nodes[id]?.opacityMask);
  if (!ids.length) throw new Error('error.noOpacityMask');
  s.execute('history.opacityMask', (doc) => {
    let d = doc;
    for (const id of ids) d = updateNode(d, id, (n: SceneNode) => ({ opacityMask: { ...n.opacityMask!, ...patch } }));
    return d;
  });
}
