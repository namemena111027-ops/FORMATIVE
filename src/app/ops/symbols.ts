import type { EditorEngine } from '../engine';
import type { FormativeDocument, GroupNode, ID, SceneNode, SymbolDef, SymbolNode } from '../../core/document/types';
import { invert, multiply, translate, IDENTITY } from '../../core/geometry/matrix';
import { worldMatrix, parentWorldMatrix, insertNode, insertSubtree, removeNodes, cloneSubtrees, sortByRenderOrder, topLevelOnly, updateNode, descendants } from '../../core/document/tree';
import { createGroup, createSymbolInstance } from '../../core/document/factory';
import { newId } from '../../core/document/ids';
import { symbolView } from '../../core/document/symbols';
import { worldBounds } from '../../engine/render/bounds';
import { activeArtboard } from './raster';

/*
 * Symbols (VEC-23): a definition is a small scene stored once in the
 * document; instances place it with their own transform, opacity, blend mode
 * and effects. Redefining a symbol updates every instance. Breaking the link
 * turns an instance back into ordinary editable objects.
 */

/** Replace an instance by a group holding fresh copies of its definition (same place, same look). */
export function expandInstance(doc: FormativeDocument, instId: ID): { doc: FormativeDocument; groupId: ID } {
  const inst = doc.nodes[instId];
  if (!inst || inst.type !== 'symbol') throw new Error('error.notSymbol');
  const def = doc.symbols[inst.symbolId];
  if (!def) throw new Error('error.symbolMissing');
  const root = def.nodes[def.rootId] as GroupNode;
  const scene: FormativeDocument = { ...doc, nodes: def.nodes, rootId: def.rootId };
  const { roots } = cloneSubtrees(scene, root.children);
  const parentId = inst.parent ?? doc.rootId;
  const parent = doc.nodes[parentId] as GroupNode;
  const idx = parent.children.indexOf(instId);
  const { symbolId: _s, ...base } = inst;
  void _s;
  const group: GroupNode = { ...base, id: newId('n'), type: 'group', name: inst.name, parent: null, children: [], rev: 0 };
  let d = removeNodes(doc, [instId]);
  d = insertNode(d, group, parentId, idx);
  for (const list of roots) d = insertSubtree(d, list, group.id);
  return { doc: d, groupId: group.id };
}

/** Build a definition from top-level objects; returns the definition and the world origin of its local space. */
function definitionFrom(engine: EditorEngine, doc: FormativeDocument, ids: ID[], id: ID, name: string): { def: SymbolDef; doc: FormativeDocument; origin: { x: number; y: number }; sel: ID[] } {
  const s = engine.requireActive();
  // instances inside the selection are expanded first: definitions never nest
  let d = doc;
  let sel = ids.slice();
  for (const top of ids)
    for (const nid of [top, ...descendants(d, top)]) {
      if (d.nodes[nid]?.type !== 'symbol') continue;
      const r = expandInstance(d, nid);
      d = r.doc;
      sel = sel.map((x) => (x === nid ? r.groupId : x));
    }
  let x0 = Infinity, y0 = Infinity;
  for (const nid of sel) {
    const b = worldBounds(d, nid, s.res.measurer, false);
    if (!b) continue;
    x0 = Math.min(x0, b.x);
    y0 = Math.min(y0, b.y);
  }
  if (!Number.isFinite(x0)) throw new Error('error.nothingSelected');
  const { roots } = cloneSubtrees(d, sel);
  const root = createGroup('Symbol Root');
  const nodes: Record<ID, SceneNode> = { [root.id]: root };
  roots.forEach((list, i) => {
    const top = list[0];
    top.parent = root.id;
    top.transform = multiply(translate(-x0, -y0), worldMatrix(d, sel[i]));
    root.children.push(top.id);
    for (const n of list) nodes[n.id] = n;
  });
  return { def: { id, name, rootId: root.id, nodes }, doc: d, origin: { x: x0, y: y0 }, sel };
}

/** Put one instance where the top-most of `sel` was, and remove `sel`. */
function replaceWithInstance(doc: FormativeDocument, sel: ID[], symbolId: ID, name: string, origin: { x: number; y: number }): { doc: FormativeDocument; instId: ID } {
  const top = sel[sel.length - 1];
  const parentId = doc.nodes[top]?.parent ?? doc.rootId;
  const parent = doc.nodes[parentId] as GroupNode;
  const idx = parent.children.indexOf(top);
  const pinv = invert(parentWorldMatrix(doc, top)) ?? IDENTITY;
  const inst = createSymbolInstance(symbolId, { name, transform: multiply(pinv, translate(origin.x, origin.y)) });
  let d = insertNode(doc, inst, parentId, idx >= 0 ? idx + 1 : undefined);
  d = removeNodes(d, sel.filter((k) => d.nodes[k]));
  return { doc: d, instId: inst.id };
}

/** Selection → new symbol; the selection is replaced by one instance at the same place. */
export function createSymbol(engine: EditorEngine, name?: string): ID {
  const s = engine.requireActive();
  const ids = sortByRenderOrder(s.doc, topLevelOnly(s.doc, engine.editableSelection()));
  if (!ids.length) throw new Error('error.nothingSelected');
  let instId = '';
  s.execute('history.symbolCreate', (doc0) => {
    const symId = newId('sym');
    const nm = name ?? `Symbol ${Object.keys(doc0.symbols).length + 1}`;
    const { def, doc, origin, sel } = definitionFrom(engine, doc0, ids, symId, nm);
    const inst = replaceWithInstance(doc, sel, symId, nm, origin);
    instId = inst.instId;
    return { ...inst.doc, symbols: { ...inst.doc.symbols, [symId]: def } };
  });
  s.setSelection([instId]);
  return instId;
}

/** Place a new instance of a symbol at the centre of the active artboard. */
export function placeSymbol(engine: EditorEngine, symbolId: ID): ID {
  const s = engine.requireActive();
  const def = s.doc.symbols[symbolId];
  if (!def) throw new Error('error.symbolMissing');
  const probe = createSymbolInstance(symbolId);
  const tmp: FormativeDocument = { ...s.doc, nodes: { ...s.doc.nodes, [probe.id]: { ...probe, parent: s.doc.rootId } } };
  const v = symbolView(tmp, probe);
  const b = v ? worldBounds(v.doc, probe.id, s.res.measurer, false, IDENTITY) : null;
  const ab = activeArtboard(s);
  const cx = ab ? ab.x + ab.width / 2 : 0, cy = ab ? ab.y + ab.height / 2 : 0;
  const ip = engine.insertionPoint(s);
  const pinv = invert(ip.parent === s.doc.rootId ? s.doc.nodes[s.doc.rootId].transform : worldMatrix(s.doc, ip.parent)) ?? IDENTITY;
  const inst = createSymbolInstance(symbolId, { name: def.name, transform: multiply(pinv, translate(cx - (b ? b.x + b.width / 2 : 0), cy - (b ? b.y + b.height / 2 : 0))) });
  s.execute('history.symbolPlace', (doc) => insertNode(doc, inst, ip.parent, ip.index));
  s.setSelection([inst.id]);
  return inst.id;
}

/** Selected instances → ordinary groups (independent copies). */
export function breakSymbolLink(engine: EditorEngine): ID[] {
  const s = engine.requireActive();
  const ids = engine.editableSelection().filter((id) => s.doc.nodes[id]?.type === 'symbol');
  if (!ids.length) throw new Error('error.notSymbol');
  const out: ID[] = [];
  s.execute('history.symbolBreak', (doc) => {
    let d = doc;
    for (const id of ids) {
      const r = expandInstance(d, id);
      d = r.doc;
      out.push(r.groupId);
    }
    return d;
  });
  s.setSelection(out);
  return out;
}

/** The selection becomes the new content of `symbolId`; every instance updates. The selection is replaced by an instance. */
export function redefineSymbol(engine: EditorEngine, symbolId: ID): ID {
  const s = engine.requireActive();
  const def0 = s.doc.symbols[symbolId];
  if (!def0) throw new Error('error.symbolMissing');
  const ids = sortByRenderOrder(s.doc, topLevelOnly(s.doc, engine.editableSelection()));
  if (!ids.length) throw new Error('error.nothingSelected');
  let instId = '';
  s.execute('history.symbolRedefine', (doc0) => {
    const { def, doc, origin, sel } = definitionFrom(engine, doc0, ids, symbolId, def0.name);
    const inst = replaceWithInstance(doc, sel, symbolId, def0.name, origin);
    instId = inst.instId;
    let d: FormativeDocument = { ...inst.doc, symbols: { ...inst.doc.symbols, [symbolId]: def } };
    // existing instances: bump their revision so per-object caches refresh
    for (const n of Object.values(d.nodes)) if (n.type === 'symbol' && n.symbolId === symbolId && n.id !== instId) d = updateNode<SymbolNode>(d, n.id, (x) => ({ rev: x.rev + 1 }));
    return d;
  });
  s.setSelection([instId]);
  return instId;
}

/** Delete a symbol: its instances become ordinary groups first, so nothing disappears from the artwork. */
export function deleteSymbol(engine: EditorEngine, symbolId: ID): void {
  const s = engine.requireActive();
  if (!s.doc.symbols[symbolId]) throw new Error('error.symbolMissing');
  s.execute('history.symbolDelete', (doc) => {
    let d = doc;
    for (const n of Object.values(doc.nodes)) if (n.type === 'symbol' && n.symbolId === symbolId) d = expandInstance(d, n.id).doc;
    const { [symbolId]: _gone, ...rest } = d.symbols;
    void _gone;
    return { ...d, symbols: rest };
  });
}

export function renameSymbol(engine: EditorEngine, symbolId: ID, name: string): void {
  const s = engine.requireActive();
  const def = s.doc.symbols[symbolId];
  if (!def || !name.trim()) return;
  s.execute('history.symbolRename', (doc) => ({ ...doc, symbols: { ...doc.symbols, [symbolId]: { ...def, name: name.trim() } } }));
}

