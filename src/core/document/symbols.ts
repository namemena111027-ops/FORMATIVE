import type { FormativeDocument, GroupNode, ID, SceneNode, SymbolNode } from './types';

/**
 * Symbols (VEC-23). An instance is drawn, measured and hit-tested as if it
 * were a group whose children are the definition's nodes. `symbolView`
 * builds that view: the instance id becomes a group, and the definition's
 * nodes appear under it with ids `<instanceId>#<nodeId>`. The view is
 * cached per document object, so repeated frames do not rebuild it.
 */
export const SYMBOL_ID_SEP = '#';

const views = new WeakMap<FormativeDocument, Map<ID, { doc: FormativeDocument; group: GroupNode }>>();

export function symbolView(doc: FormativeDocument, inst: SymbolNode): { doc: FormativeDocument; group: GroupNode } | null {
  const def = doc.symbols?.[inst.symbolId];
  if (!def) return null;
  let perDoc = views.get(doc);
  if (!perDoc) views.set(doc, (perDoc = new Map()));
  const hit = perDoc.get(inst.id);
  if (hit) return hit;
  const root = def.nodes[def.rootId];
  if (!root || root.type !== 'group') return null;
  const pre = (id: ID) => `${inst.id}${SYMBOL_ID_SEP}${id}`;
  const nodes: Record<ID, SceneNode> = { ...doc.nodes };
  for (const [id, n] of Object.entries(def.nodes)) {
    if (id === def.rootId || n.type === 'symbol') continue;
    const parent = n.parent === def.rootId ? inst.id : pre(n.parent ?? def.rootId);
    nodes[pre(id)] = n.type === 'group' ? { ...n, id: pre(id), parent, children: n.children.map(pre) } : { ...n, id: pre(id), parent };
  }
  const { symbolId: _ignored, ...rest } = inst;
  void _ignored;
  const group: GroupNode = { ...rest, type: 'group', children: root.children.filter((c) => def.nodes[c] && def.nodes[c].type !== 'symbol').map(pre) };
  nodes[inst.id] = group;
  const v = { doc: { ...doc, nodes }, group };
  perDoc.set(inst.id, v);
  return v;
}

/**
 * The document with every instance replaced by a plain group holding a copy
 * of its definition (ids `<instanceId>#<nodeId>`). Used by exporters, which
 * then need no symbol support: SVG and PDF receive ordinary objects.
 */
export function expandSymbols(doc: FormativeDocument): FormativeDocument {
  const insts = Object.values(doc.nodes).filter((n): n is SymbolNode => n.type === 'symbol');
  if (!insts.length) return doc;
  const nodes: Record<ID, SceneNode> = { ...doc.nodes };
  for (const inst of insts) {
    const v = symbolView(doc, inst);
    if (!v) {
      // dangling reference: nothing to draw
      nodes[inst.id] = { ...inst, type: 'group', children: [] } as unknown as GroupNode;
      continue;
    }
    for (const [id, n] of Object.entries(v.doc.nodes)) if (id === inst.id || id.startsWith(inst.id + SYMBOL_ID_SEP)) nodes[id] = n;
  }
  return { ...doc, nodes };
}

/** Number of instances of each symbol in the document. */
export function symbolUsage(doc: FormativeDocument): Map<ID, number> {
  const m = new Map<ID, number>();
  for (const n of Object.values(doc.nodes)) if (n.type === 'symbol') m.set(n.symbolId, (m.get(n.symbolId) ?? 0) + 1);
  return m;
}
