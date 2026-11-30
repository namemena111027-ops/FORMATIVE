import type { EditorEngine } from '../engine';
import type { ID, PathNode, SceneNode } from '../../core/document/types';
import { transformGeometry } from '../../core/geometry/path';
import { matchGeometries, lerpGeometry } from '../../core/geometry/blend';
import { lerpAppearance } from '../../core/document/live';
import { compose, invert, multiply, rotation, translate, IDENTITY, type Mat } from '../../core/geometry/matrix';
import { worldMatrix, parentWorldMatrix, insertNode, insertSubtree, groupNodes, cloneSubtrees, sortByRenderOrder, topLevelOnly } from '../../core/document/tree';
import { createPath } from '../../core/document/factory';
import { newId } from '../../core/document/ids';
import { worldBounds } from '../../engine/render/bounds';

/*
 * Blend and Repeat, expanded (VEC-22): both produce ordinary, editable
 * objects; changing the originals afterwards does not update the copies.
 * The live versions (VEC-24) are in ./live and share the same geometry
 * (core/geometry/blend, core/document/live).
 */

// ── Blend ──────────────────────────────────────────────────────────────────

/**
 * Blend (expanded): `steps` intermediate paths between the two selected
 * paths, interpolating anchors and handles, solid colours, stroke widths and
 * opacity. Result: a group with the start path, the steps and the end path.
 */
export function blendPaths(engine: EditorEngine, steps: number): ID {
  const s = engine.requireActive();
  const ids = sortByRenderOrder(s.doc, topLevelOnly(s.doc, engine.editableSelection()));
  const paths = ids.map((id) => s.doc.nodes[id]).filter((n): n is PathNode => n?.type === 'path');
  if (paths.length !== 2 || ids.length !== 2) throw new Error('error.blendNeedsTwoPaths');
  if (!(steps >= 1 && steps <= 200 && Number.isInteger(steps))) throw new Error('error.blendSteps');
  const [A, B] = paths;
  const ga = transformGeometry(A.geometry, worldMatrix(s.doc, A.id));
  const gb = transformGeometry(B.geometry, worldMatrix(s.doc, B.id));
  const pairs = matchGeometries(ga, gb);
  if (!pairs) throw new Error('error.blendSubpaths');
  let groupId = '';
  s.execute('history.blend', (doc) => {
    const parentId = A.parent ?? doc.rootId;
    const toParent: Mat = invert(parentWorldMatrix(doc, A.id)) ?? IDENTITY;
    let d = doc;
    const created: ID[] = [];
    for (let k = 1; k <= steps; k++) {
      const t = k / (steps + 1);
      const world = lerpGeometry(pairs, t, A.geometry.fillRule);
      const { fills, strokes, opacity } = lerpAppearance(A, B, t, (kind) => newId(kind));
      const node = createPath(transformGeometry(world, toParent), { name: `${A.name} ↔ ${B.name} ${k}`, fills, strokes });
      node.opacity = opacity;
      const parent = d.nodes[parentId];
      const idx = parent.type === 'group' ? parent.children.indexOf(A.id) + k : undefined;
      d = insertNode(d, node, parentId, idx);
      created.push(node.id);
    }
    const g = groupNodes(d, [A.id, ...created, B.id], 'Blend');
    groupId = g.groupId;
    return g.doc;
  });
  s.setSelection([groupId]);
  return groupId;
}

// ── Repeat ─────────────────────────────────────────────────────────────────

/** Repeat (expanded) in a grid: copies of the selection, `gap` apart, grouped with the original. */
export function repeatGrid(engine: EditorEngine, cols: number, rows: number, gapX: number, gapY: number): ID {
  const s = engine.requireActive();
  const ids = topLevelOnly(s.doc, engine.editableSelection());
  if (!ids.length) throw new Error('error.nothingSelected');
  if (!(cols >= 1 && rows >= 1 && cols * rows >= 2 && cols * rows <= 2500)) throw new Error('error.repeatCount');
  const b = selectionBounds(s, ids);
  return repeatWith(engine, ids, 'Repeat', (k) => {
    const c = k % cols, r = Math.floor(k / cols);
    return translate(c * (b.width + gapX), r * (b.height + gapY));
  }, cols * rows);
}

/** Repeat (expanded) around a circle: `count` copies rotated about a centre `radius` below the selection's centre. */
export function repeatRadial(engine: EditorEngine, count: number, radius: number, totalAngle = 360): ID {
  const s = engine.requireActive();
  const ids = topLevelOnly(s.doc, engine.editableSelection());
  if (!ids.length) throw new Error('error.nothingSelected');
  if (!(count >= 2 && count <= 2500)) throw new Error('error.repeatCount');
  const b = selectionBounds(s, ids);
  const c = { x: b.x + b.width / 2, y: b.y + b.height / 2 + radius };
  const full = Math.abs(totalAngle - 360) < 1e-9;
  const step = ((totalAngle * Math.PI) / 180) / (full ? count : Math.max(1, count - 1));
  return repeatWith(engine, ids, 'Radial Repeat', (k) => compose(translate(c.x, c.y), rotation(step * k), translate(-c.x, -c.y)), count);
}

function selectionBounds(s: ReturnType<EditorEngine['requireActive']>, ids: ID[]) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const id of ids) {
    const r = worldBounds(s.doc, id, s.res.measurer, false);
    if (!r) continue;
    x0 = Math.min(x0, r.x);
    y0 = Math.min(y0, r.y);
    x1 = Math.max(x1, r.x + r.width);
    y1 = Math.max(y1, r.y + r.height);
  }
  if (!Number.isFinite(x0)) throw new Error('error.nothingSelected');
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

/** Copy the selection `total − 1` times; copy k gets world transform `place(k)` applied on top of its own. */
function repeatWith(engine: EditorEngine, ids: ID[], name: string, place: (k: number) => Mat, total: number): ID {
  const s = engine.requireActive();
  let groupId = '';
  s.execute('history.repeat', (doc) => {
    let d = doc;
    const all: ID[] = [...ids];
    for (let k = 1; k < total; k++) {
      const { roots } = cloneSubtrees(d, ids);
      roots.forEach((list, i) => {
        const orig = d.nodes[ids[i]];
        const parentId = orig.parent ?? d.rootId;
        const pw = parentWorldMatrix(d, orig.id);
        const pinv = invert(pw) ?? IDENTITY;
        // world placement: parent⁻¹ · place · parent · own
        const top = list[0] as SceneNode;
        top.transform = multiply(multiply(pinv, multiply(place(k), pw)), orig.transform);
        d = insertSubtree(d, list, parentId);
        all.push(top.id);
      });
    }
    const g = groupNodes(d, all, name);
    groupId = g.groupId;
    return g.doc;
  });
  s.setSelection([groupId]);
  return groupId;
}
