// @vitest-environment happy-dom
/**
 * Layers ▸ Release to Layers (takeover §12.1): Sequence puts each object of
 * the selected group into a pass-through group of its own; Build adds copies
 * of the objects below; clipping sets stay together; one undo step; when the
 * commands are not available, and why.
 */
import { describe, expect, it } from 'vitest';
import { EditorEngine } from '../../src/app/engine';
import { COMMANDS, isEnabled, runCommand } from '../../src/app/commands';
import { RenderResources } from '../../src/engine/render/resources';
import { monoMeasurer } from '../../src/engine/text/layout';
import { createDocument, createGroup, createShape, makeFill, solid, rgba } from '../../src/core/document/factory';
import { insertNode, updateNode, worldMatrix } from '../../src/core/document/tree';
import { groupSelection } from '../../src/app/ops/layers';
import { clippingSets } from '../../src/app/ops/releaseLayers';
import { worldBounds } from '../../src/engine/render/bounds';
import type { FormativeDocument, GroupNode, PathNode } from '../../src/core/document/types';

const cmd = (id: string) => COMMANDS.find((c) => c.id === id)!;
const kids = (s: { doc: FormativeDocument }, id: string) => (s.doc.nodes[id] as GroupNode).children;

/** four squares A–D (bottom to top) in a group G moved by (5, 7) */
function scene() {
  let doc: FormativeDocument = createDocument({ width: 400, height: 300 });
  const ids: string[] = [];
  ['A', 'B', 'C', 'D'].forEach((name, i) => {
    const r = createShape({ kind: 'rect', x: 20 + 60 * i, y: 20, width: 40, height: 40, radius: 0 }, { name, fills: [makeFill(solid(rgba(50 * i, 0, 0)))] });
    doc = insertNode(doc, r);
    ids.push(r.id);
  });
  const e = new EditorEngine();
  const s = e.openDocument(doc, new RenderResources(monoMeasurer));
  s.setSelection(ids);
  const g = groupSelection(e);
  s.execute('move', (d) => updateNode(d, g, { transform: [1, 0, 0, 1, 5, 7] }));
  s.setSelection([g]);
  return { e, s, ids, g };
}

describe('Release to Layers', () => {
  it('Sequence: each object in a pass-through group of its own, in order, where it was; one undo step', () => {
    const { e, s, ids, g } = scene();
    const before = ids.map((id) => worldBounds(s.doc, id, monoMeasurer));
    const steps = s.history.entries().past.length;
    runCommand(e, 'layer.release.sequence');
    const groups = kids(s, g);
    expect(groups).toHaveLength(4);
    expect(s.selection).toEqual(groups);
    groups.forEach((gid, k) => {
      const n = s.doc.nodes[gid] as GroupNode;
      expect(n.type).toBe('group');
      expect(n.name).toBe(`Layer ${k + 1}`);
      expect(n.passThrough).toBe(true);
      expect(n.children).toEqual([ids[k]]);
    });
    expect(ids.map((id) => worldBounds(s.doc, id, monoMeasurer))).toEqual(before);
    expect(worldMatrix(s.doc, ids[0])).toEqual([1, 0, 0, 1, 5, 7]);
    expect(s.history.entries().past.length).toBe(steps + 1);
    s.undo();
    expect(kids(s, g)).toEqual(ids);
  });

  it('Build: the n-th group holds the n-th object over copies of those below it', () => {
    const { e, s, ids, g } = scene();
    runCommand(e, 'layer.release.build');
    const groups = kids(s, g);
    expect(groups).toHaveLength(4);
    groups.forEach((gid, k) => {
      const c = kids(s, gid);
      expect(c).toHaveLength(k + 1);
      // the original on top, copies (new objects, same names, shapes and places) below
      expect(c[k]).toBe(ids[k]);
      for (let j = 0; j < k; j++) {
        expect(c[j]).not.toBe(ids[j]);
        const copy = s.doc.nodes[c[j]] as PathNode, orig = s.doc.nodes[ids[j]] as PathNode;
        expect(copy.name).toBe(orig.name);
        expect(copy.shape).toEqual(orig.shape);
        expect(worldBounds(s.doc, c[j], monoMeasurer)).toEqual(worldBounds(s.doc, ids[j], monoMeasurer));
      }
    });
    // 4 groups + 1 + 2 + 3 + 4 objects inside G
    expect(Object.values(s.doc.nodes).filter((n) => n.parent && (n.parent === g || groups.includes(n.parent)))).toHaveLength(4 + 10);
    s.undo();
    expect(kids(s, g)).toEqual(ids);
  });

  it('an object clipped to the one below stays with it in one group', () => {
    const { e, s, ids, g } = scene();
    s.execute('clip', (d) => updateNode(d, ids[2], { clipped: true }));
    s.setSelection([g]);
    expect(clippingSets(s.doc, g)).toEqual([[ids[0]], [ids[1], ids[2]], [ids[3]]]);
    runCommand(e, 'layer.release.sequence');
    const groups = kids(s, g);
    expect(groups.map((x) => kids(s, x))).toEqual([[ids[0]], [ids[1], ids[2]], [ids[3]]]);
    expect(s.doc.nodes[ids[2]].clipped).toBe(true);
  });

  it('needs exactly one ordinary group with something in it', () => {
    const { e, s, ids, g } = scene();
    const seq = cmd('layer.release.sequence');
    expect(isEnabled(e, seq)).toBe(true);
    s.setSelection([]);
    expect(isEnabled(e, seq)).toBe('reason.noSelection');
    s.setSelection([ids[0]]);
    expect(isEnabled(e, seq)).toBe('reason.need.group');
    const empty = createGroup('Empty');
    s.execute('add', (d) => insertNode(d, empty));
    s.setSelection([empty.id]);
    expect(isEnabled(e, seq)).toBe('reason.emptyGroup');
    s.setSelection([empty.id, g]);
    expect(isEnabled(e, cmd('layer.release.build'))).toBe('reason.need.group');
    s.execute('live', (d) => updateNode(d, g, { live: { kind: 'repeat', mode: 'grid', rows: 2, cols: 2, gapX: 10, gapY: 10 } } as never));
    s.setSelection([g]);
    expect(isEnabled(e, seq)).toBe('reason.notLiveGroup');
  });
});
