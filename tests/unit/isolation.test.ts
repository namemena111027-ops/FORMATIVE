// @vitest-environment happy-dom
/** Isolation mode: entering / leaving, picking, Select All, where new and pasted objects go, and how undo and outside selections end it. */
import { describe, expect, it } from 'vitest';
import { EditorEngine } from '../../src/app/engine';
import { COMMANDS, isEnabled } from '../../src/app/commands';
import { RenderResources } from '../../src/engine/render/resources';
import { monoMeasurer } from '../../src/engine/text/layout';
import { createDocument, createShape, makeFill, solid, rgba } from '../../src/core/document/factory';
import { insertNode, updateNode } from '../../src/core/document/tree';
import { groupSelection } from '../../src/app/ops/layers';
import { enterIsolation, exitIsolation, isolationPath, isolationScope } from '../../src/app/ops/isolation';
import { hitTest, nodesInRect } from '../../src/tools/common';
import { copySelection, pasteInternal } from '../../src/app/ops/clipboard';
import type { FormativeDocument, GroupNode } from '../../src/core/document/types';

const cmd = (id: string) => COMMANDS.find((c) => c.id === id)!;
/** A (20,20 40×40) and B (100,20) grouped as G; C (200,20) outside; D (100,120) grouped with G as Outer */
function scene() {
  let doc: FormativeDocument = createDocument({ width: 400, height: 300 });
  const ids: string[] = [];
  for (const [x, y] of [[20, 20], [100, 20], [200, 20], [100, 120]]) {
    const r = createShape({ kind: 'rect', x, y, width: 40, height: 40, radius: 0 }, { fills: [makeFill(solid(rgba(200, 0, 0)))] });
    doc = insertNode(doc, r);
    ids.push(r.id);
  }
  const e = new EditorEngine();
  const s = e.openDocument(doc, new RenderResources(monoMeasurer));
  const [a, b, c, d] = ids;
  s.setSelection([a, b]);
  const g = groupSelection(e);
  s.setSelection([g, d]);
  const outer = groupSelection(e);
  s.setSelection([]);
  return { e, s, a, b, c, d, g, outer };
}
const children = (s: { doc: FormativeDocument }, id: string) => (s.doc.nodes[id] as GroupNode).children;

describe('isolation mode', () => {
  it('only groups can be isolated; the path runs from the outermost group; nothing is added to the history', () => {
    const { e, s, a, g, outer } = scene();
    const past = s.history.entries().past.length;
    expect(() => enterIsolation(e, a)).toThrow('error.noGroup');
    expect(() => enterIsolation(e, s.doc.rootId)).toThrow('error.noGroup');
    expect(isEnabled(e, cmd('object.isolate'))).toBe('reason.need.group');
    expect(isEnabled(e, cmd('object.exitIsolation'))).toBe('reason.notIsolated');
    s.setSelection([outer]);
    expect(isEnabled(e, cmd('object.isolate'))).toBe(true);
    cmd('object.isolate').run(e);
    expect(s.isolated).toBe(outer);
    expect(s.selection).toEqual([]);
    enterIsolation(e, g, [a]);
    expect(isolationPath(s)).toEqual([outer, g]);
    expect(s.selection).toEqual([a]);
    expect(s.history.entries().past.length).toBe(past);
    s.execute('lock', (d) => updateNode(d, outer, { locked: true }));
    exitIsolation(e, 'all');
    expect(() => enterIsolation(e, g)).toThrow('error.locked');
  });

  it('picking, marquee and Select All stay inside the isolated group', () => {
    const { e, s, a, b, c, g } = scene();
    enterIsolation(e, g);
    expect(isolationScope(s)).toBe(g);
    expect(hitTest(s, { x: 40, y: 40 })).toBe(a); // a child of the isolated group, not the group
    expect(hitTest(s, { x: 220, y: 40 })).toBeNull(); // C is outside
    expect(hitTest(s, { x: 120, y: 140 })).toBeNull(); // D too
    expect(nodesInRect(s, { x: 0, y: 0, width: 400, height: 300 })).toEqual([a, b]);
    cmd('select.allObjects').run(e);
    expect(s.selection).toEqual([a, b]);
    expect(s.isolated).toBe(g);
    void c;
  });

  it('new and pasted objects go into the isolated group', async () => {
    const { e, s, a, g } = scene();
    enterIsolation(e, g);
    const r = createShape({ kind: 'rect', x: 300, y: 200, width: 10, height: 10, radius: 0 }, {});
    e.addNodes('history.shape', [r]);
    expect(children(s, g).at(-1)).toBe(r.id);
    expect(s.isolated).toBe(g);
    s.setSelection([a]);
    await copySelection(e);
    s.setSelection([]);
    const front = pasteInternal(e, true, 'front');
    expect(children(s, g).at(-1)).toBe(front[0]);
    s.setSelection([]);
    const back = pasteInternal(e, true, 'back');
    expect(children(s, g)[0]).toBe(back[0]);
    expect(s.isolated).toBe(g);
  });

  it('leaving: one level up selects the group just left; to an outer level; completely; choosing an outside object leaves too', () => {
    const { e, s, a, c, g, outer } = scene();
    enterIsolation(e, outer);
    enterIsolation(e, g);
    exitIsolation(e, 'up');
    expect(s.isolated).toBe(outer);
    expect(s.selection).toEqual([g]);
    enterIsolation(e, g);
    exitIsolation(e, outer);
    expect(s.isolated).toBe(outer);
    enterIsolation(e, g);
    exitIsolation(e, 'all');
    expect(s.isolated).toBeNull();
    expect(s.selection).toEqual([outer]);
    // e.g. clicking C in the Layers panel
    enterIsolation(e, g, [a]);
    s.setSelection([c]);
    expect(s.isolated).toBeNull();
    expect(s.selection).toEqual([c]);
  });

  it('undo that removes the isolated group ends isolation; undo keeps the selection inside the group', () => {
    const { e, s, a, b, c, g } = scene();
    // move C while not isolated, then isolate: undoing the move restores a selection outside → dropped
    s.setSelection([c]);
    s.execute('move', (d) => updateNode(d, c, { transform: [1, 0, 0, 1, 5, 0] }));
    enterIsolation(e, g, [a]);
    s.undo();
    expect(s.isolated).toBe(g);
    expect(s.selection.every((id) => id === a || id === b)).toBe(true);
    // undo until the group is gone (two groupings)
    exitIsolation(e, 'all');
    s.undo();
    enterIsolation(e, g);
    s.undo();
    expect(s.doc.nodes[g]).toBeUndefined();
    expect(s.isolated).toBeNull();
  });
});
