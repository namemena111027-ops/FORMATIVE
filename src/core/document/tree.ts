import { IDENTITY, invert, isFiniteMat, multiply, type Mat } from '../geometry/matrix';
import { newId } from './ids';
import type { FormativeDocument, GroupNode, ID, SceneNode } from './types';

/**
 * Immutable scene-graph operations. Every function returns a new document and
 * never mutates its input, so history snapshots can share structure safely.
 */

export class DocumentError extends Error {
  constructor(message: string, readonly code: string = 'invalid') {
    super(message);
  }
}

export function getNode(doc: FormativeDocument, id: ID): SceneNode | undefined {
  return doc.nodes[id];
}

export function root(doc: FormativeDocument): GroupNode {
  return doc.nodes[doc.rootId] as GroupNode;
}

export function childrenOf(doc: FormativeDocument, id: ID): ID[] {
  const n = doc.nodes[id];
  return n && n.type === 'group' ? n.children : [];
}

export function ancestors(doc: FormativeDocument, id: ID): ID[] {
  const out: ID[] = [];
  let cur = doc.nodes[id]?.parent ?? null;
  const guard = new Set<ID>();
  while (cur && !guard.has(cur)) {
    guard.add(cur);
    out.push(cur);
    cur = doc.nodes[cur]?.parent ?? null;
  }
  return out;
}

export function isAncestor(doc: FormativeDocument, maybeAncestor: ID, id: ID): boolean {
  return ancestors(doc, id).includes(maybeAncestor);
}

/** local → world matrix */
export function worldMatrix(doc: FormativeDocument, id: ID): Mat {
  let m: Mat = IDENTITY;
  let cur: ID | null = id;
  const guard = new Set<ID>();
  while (cur && !guard.has(cur)) {
    guard.add(cur);
    const n: SceneNode | undefined = doc.nodes[cur];
    if (!n) break;
    m = multiply(n.transform, m);
    cur = n.parent;
  }
  return m;
}

/** parent-space → world matrix of a node's parent */
export function parentWorldMatrix(doc: FormativeDocument, id: ID): Mat {
  const p = doc.nodes[id]?.parent;
  return p ? worldMatrix(doc, p) : IDENTITY;
}

/** Depth-first in render order (bottom → top). */
export function walk(doc: FormativeDocument, fn: (node: SceneNode, depth: number) => void | false, start: ID = doc.rootId, depth = 0): void {
  const n = doc.nodes[start];
  if (!n) return;
  if (fn(n, depth) === false) return;
  if (n.type === 'group') for (const c of n.children) walk(doc, fn, c, depth + 1);
}

export function descendants(doc: FormativeDocument, id: ID): ID[] {
  const out: ID[] = [];
  walk(doc, (n) => {
    if (n.id !== id) out.push(n.id);
  }, id);
  return out;
}

/** Effective visibility (node and all ancestors visible). */
export function isEffectivelyVisible(doc: FormativeDocument, id: ID): boolean {
  if (!doc.nodes[id]?.visible) return false;
  return ancestors(doc, id).every((a) => a === doc.rootId || doc.nodes[a]?.visible);
}

export function isEffectivelyLocked(doc: FormativeDocument, id: ID): boolean {
  if (doc.nodes[id]?.locked) return true;
  return ancestors(doc, id).some((a) => doc.nodes[a]?.locked);
}

/**
 * Revisions only move forward, across undo: after edit → undo → a different
 * edit, a node (or the document) must not get the revision the undone
 * version had. Render caches identify content by `id:rev`, and the save
 * state compares the document revision with the saved one, so a repeated
 * revision would show stale pixels or mark unsaved work as saved. A
 * process-wide clock guarantees that.
 */
let revClock = 0;
/** A revision newer than `prev` and than every revision handed out before (nodes and documents). */
export function nextRev(prev: number): number {
  revClock = Math.max(revClock + 1, prev + 1);
  return revClock;
}
function bump<T extends SceneNode>(n: T): T {
  return { ...n, rev: nextRev(n.rev) };
}

function withNodes(doc: FormativeDocument, nodes: Record<ID, SceneNode>): FormativeDocument {
  return { ...doc, nodes, rev: nextRev(doc.rev) };
}

/** Shallow-merge a patch into a node (type cannot change). */
export function updateNode<T extends SceneNode>(doc: FormativeDocument, id: ID, patch: Partial<T> | ((n: T) => Partial<T>)): FormativeDocument {
  const n = doc.nodes[id] as T | undefined;
  if (!n) throw new DocumentError(`Node ${id} not found`, 'not-found');
  const p = typeof patch === 'function' ? patch(n) : patch;
  checkPatch(n, p);
  const next = bump({ ...n, ...p } as T);
  return withNodes(doc, { ...doc.nodes, [id]: next });
}

function checkPatch(n: SceneNode, p: Partial<SceneNode>): void {
  if ('type' in p && p.type !== n.type) throw new DocumentError('Cannot change node type');
  if ('id' in p && p.id !== n.id) throw new DocumentError('Cannot change node id');
  if (p.transform && !isFiniteMat(p.transform)) throw new DocumentError('Transform contains non-finite values', 'nan');
  if (p.opacity !== undefined && !(p.opacity >= 0 && p.opacity <= 1)) throw new DocumentError('Opacity must be within 0..1');
}

/**
 * Many node updates with one copy of the node map. (updateNode in a loop
 * copies the whole map once per node: moving 3000 selected objects cost
 * seconds per pointer step.) `fn` reads the draft document — it sees the
 * updates made so far — and changes nodes only through `set`.
 */
export function batchUpdate(doc: FormativeDocument, fn: (draft: FormativeDocument, set: (id: ID, patch: Partial<SceneNode>) => void) => void): FormativeDocument {
  const nodes = { ...doc.nodes };
  const draft: FormativeDocument = { ...doc, nodes };
  let changed = false;
  fn(draft, (id, p) => {
    const n = nodes[id];
    if (!n) throw new DocumentError(`Node ${id} not found`, 'not-found');
    checkPatch(n, p);
    nodes[id] = bump({ ...n, ...p } as SceneNode);
    changed = true;
  });
  return changed ? withNodes(doc, nodes) : doc;
}

export function updateNodes(doc: FormativeDocument, ids: ID[], patch: (n: SceneNode) => Partial<SceneNode>): FormativeDocument {
  return batchUpdate(doc, (draft, set) => {
    for (const id of ids) {
      const n = draft.nodes[id];
      if (!n) throw new DocumentError(`Node ${id} not found`, 'not-found');
      set(id, patch(n));
    }
  });
}

/** Insert a (detached) node under parent at index (default: top). */
export function insertNode(doc: FormativeDocument, node: SceneNode, parentId: ID = doc.rootId, index?: number): FormativeDocument {
  if (doc.nodes[node.id]) throw new DocumentError(`Duplicate id ${node.id}`, 'duplicate');
  const parent = doc.nodes[parentId];
  if (!parent || parent.type !== 'group') throw new DocumentError('Parent must be a group', 'bad-parent');
  if (!isFiniteMat(node.transform)) throw new DocumentError('Transform contains non-finite values', 'nan');
  const children = parent.children.slice();
  const at = index === undefined ? children.length : Math.max(0, Math.min(children.length, index));
  children.splice(at, 0, node.id);
  return withNodes(doc, {
    ...doc.nodes,
    [node.id]: { ...node, parent: parentId },
    [parentId]: bump({ ...parent, children }),
  });
}

/** Insert a subtree (e.g. pasted/duplicated nodes). `nodes[0]` must be the subtree root. */
export function insertSubtree(doc: FormativeDocument, nodes: SceneNode[], parentId: ID = doc.rootId, index?: number): FormativeDocument {
  const [rootNode, ...rest] = nodes;
  let d = insertNode(doc, rootNode, parentId, index);
  const map = { ...d.nodes };
  for (const n of rest) {
    if (map[n.id]) throw new DocumentError(`Duplicate id ${n.id}`, 'duplicate');
    map[n.id] = n;
  }
  d = { ...d, nodes: map };
  return d;
}

/** Remove nodes and their descendants. */
export function removeNodes(doc: FormativeDocument, ids: ID[]): FormativeDocument {
  const doomed = new Set<ID>();
  for (const id of ids) {
    if (id === doc.rootId) throw new DocumentError('Cannot delete the root');
    if (!doc.nodes[id]) continue;
    doomed.add(id);
    for (const d of descendants(doc, id)) doomed.add(d);
  }
  if (!doomed.size) return doc;
  const nodes: Record<ID, SceneNode> = {};
  for (const [id, n] of Object.entries(doc.nodes)) {
    if (doomed.has(id)) continue;
    if (n.type === 'group' && n.children.some((c) => doomed.has(c))) nodes[id] = bump({ ...n, children: n.children.filter((c) => !doomed.has(c)) });
    else nodes[id] = n;
  }
  return withNodes(doc, nodes);
}

/** Re-parent a node, keeping its world appearance (transform is adjusted). */
export function moveNode(doc: FormativeDocument, id: ID, newParent: ID, index?: number, keepWorld = true): FormativeDocument {
  const n = doc.nodes[id];
  if (!n) throw new DocumentError(`Node ${id} not found`, 'not-found');
  if (id === newParent || isAncestor(doc, id, newParent)) throw new DocumentError('Cannot move a node into itself', 'cycle');
  const target = doc.nodes[newParent];
  if (!target || target.type !== 'group') throw new DocumentError('Target must be a group', 'bad-parent');
  let transform = n.transform;
  if (keepWorld && n.parent !== newParent) {
    const inv = invert(worldMatrix(doc, newParent));
    if (!inv) throw new DocumentError('Target group has a degenerate transform', 'degenerate');
    transform = multiply(inv, worldMatrix(doc, id));
  }
  const nodes = { ...doc.nodes };
  const oldParent = n.parent ? (nodes[n.parent] as GroupNode) : null;
  let insertAt = index;
  if (oldParent) {
    const oldIdx = oldParent.children.indexOf(id);
    nodes[oldParent.id] = bump({ ...oldParent, children: oldParent.children.filter((c) => c !== id) });
    if (oldParent.id === newParent && insertAt !== undefined && oldIdx < insertAt) insertAt -= 1;
  }
  const np = nodes[newParent] as GroupNode;
  const children = np.children.slice();
  const at = insertAt === undefined ? children.length : Math.max(0, Math.min(children.length, insertAt));
  children.splice(at, 0, id);
  nodes[newParent] = bump({ ...np, children });
  nodes[id] = bump({ ...n, parent: newParent, transform });
  return withNodes(doc, nodes);
}

/** Sort ids by render order (bottom → top). */
export function sortByRenderOrder(doc: FormativeDocument, ids: ID[]): ID[] {
  const order = new Map<ID, number>();
  let i = 0;
  walk(doc, (n) => {
    order.set(n.id, i++);
  });
  return ids.filter((id) => order.has(id)).sort((a, b) => order.get(a)! - order.get(b)!);
}

/** Remove ids whose ancestor is also in the list. */
export function topLevelOnly(doc: FormativeDocument, ids: ID[]): ID[] {
  const set = new Set(ids);
  return ids.filter((id) => !ancestors(doc, id).some((a) => set.has(a)));
}

/** Group nodes. The group goes where the top-most selected node was. Visual position is preserved. */
export function groupNodes(doc: FormativeDocument, ids: ID[], name = 'Group'): { doc: FormativeDocument; groupId: ID } {
  const sel = sortByRenderOrder(doc, topLevelOnly(doc, ids));
  if (!sel.length) throw new DocumentError('Nothing to group');
  const top = sel[sel.length - 1];
  const parentId = doc.nodes[top].parent ?? doc.rootId;
  const parent = doc.nodes[parentId] as GroupNode;
  const idx = parent.children.indexOf(top);
  const group: GroupNode = {
    id: newId('n'), type: 'group', name, parent: null, transform: IDENTITY, visible: true, locked: false,
    opacity: 1, blendMode: 'normal', clipped: false, mask: null, vectorMask: null, effects: [], rev: 0, children: [],
  };
  let d = insertNode(doc, group, parentId, idx + 1);
  for (const id of sel) d = moveNode(d, id, group.id);
  return { doc: d, groupId: group.id };
}

/** Ungroup: children move to the group's parent, baking the group transform and opacity. */
export function ungroup(doc: FormativeDocument, groupId: ID): { doc: FormativeDocument; childIds: ID[] } {
  const g = doc.nodes[groupId];
  if (!g || g.type !== 'group' || groupId === doc.rootId) throw new DocumentError('Not a group');
  const parentId = g.parent ?? doc.rootId;
  let d = doc;
  const kids = g.children.slice();
  let index = (d.nodes[parentId] as GroupNode).children.indexOf(groupId);
  for (const c of kids) {
    d = moveNode(d, c, parentId, index + 1);
    index = (d.nodes[parentId] as GroupNode).children.indexOf(c);
    if (g.opacity !== 1) d = updateNode(d, c, (n) => ({ opacity: n.opacity * g.opacity }));
  }
  d = removeNodes(d, [groupId]);
  return { doc: d, childIds: kids };
}

export type ReorderOp = 'forward' | 'backward' | 'front' | 'back';

export function reorder(doc: FormativeDocument, ids: ID[], op: ReorderOp): FormativeDocument {
  let d = doc;
  const sel = sortByRenderOrder(doc, topLevelOnly(doc, ids));
  const ordered = op === 'forward' || op === 'front' ? sel.slice().reverse() : sel;
  for (const id of ordered) {
    const n = d.nodes[id];
    if (!n?.parent) continue;
    const p = d.nodes[n.parent] as GroupNode;
    const i = p.children.indexOf(id);
    const kids = p.children.slice();
    kids.splice(i, 1);
    let j = i;
    if (op === 'forward') j = Math.min(kids.length, i + 1);
    else if (op === 'backward') j = Math.max(0, i - 1);
    else if (op === 'front') j = kids.length;
    else j = 0;
    // don't jump over other selected siblings when stepping
    kids.splice(j, 0, id);
    d = withNodes(d, { ...d.nodes, [p.id]: bump({ ...p, children: kids }) });
  }
  return d;
}

/** Deep-clone subtrees with fresh ids. Returns cloned nodes (subtree roots first per subtree) and an id map. */
export function cloneSubtrees(doc: FormativeDocument, ids: ID[]): { roots: SceneNode[][]; idMap: Map<ID, ID> } {
  const idMap = new Map<ID, ID>();
  const roots: SceneNode[][] = [];
  for (const id of topLevelOnly(doc, ids)) {
    const list: SceneNode[] = [];
    const visit = (nid: ID, parent: ID | null) => {
      const n = doc.nodes[nid];
      if (!n) return;
      const copy = structuredClone(n) as SceneNode;
      const fresh = newId('n');
      idMap.set(nid, fresh);
      copy.id = fresh;
      copy.parent = parent;
      copy.rev = 0;
      list.push(copy);
      if (copy.type === 'group') {
        const kids = (n as GroupNode).children;
        copy.children = [];
        for (const k of kids) {
          visit(k, fresh);
          copy.children.push(idMap.get(k)!);
        }
      }
    };
    visit(id, null);
    roots.push(list);
  }
  return { roots, idMap };
}

export interface ValidationIssue {
  code: string;
  message: string;
  nodeId?: ID;
}

/** Structural invariants (§38, §80.5). Returns an empty list for a valid document. */
export function validateDocument(doc: FormativeDocument): ValidationIssue[] {
  const issues = validateScene(doc, doc.nodes, doc.rootId, '');
  for (const n of Object.values(doc.nodes))
    if (n.type === 'symbol' && !doc.symbols?.[n.symbolId]) issues.push({ code: 'missing-symbol', message: `Symbol ${n.symbolId} missing`, nodeId: n.id });
  for (const [key, def] of Object.entries(doc.symbols ?? {})) {
    if (key !== def.id) issues.push({ code: 'id-mismatch', message: `Symbol key ${key} ≠ id ${def.id}` });
    issues.push(...validateScene(doc, def.nodes, def.rootId, `symbol ${def.name}: `));
    for (const n of Object.values(def.nodes)) if (n.type === 'symbol') issues.push({ code: 'nested-symbol', message: `symbol ${def.name}: symbols cannot contain instances`, nodeId: n.id });
  }
  // opacity masks: each artwork is a scene of its own (vector only, no masks inside)
  const scenes = [Object.values(doc.nodes), ...Object.values(doc.symbols ?? {}).map((d) => Object.values(d.nodes))];
  for (const list of scenes)
    for (const n of list) {
      const om = n.opacityMask;
      if (!om) continue;
      issues.push(...validateScene(doc, om.nodes, om.rootId, `opacity mask of ${n.name}: `));
      for (const m of Object.values(om.nodes)) {
        if (m.type !== 'path' && m.type !== 'text' && m.type !== 'group') issues.push({ code: 'mask-art', message: `opacity mask of ${n.name}: only paths, text and groups`, nodeId: m.id });
        if (m.opacityMask) issues.push({ code: 'nested-mask', message: `opacity mask of ${n.name}: masks cannot nest`, nodeId: m.id });
      }
    }
  return issues;
}

/** Structural invariants of one scene (the document, or a symbol definition). */
function validateScene(doc: FormativeDocument, nodes: Record<ID, SceneNode>, rootId: ID, where: string): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const rootNode = nodes[rootId];
  if (!rootNode || rootNode.type !== 'group') issues.push({ code: 'root', message: `${where}Root group missing` });
  const seen = new Map<ID, number>();
  for (const [key, n] of Object.entries(nodes)) {
    if (key !== n.id) issues.push({ code: 'id-mismatch', message: `${where}Key ${key} ≠ id ${n.id}`, nodeId: key });
    if (!isFiniteMat(n.transform)) issues.push({ code: 'nan', message: `${where}Non-finite transform`, nodeId: n.id });
    if (!(n.opacity >= 0 && n.opacity <= 1)) issues.push({ code: 'opacity', message: `${where}Opacity out of range`, nodeId: n.id });
    if (n.id !== rootId) {
      const p = n.parent ? nodes[n.parent] : undefined;
      if (!p || p.type !== 'group' || !p.children.includes(n.id)) issues.push({ code: 'orphan', message: `${where}Parent does not list node`, nodeId: n.id });
    }
    if (n.type === 'group')
      for (const c of n.children) {
        seen.set(c, (seen.get(c) ?? 0) + 1);
        if (!nodes[c]) issues.push({ code: 'dangling-child', message: `${where}Missing child ${c}`, nodeId: n.id });
        else if (nodes[c].parent !== n.id) issues.push({ code: 'parent-mismatch', message: `${where}Child ${c} has wrong parent`, nodeId: n.id });
      }
    if (n.type === 'image' && !doc.assets[n.assetId]) issues.push({ code: 'missing-asset', message: `${where}Asset ${n.assetId} missing`, nodeId: n.id });
    if (n.type === 'raster' && !doc.rasters[n.rasterId]) issues.push({ code: 'missing-raster', message: `${where}Raster ${n.rasterId} missing`, nodeId: n.id });
    if (n.mask && !doc.rasters[n.mask.rasterId]) issues.push({ code: 'missing-mask', message: `${where}Mask raster missing`, nodeId: n.id });
    if (n.type === 'path')
      for (const sp of n.geometry.subpaths)
        for (const p of sp.points)
          if (![p.x, p.y, p.inX, p.inY, p.outX, p.outY].every(Number.isFinite)) {
            issues.push({ code: 'nan', message: `${where}Non-finite path coordinates`, nodeId: n.id });
            break;
          }
  }
  for (const [id, count] of seen) if (count > 1) issues.push({ code: 'multi-parent', message: `${where}Node ${id} listed ${count} times`, nodeId: id });
  // cycle detection from root
  const visited = new Set<ID>();
  const stack = new Set<ID>();
  const dfs = (id: ID): void => {
    if (stack.has(id)) {
      issues.push({ code: 'cycle', message: `${where}Cycle in scene graph`, nodeId: id });
      return;
    }
    if (visited.has(id)) return;
    visited.add(id);
    stack.add(id);
    const n = nodes[id];
    if (n?.type === 'group') for (const c of n.children) dfs(c);
    stack.delete(id);
  };
  dfs(rootId);
  for (const id of Object.keys(nodes)) if (!visited.has(id)) issues.push({ code: 'unreachable', message: `${where}Node not reachable from root`, nodeId: id });
  return issues;
}

/** Every node of the document and of its symbol definitions. */
function allNodes(doc: FormativeDocument): SceneNode[] {
  const out = Object.values(doc.nodes);
  for (const def of Object.values(doc.symbols ?? {})) out.push(...Object.values(def.nodes));
  // opacity mask artwork (pattern fills there reference assets too)
  for (const n of out.slice()) if (n.opacityMask) out.push(...Object.values(n.opacityMask.nodes));
  return out;
}

/** Raster ids referenced by the document (layers + masks). */
export function referencedRasters(doc: FormativeDocument): Set<ID> {
  const s = new Set<ID>();
  for (const n of allNodes(doc)) {
    if (n.type === 'raster') s.add(n.rasterId);
    if (n.mask) s.add(n.mask.rasterId);
  }
  return s;
}

/** Asset ids referenced by the document (images, pattern fills, fonts are kept explicitly). */
export function referencedAssets(doc: FormativeDocument): Set<ID> {
  const s = new Set<ID>();
  for (const n of allNodes(doc)) {
    if (n.type === 'image') s.add(n.assetId);
    if (n.type === 'path') for (const f of [...n.fills.map((x) => x.paint), ...n.strokes.map((x) => x.paint)]) if (f.type === 'pattern') s.add(f.assetId);
  }
  for (const a of Object.values(doc.assets)) if (a.kind === 'font') s.add(a.id);
  return s;
}
