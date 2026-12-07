// @vitest-environment happy-dom
/**
 * Graphic Styles (takeover §12.5, format v14): New from the selection, apply
 * (groups: everything inside; text: effects, opacity and blend only),
 * Redefine (objects still showing the old style follow it, edited ones keep
 * their look), Break Link, Duplicate, Rename, Delete, the file format and
 * Shift+F5 in the Illustrator preset.
 */
import { describe, expect, it } from 'vitest';
import { EditorEngine } from '../../src/app/engine';
import { RenderResources } from '../../src/engine/render/resources';
import { monoMeasurer } from '../../src/engine/text/layout';
import { createDocument, createShape, createText, makeFill, makeStroke, solid, rgba } from '../../src/core/document/factory';
import { groupNodes, insertNode, validateDocument } from '../../src/core/document/tree';
import type { FormativeDocument, PathNode, TextNode } from '../../src/core/document/types';
import { FORMAT_VERSION } from '../../src/core/document/types';
import {
  applyGraphicStyle, breakGraphicStyleLink, deleteGraphicStyle, duplicateGraphicStyle, graphicStyles, hasAppearance, newGraphicStyle,
  redefineGraphicStyle, renameGraphicStyle, selectionGraphicStyle,
} from '../../src/app/ops/graphicStyles';
import { checkDocumentSchema } from '../../src/core/serialization/schema';
import { migrate } from '../../src/core/serialization/migrations';
import { presetBindings } from '../../src/app/keymap';

const noIds = <T extends { id: string }>(xs: T[]) => xs.map(({ id: _i, ...r }) => r);

function setup() {
  const e = new EditorEngine();
  let doc: FormativeDocument = createDocument({ width: 400, height: 300 });
  const src = createShape({ kind: 'rect', x: 10, y: 10, width: 80, height: 60, radius: 0 }, {
    name: 'Source',
    fills: [makeFill(solid(rgba(255, 120, 0))), makeFill(solid(rgba(0, 0, 255)), 0.3)],
    strokes: [makeStroke(solid(rgba(20, 20, 20)), 4, { dash: [5, 2] })],
  });
  const a = createShape({ kind: 'ellipse', cx: 200, cy: 60, rx: 40, ry: 30 }, { name: 'A' });
  const b = createShape({ kind: 'rect', x: 10, y: 150, width: 50, height: 50, radius: 0 }, { name: 'B' });
  const word = createText('Hi', { transform: [1, 0, 0, 1, 250, 200] });
  doc = [src, a, b, word].reduce((d, n) => insertNode(d, n), doc);
  doc = { ...doc, nodes: { ...doc.nodes, [src.id]: { ...doc.nodes[src.id], opacity: 0.8, blendMode: 'multiply', fillOpacity: 0.6, effects: [{ id: 'x1', enabled: true, type: 'dropShadow', dx: 2, dy: 2, blur: 3, color: rgba(0, 0, 0), opacity: 0.5 }] } as PathNode } };
  doc = { ...doc, nodes: { ...doc.nodes, [src.id]: { ...(doc.nodes[src.id] as PathNode), pathEffects: [{ id: 'v1', enabled: true, type: 'roundCorners', radius: 6 }] } } };
  const s = e.openDocument(doc, new RenderResources(monoMeasurer));
  const steps = () => s.history.entries().past.length;
  return { e, s, src, a, b, word, steps };
}

describe('Graphic Styles', () => {
  it('New Graphic Style saves the selected object’s appearance with fresh ids and links the object; one undo step', () => {
    const { e, s, src, steps } = setup();
    s.setSelection([src.id]);
    const n0 = steps();
    const id = newGraphicStyle(e, 'Orange');
    expect(steps()).toBe(n0 + 1);
    const st = graphicStyles(s.doc)[0];
    expect(st).toMatchObject({ id, name: 'Orange', opacity: 0.8, blendMode: 'multiply', fillOpacity: 0.6 });
    const n = s.doc.nodes[src.id] as PathNode;
    expect(noIds(st.fills)).toEqual(noIds(n.fills));
    expect(noIds(st.strokes)).toEqual(noIds(n.strokes));
    expect(noIds(st.pathEffects)).toEqual(noIds(n.pathEffects!));
    expect(st.effects.map((x) => x.type)).toEqual(['dropShadow']);
    expect(st.fills[0].id).not.toBe(n.fills[0].id);
    expect(n.graphicStyle).toBe(id);
    expect(selectionGraphicStyle(s.doc, [src.id])).toBe(id);
    expect(checkDocumentSchema(s.doc)).toEqual([]);
    s.undo();
    expect(graphicStyles(s.doc)).toEqual([]);
    expect(s.doc.nodes[src.id].graphicStyle ?? null).toBeNull();
  });

  it('applying: paths take all of it; text only effects, opacity and blend; a group passes it to everything inside; one undo step', () => {
    const { e, s, src, a, b, word, steps } = setup();
    s.setSelection([src.id]);
    const id = newGraphicStyle(e);
    expect(graphicStyles(s.doc)[0].name).toBe('Graphic Style 1');
    s.execute('g', (d) => groupNodes(d, [b.id, word.id]).doc);
    const group = s.doc.nodes[b.id].parent!;
    s.setSelection([a.id, group]);
    const n0 = steps();
    expect(applyGraphicStyle(e, id)).toBe(3);
    expect(steps()).toBe(n0 + 1);
    const st = graphicStyles(s.doc)[0];
    for (const pid of [a.id, b.id]) {
      const p = s.doc.nodes[pid] as PathNode;
      expect(noIds(p.fills)).toEqual(noIds(st.fills));
      expect(p.fills[0].id).not.toBe(st.fills[0].id);
      expect(p).toMatchObject({ opacity: 0.8, blendMode: 'multiply', fillOpacity: 0.6, graphicStyle: id });
      expect(hasAppearance(p, st)).toBe(true);
    }
    const tx = s.doc.nodes[word.id] as TextNode;
    expect(tx).toMatchObject({ opacity: 0.8, blendMode: 'multiply', graphicStyle: id });
    expect(tx.effects.map((x) => x.type)).toEqual(['dropShadow']);
    expect(hasAppearance(tx, st)).toBe(true);
    // the group itself is not styled
    expect(s.doc.nodes[group]).toMatchObject({ opacity: 1, blendMode: 'normal' });
    expect(selectionGraphicStyle(s.doc, [a.id, group])).toBe(id);
    expect(validateDocument(s.doc)).toEqual([]);
  });

  it('Redefine: objects still showing the style follow it; an edited object keeps its look; one undo step', () => {
    const { e, s, src, a, b, steps } = setup();
    s.setSelection([src.id]);
    const id = newGraphicStyle(e);
    s.setSelection([a.id, b.id]);
    applyGraphicStyle(e, id);
    // B is edited afterwards: its link no longer has an effect
    s.execute('edit', (d) => ({ ...d, nodes: { ...d.nodes, [b.id]: { ...(d.nodes[b.id] as PathNode), fills: [makeFill(solid(rgba(0, 200, 0)))] } } }));
    expect(selectionGraphicStyle(s.doc, [b.id])).toBeNull();
    // the source changes colour, then redefines the style
    s.execute('edit', (d) => ({ ...d, nodes: { ...d.nodes, [src.id]: { ...(d.nodes[src.id] as PathNode), fills: [makeFill(solid(rgba(128, 0, 128)))], opacity: 1 } } }));
    s.setSelection([src.id]);
    const n0 = steps();
    expect(redefineGraphicStyle(e, id)).toBe(1);
    expect(steps()).toBe(n0 + 1);
    const pa = s.doc.nodes[a.id] as PathNode;
    expect(pa.fills.map((f) => f.paint)).toEqual([solid(rgba(128, 0, 128))]);
    expect(pa.opacity).toBe(1);
    expect((s.doc.nodes[b.id] as PathNode).fills.map((f) => f.paint)).toEqual([solid(rgba(0, 200, 0))]);
    expect(graphicStyles(s.doc)[0].fills.map((f) => f.paint)).toEqual([solid(rgba(128, 0, 128))]);
  });

  it('Break Link, Duplicate, Rename (typing merges into one step), Delete (objects keep their look)', () => {
    const { e, s, src, a, steps } = setup();
    s.setSelection([src.id]);
    const id = newGraphicStyle(e, 'One');
    s.setSelection([a.id]);
    applyGraphicStyle(e, id);
    breakGraphicStyleLink(e);
    expect(s.doc.nodes[a.id].graphicStyle).toBeNull();
    const look = (s.doc.nodes[a.id] as PathNode).fills;
    const copy = duplicateGraphicStyle(e, id, 'copy');
    expect(graphicStyles(s.doc).map((x) => x.name)).toEqual(['One', 'One copy']);
    expect(graphicStyles(s.doc)[1].fills[0].id).not.toBe(graphicStyles(s.doc)[0].fills[0].id);
    const n0 = steps();
    renameGraphicStyle(e, copy, 'T');
    renameGraphicStyle(e, copy, 'Tw');
    renameGraphicStyle(e, copy, 'Two');
    expect(steps()).toBe(n0 + 1);
    expect(graphicStyles(s.doc)[1].name).toBe('Two');
    deleteGraphicStyle(e, id);
    expect(graphicStyles(s.doc).map((x) => x.name)).toEqual(['Two']);
    expect(s.doc.nodes[src.id].graphicStyle).toBeNull();
    expect((s.doc.nodes[a.id] as PathNode).fills).toEqual(look);
    s.setSelection([]);
    expect(() => newGraphicStyle(e)).toThrow('error.selectObjectForStyle');
    expect(() => applyGraphicStyle(e, 'nope')).toThrow('error.noGraphicStyle');
  });
});

describe('graphic styles in the file', () => {
  it('format 14: the schema checks the styles and links; v13 files migrate unchanged', () => {
    const { e, s, src } = setup();
    s.setSelection([src.id]);
    newGraphicStyle(e);
    const st = graphicStyles(s.doc)[0];
    expect(checkDocumentSchema({ ...s.doc, graphicStyles: [{ ...st, fillOpacity: 2 }] }).join()).toContain('graphicStyles[0].fillOpacity');
    expect(checkDocumentSchema({ ...s.doc, graphicStyles: [{ ...st, fills: 'x' }] }).join()).toContain('graphicStyles[0].fills');
    expect(checkDocumentSchema({ ...s.doc, nodes: { ...s.doc.nodes, [src.id]: { ...s.doc.nodes[src.id], graphicStyle: 5 } } }).join()).toContain('graphicStyle');
    expect(FORMAT_VERSION).toBeGreaterThanOrEqual(14);
    const raw = { ...createDocument({ width: 10, height: 10 }), formatVersion: 13 };
    const m = migrate(raw as never, 13);
    expect(m.applied[0]).toBe(13);
    expect({ ...m.doc, formatVersion: 13 }).toEqual(raw);
  });

  it('Shift+F5 opens the Graphic Styles panel in the Illustrator preset', () => {
    expect(presetBindings('illustrator')['cmd:window.panel.graphicStyles']).toEqual(['Shift+F5']);
    expect(presetBindings('formative')['cmd:window.panel.graphicStyles'] ?? []).toEqual([]);
  });
});
