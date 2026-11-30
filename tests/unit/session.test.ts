import { describe, expect, it } from 'vitest';
import { DocSession } from '../../src/app/session';
import { RenderResources } from '../../src/engine/render/resources';
import { monoMeasurer } from '../../src/engine/text/layout';
import { createDocument, createShape } from '../../src/core/document/factory';
import { insertNode, updateNode } from '../../src/core/document/tree';
import { Surface } from '../../src/engine/raster/surface';
import { StrokeSession, defaultBrush } from '../../src/engine/raster/brush';

const mk = () => new DocSession(createDocument({ width: 100, height: 100 }), new RenderResources(monoMeasurer));
const rect = () => createShape({ kind: 'rect', x: 0, y: 0, width: 10, height: 10, radius: 0 });

describe('DocSession transactions (§16, §37)', () => {
  it('execute → undo restores an equivalent document; redo reapplies (§69.2)', () => {
    const s = mk();
    const before = s.doc;
    const r = rect();
    s.execute('add', (d) => insertNode(d, r));
    const after = s.doc;
    expect(s.dirty).toBe(true);
    s.undo();
    expect(s.doc.nodes).toEqual(before.nodes);
    expect(s.doc.nodes[r.id]).toBeUndefined();
    s.redo();
    expect(s.doc.nodes).toEqual(after.nodes);
  });

  it('a node edited after an undo never reuses a revision it had with other content (render caches compare id:rev)', () => {
    const s = mk();
    const r = rect();
    s.execute('add', (d) => insertNode(d, r));
    s.execute('red', (d) => updateNode(d, r.id, { opacity: 0.5 }));
    const undone = s.doc.nodes[r.id];
    s.undo();
    s.execute('other', (d) => updateNode(d, r.id, { opacity: 0.25 }));
    const now = s.doc.nodes[r.id];
    expect(now.opacity).toBe(0.25);
    expect(now.rev).not.toBe(undone.rev);
    expect(now.rev).toBeGreaterThan(undone.rev);
  });

  it('save after edit A → undo → edit B is unsaved (B must not look saved, or autosave would skip it)', () => {
    const s = mk();
    const r = rect();
    s.execute('add', (d) => insertNode(d, r));
    s.execute('A', (d) => updateNode(d, r.id, { opacity: 0.5 }));
    s.markSaved(s.doc.rev);
    expect(s.dirty).toBe(false);
    s.undo();
    expect(s.dirty).toBe(true);
    s.execute('B', (d) => updateNode(d, r.id, { opacity: 0.25 }));
    expect(s.dirty).toBe(true);
    // undoing B and redoing A returns exactly to the saved document
    s.undo();
    s.redo();
    expect(s.doc.nodes[r.id].opacity).toBe(0.25);
  });

  it('a change to document-level fields only (e.g. the name) makes the document unsaved', () => {
    const s = mk();
    s.markSaved(s.doc.rev);
    s.execute('rename', (d) => ({ ...d, name: 'Renamed' }));
    expect(s.dirty).toBe(true);
    s.undo();
    expect(s.dirty).toBe(false);
  });

  it('a drag (many live updates) is one undo step', () => {
    const s = mk();
    const r = rect();
    s.execute('add', (d) => insertNode(d, r));
    s.begin('move');
    for (let i = 1; i <= 50; i++) s.update((d) => updateNode(d, r.id, { transform: [1, 0, 0, 1, i, 0] }));
    s.commit();
    expect(s.history.entries().past.length).toBe(2);
    s.undo();
    expect(s.doc.nodes[r.id].transform[4]).toBe(0);
  });

  it('exceptions roll back atomically and invalid documents are rejected', () => {
    const s = mk();
    const r = rect();
    s.execute('add', (d) => insertNode(d, r));
    const snap = s.doc;
    expect(() => s.execute('bad', (d) => insertNode(d, r))).toThrow(); // duplicate id
    expect(s.doc).toBe(snap);
    expect(() =>
      s.execute('orphan', (d) => ({ ...d, nodes: { ...d.nodes, x: { ...d.nodes[r.id], id: 'x', parent: 'nope' } } })),
    ).toThrow(/rejected/);
    expect(s.doc).toBe(snap);
  });

  it('pixel strokes undo through tile patches; read-only blocks edits', () => {
    const s = mk();
    const surf = new Surface(64, 64);
    s.begin('paint');
    const st = new StrokeSession(surf, { ...defaultBrush({ r: 255, g: 0, b: 0, a: 1 }), size: 10, smoothing: 0 }, { mode: 'paint' });
    st.addPoint({ x: 32, y: 32, pressure: 1 });
    s.addEffect(st.end());
    s.commit();
    expect(surf.getPixel(32, 32)[3]).toBe(255);
    s.undo();
    expect(surf.getPixel(32, 32)[3]).toBe(0);
    s.redo();
    expect(surf.getPixel(32, 32)[3]).toBe(255);
    s.readOnly = true;
    expect(() => s.execute('x', (d) => d)).toThrow();
  });

  it('editor-only steps (pixel selection) are undoable without dirtying the document', () => {
    const s = mk();
    const rev = s.doc.rev;
    s.begin('sel', undefined, true);
    let flag = false;
    s.addEffect({ undo: () => (flag = false), redo: () => (flag = true), bytes: 0 });
    flag = true;
    s.commit();
    expect(s.doc.rev).toBe(rev);
    expect(s.dirty).toBe(false);
    s.undo();
    expect(flag).toBe(false);
  });
});
