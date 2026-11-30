import { describe, expect, it } from 'vitest';
import { createDocument, createGroup, createShape, createText } from '../../src/core/document/factory';
import {
  insertNode, removeNodes, moveNode, groupNodes, ungroup, reorder, validateDocument, worldMatrix, cloneSubtrees, insertSubtree,
  updateNode, DocumentError, isEffectivelyVisible, root,
} from '../../src/core/document/tree';
import { apply, compose, rotation, scaling, translate } from '../../src/core/geometry/matrix';
import type { FormativeDocument, GroupNode } from '../../src/core/document/types';

function docWith(n = 3) {
  let doc = createDocument({ width: 800, height: 600 });
  const ids: string[] = [];
  for (let i = 0; i < n; i++) {
    const s = createShape({ kind: 'rect', x: 0, y: 0, width: 10, height: 10, radius: 0 }, { transform: translate(i * 20, 0) });
    doc = insertNode(doc, s);
    ids.push(s.id);
  }
  return { doc, ids };
}

describe('scene graph', () => {
  it('insert keeps invariants and render order', () => {
    const { doc, ids } = docWith(3);
    expect(validateDocument(doc)).toEqual([]);
    expect(root(doc).children).toEqual(ids);
  });

  it('rejects duplicate ids and non-finite transforms', () => {
    const { doc, ids } = docWith(1);
    expect(() => insertNode(doc, doc.nodes[ids[0]])).toThrow(DocumentError);
    expect(() => updateNode(doc, ids[0], { transform: [NaN, 0, 0, 1, 0, 0] })).toThrow(DocumentError);
    expect(() => updateNode(doc, ids[0], { opacity: 2 })).toThrow(DocumentError);
  });

  it('remove deletes descendants and keeps the tree valid', () => {
    const { doc, ids } = docWith(3);
    const { doc: g, groupId } = groupNodes(doc, [ids[0], ids[1]]);
    const after = removeNodes(g, [groupId]);
    expect(validateDocument(after)).toEqual([]);
    expect(Object.keys(after.nodes)).not.toContain(ids[0]);
    expect(root(after).children).toEqual([ids[2]]);
  });

  it('group & ungroup preserve world positions', () => {
    const r = docWith(3);
    const ids = r.ids;
    let doc = r.doc;
    doc = updateNode(doc, ids[1], { transform: compose(translate(100, 50), rotation(0.5), scaling(2)) });
    const before = ids.map((id) => apply(worldMatrix(doc, id), { x: 3, y: 7 }));
    const { doc: g, groupId } = groupNodes(doc, ids);
    const g2 = updateNode(g, groupId, { transform: translate(0, 0) });
    expect(validateDocument(g2)).toEqual([]);
    ids.forEach((id, i) => {
      const p = apply(worldMatrix(g2, id), { x: 3, y: 7 });
      expect(p.x).toBeCloseTo(before[i].x, 9);
      expect(p.y).toBeCloseTo(before[i].y, 9);
    });
    // move the group, then ungroup: children must keep the group's offset
    const moved = updateNode(g2, groupId, { transform: compose(translate(30, 40), rotation(0.3)) });
    const mid = ids.map((id) => apply(worldMatrix(moved, id), { x: 3, y: 7 }));
    const { doc: u } = ungroup(moved, groupId);
    expect(validateDocument(u)).toEqual([]);
    ids.forEach((id, i) => {
      const p = apply(worldMatrix(u, id), { x: 3, y: 7 });
      expect(p.x).toBeCloseTo(mid[i].x, 9);
      expect(p.y).toBeCloseTo(mid[i].y, 9);
    });
    expect(root(u).children).toEqual(ids);
  });

  it('prevents cycles', () => {
    const { doc, ids } = docWith(2);
    const { doc: g, groupId } = groupNodes(doc, ids);
    const inner = createGroup('inner');
    const g2 = insertNode(g, inner, groupId);
    expect(() => moveNode(g2, groupId, inner.id)).toThrow(/itself/);
    expect(() => moveNode(g2, groupId, groupId)).toThrow();
  });

  it('reorder forward/back/front/backward', () => {
    const { doc, ids } = docWith(4);
    const f = reorder(doc, [ids[0]], 'front');
    expect(root(f).children.at(-1)).toBe(ids[0]);
    const b = reorder(doc, [ids[3]], 'back');
    expect(root(b).children[0]).toBe(ids[3]);
    const fw = reorder(doc, [ids[1]], 'forward');
    expect(root(fw).children).toEqual([ids[0], ids[2], ids[1], ids[3]]);
    const bw = reorder(doc, [ids[1]], 'backward');
    expect(root(bw).children).toEqual([ids[1], ids[0], ids[2], ids[3]]);
  });

  it('clone creates fresh ids and independent data', () => {
    const { doc, ids } = docWith(2);
    const { doc: g, groupId } = groupNodes(doc, ids);
    const { roots } = cloneSubtrees(g, [groupId]);
    const copies = roots[0];
    expect(copies.length).toBe(3);
    expect(copies.every((c) => !g.nodes[c.id])).toBe(true);
    const d2 = insertSubtree(g, copies);
    expect(validateDocument(d2)).toEqual([]);
    // mutating copy's geometry must not affect the original
    const copyRect = copies.find((c) => c.type === 'path')!;
    if (copyRect.type === 'path') copyRect.geometry.subpaths[0].points[0].x = 999;
    const orig = g.nodes[ids[0]];
    if (orig.type === 'path') expect(orig.geometry.subpaths[0].points[0].x).toBe(0);
  });

  it('documents are never mutated in place (structural sharing)', () => {
    const { doc, ids } = docWith(2);
    const frozen = JSON.stringify(doc);
    updateNode(doc, ids[0], { name: 'x' });
    removeNodes(doc, [ids[1]]);
    groupNodes(doc, ids);
    expect(JSON.stringify(doc)).toBe(frozen);
  });

  it('validation detects broken structure', () => {
    const { doc, ids } = docWith(2);
    const broken: FormativeDocument = { ...doc, nodes: { ...doc.nodes, [ids[0]]: { ...doc.nodes[ids[0]], parent: 'nope' } } };
    expect(validateDocument(broken).map((i) => i.code)).toContain('orphan');
    const r = root(doc) as GroupNode;
    const cyc: FormativeDocument = { ...doc, nodes: { ...doc.nodes, [r.id]: { ...r, children: [...r.children, ids[0]] } } };
    expect(validateDocument(cyc).map((i) => i.code)).toContain('multi-parent');
  });

  it('visibility is inherited', () => {
    const { doc, ids } = docWith(1);
    const { doc: g, groupId } = groupNodes(doc, ids);
    const hidden = updateNode(g, groupId, { visible: false });
    expect(isEffectivelyVisible(hidden, ids[0])).toBe(false);
    expect(isEffectivelyVisible(g, ids[0])).toBe(true);
    const t = createText('hi');
    expect(t.runs[0].text).toBe('hi');
  });
});
