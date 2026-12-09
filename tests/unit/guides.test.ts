// @vitest-environment happy-dom
/**
 * Guides (takeover §14): Make Guides / Release Guides (format v12 path
 * guides), choosing, moving, nudging and deleting a guide with the Selection
 * tool, Lock Guides, snapping to a path guide, and the file format.
 */
import { describe, expect, it } from 'vitest';
import { EditorEngine } from '../../src/app/engine';
import { RenderResources } from '../../src/engine/render/resources';
import { monoMeasurer } from '../../src/engine/text/layout';
import { createDocument, createPath, makeFill, makeStroke, solid, rgba } from '../../src/core/document/factory';
import { insertNode } from '../../src/core/document/tree';
import type { FormativeDocument, Guide, PathGuide, PathNode } from '../../src/core/document/types';
import { FORMAT_VERSION } from '../../src/core/document/types';
import { rectSubPath } from '../../src/core/geometry/shapes';
import { compose, scaling, translate } from '../../src/core/geometry/matrix';
import { worldBounds } from '../../src/engine/render/bounds';
import { addGuides, DEFAULT_GUIDE_LAYOUT, layoutGuidePositions, makeGuides, movedGuide, pathGuideWorld, releaseGuides } from '../../src/app/ops/guides';
import { runCommand } from '../../src/app/commands';
import { checkDocumentSchema } from '../../src/core/serialization/schema';
import { migrate } from '../../src/core/serialization/migrations';
import { selectTool } from '../../src/tools/select';
import { snapPoint } from '../../src/tools/snap';
import { presetBindings } from '../../src/app/keymap';
import type { ToolPointer } from '../../src/tools/types';

function setup(guides: Guide[] = []) {
  const e = new EditorEngine();
  let doc: FormativeDocument = { ...createDocument({ width: 400, height: 300 }), guides };
  // a 20 × 10 rectangle, scaled 2× and moved to (100, 50): world 100…140 × 50…70, with a gradient and a stroke
  const p = createPath(
    { fillRule: 'nonzero', subpaths: [rectSubPath(0, 0, 20, 10)] },
    {
      name: 'Box',
      fills: [makeFill({ type: 'linear', stops: [{ offset: 0, color: rgba(255, 0, 0) }, { offset: 1, color: rgba(0, 0, 255) }], x1: 0, y1: 0, x2: 20, y2: 0 })],
      strokes: [makeStroke(solid(rgba(0, 0, 0)), 3)],
      transform: compose(translate(100, 50), scaling(2)),
    },
  );
  doc = insertNode(doc, p);
  const s = e.openDocument(doc, new RenderResources(monoMeasurer));
  e.setTool('select');
  const ctx = e.toolContext();
  const ptr = (world: { x: number; y: number }, screen = s.worldToScreen(world), buttons = 1, shift = false): ToolPointer => ({ world, screen, button: 0, buttons, shift, alt: false, mod: false, pressure: 0.5, tiltX: 0, tiltY: 0, pointerType: 'mouse', time: 0 });
  const at = (x: number, y: number, buttons = 1) => ptr({ x, y }, undefined, buttons);
  const drag = (x1: number, y1: number, x2: number, y2: number, end?: ToolPointer) => {
    selectTool.down!(ctx, at(x1, y1));
    for (let k = 1; k <= 4; k++) selectTool.move!(ctx, at(x1 + ((x2 - x1) * k) / 4, y1 + ((y2 - y1) * k) / 4));
    selectTool.up!(ctx, end ?? at(x2, y2, 0));
  };
  const steps = () => s.history.entries().past.length;
  return { e, s, ctx, at, ptr, drag, steps, id: p.id };
}

const round = (r: { x: number; y: number; width: number; height: number } | null) => r && { x: Math.round(r.x * 1e6) / 1e6, y: Math.round(r.y * 1e6) / 1e6, width: Math.round(r.width * 1e6) / 1e6, height: Math.round(r.height * 1e6) / 1e6 };

describe('Make Guides and Release Guides', () => {
  it('a selected path becomes a guide of the same shape and place, in one undo step', () => {
    const { e, s, steps, id } = setup();
    const before = round(worldBounds(s.doc, id, monoMeasurer, false));
    s.setSelection([id]);
    const n0 = steps();
    expect(makeGuides(e)).toBe(1);
    expect(s.doc.nodes[id]).toBeUndefined();
    expect(s.selection).toEqual([]);
    expect(steps()).toBe(n0 + 1);
    const g = s.doc.guides[0] as PathGuide;
    expect(g.axis).toBe('path');
    const w = pathGuideWorld(g).subpaths[0].points.map((q) => [Math.round(q.x), Math.round(q.y)]);
    expect(w).toEqual([[100, 50], [140, 50], [140, 70], [100, 70]]);
    expect(before).toEqual({ x: 100, y: 50, width: 40, height: 20 });
    s.undo();
    expect(s.doc.nodes[id]).toBeDefined();
    expect(s.doc.guides).toEqual([]);
  });

  it('Release Guides gives the same path back: transform, gradient, stroke and name', () => {
    const { e, s, id } = setup();
    const orig = s.doc.nodes[id] as PathNode;
    s.setSelection([id]);
    makeGuides(e);
    expect(releaseGuides(e)).toBe(1);
    expect(s.doc.guides).toEqual([]);
    const back = s.doc.nodes[s.selection[0]] as PathNode;
    expect(back.type).toBe('path');
    expect(back.name).toBe('Box');
    expect(back.transform).toEqual(orig.transform);
    expect(back.geometry).toEqual(orig.geometry);
    expect(back.fills).toEqual(orig.fills);
    expect(back.strokes).toEqual(orig.strokes);
    expect(round(worldBounds(s.doc, back.id, monoMeasurer))).toEqual(round(worldBounds({ ...s.doc, nodes: { ...s.doc.nodes, [orig.id]: orig } }, orig.id, monoMeasurer)));
  });

  it('only paths become guides; nothing to release is an error, and ruler guides stay guides', () => {
    const { e, s } = setup([{ id: 'gx', axis: 'x', position: 30 }]);
    s.setSelection([]);
    expect(() => makeGuides(e)).toThrow('error.guidesNeedPaths');
    expect(() => releaseGuides(e)).toThrow('error.noPathGuides');
    expect(s.doc.guides).toEqual([{ id: 'gx', axis: 'x', position: 30 }]);
  });

  it('with a guide chosen, Release Guides releases that one only', () => {
    const { e, s, id } = setup();
    const p2 = createPath({ fillRule: 'nonzero', subpaths: [rectSubPath(300, 200, 10, 10)] }, { name: 'Two' });
    s.execute('test', (d) => insertNode(d, p2));
    s.setSelection([id, p2.id]);
    makeGuides(e);
    expect(s.doc.guides.length).toBe(2);
    s.selectedGuide = s.doc.guides[1].id;
    releaseGuides(e);
    expect(s.doc.guides.length).toBe(1);
    expect((s.doc.nodes[s.selection[0]] as PathNode).name).toBe('Two');
  });

  it('moving a guide: ruler guides along their axis in whole units, path guides by their transform', () => {
    expect(movedGuide({ id: 'a', axis: 'x', position: 10 }, 5.4, 99)).toEqual({ id: 'a', axis: 'x', position: 15 });
    expect(movedGuide({ id: 'a', axis: 'y', position: 10 }, 99, -2.6)).toEqual({ id: 'a', axis: 'y', position: 7 });
    const g: PathGuide = { id: 'p', axis: 'path', geometry: { fillRule: 'nonzero', subpaths: [rectSubPath(0, 0, 1, 1)] }, transform: scaling(2) };
    expect((movedGuide(g, 3, 4) as PathGuide).transform).toEqual([2, 0, 0, 2, 3, 4]);
  });
});

describe('guides with the Selection tool', () => {
  it('a click on a guide where there is no object chooses it; a drag moves it in one undo step', () => {
    const { s, drag, steps } = setup([{ id: 'gx', axis: 'x', position: 30 }]);
    const n0 = steps();
    drag(30, 150, 52, 160);
    expect(s.selectedGuide).toBe('gx');
    expect(s.doc.guides[0]).toEqual({ id: 'gx', axis: 'x', position: 52 });
    expect(steps()).toBe(n0 + 1);
    s.undo();
    expect(s.doc.guides[0]).toEqual({ id: 'gx', axis: 'x', position: 30 });
  });

  it('dropped on a ruler (left of the canvas) the guide is deleted', () => {
    const { s, ptr, drag } = setup([{ id: 'gx', axis: 'x', position: 30 }]);
    const off = { x: -5, y: s.worldToScreen({ x: 0, y: 150 }).y };
    drag(30, 150, 20, 150, ptr(s.screenToWorld(off), off, 0));
    expect(s.doc.guides).toEqual([]);
    expect(s.history.entries().past.at(-1)?.label).toBe('history.deleteGuide');
  });

  it('an object over a guide is picked instead; selecting objects un-chooses a guide', () => {
    const { s, ctx, at, id } = setup([{ id: 'gy', axis: 'y', position: 60 }]);
    selectTool.down!(ctx, at(120, 60));
    selectTool.up!(ctx, at(120, 60, 0));
    expect(s.selection).toEqual([id]);
    expect(s.selectedGuide).toBeNull();
    selectTool.down!(ctx, at(300, 60));
    selectTool.up!(ctx, at(300, 60, 0));
    expect(s.selectedGuide).toBe('gy');
    s.setSelection([id]);
    expect(s.selectedGuide).toBeNull();
  });

  it('a path guide is chosen by its outline and moves as a whole', () => {
    const { e, s, drag, id } = setup();
    s.setSelection([id]);
    makeGuides(e);
    drag(140, 60, 150, 65); // the right edge of the guide
    const g = s.doc.guides[0] as PathGuide;
    expect(s.selectedGuide).toBe(g.id);
    expect(pathGuideWorld(g).subpaths[0].points.map((q) => [Math.round(q.x), Math.round(q.y)])[0]).toEqual([110, 55]);
  });

  it('arrow keys nudge the chosen guide; Delete removes it; locked guides cannot be chosen', () => {
    const { e, s, ctx, at, drag } = setup([{ id: 'gx', axis: 'x', position: 30 }]);
    drag(30, 150, 30, 150);
    expect(s.selectedGuide).toBe('gx');
    expect(selectTool.key!(ctx, new KeyboardEvent('keydown', { key: 'ArrowRight', shiftKey: true }))).toBe(true);
    expect(s.doc.guides[0]).toEqual({ id: 'gx', axis: 'x', position: 40 });
    runCommand(e, 'edit.delete');
    expect(s.doc.guides).toEqual([]);
    s.undo();
    runCommand(e, 'view.lockGuides');
    expect(e.state.view.guidesLocked).toBe(true);
    selectTool.down!(ctx, at(40, 150));
    selectTool.move!(ctx, at(60, 150));
    selectTool.up!(ctx, at(60, 150, 0));
    expect(s.selectedGuide).toBeNull();
    expect(s.doc.guides[0]).toEqual({ id: 'gx', axis: 'x', position: 40 });
  });

  it('points snap to the anchors of a path guide', () => {
    const { e, s, id } = setup();
    s.setSelection([id]);
    makeGuides(e);
    expect(snapPoint(e, s, { x: 141.5, y: 69 })).toEqual({ x: 140, y: 70 });
  });
});

describe('guides in the file and the keymap', () => {
  const pathGuide = (over: Record<string, unknown> = {}) => ({ id: 'p', axis: 'path', geometry: { fillRule: 'nonzero', subpaths: [{ closed: true, points: [] }] }, transform: [1, 0, 0, 1, 0, 0], ...over });
  it('the schema accepts ruler and path guides and rejects bad ones', () => {
    const base = createDocument({ width: 10, height: 10 });
    expect(checkDocumentSchema({ ...base, guides: [{ id: 'a', axis: 'x', position: 3 }, pathGuide({ name: 'P', fills: [], strokes: [] })] })).toEqual([]);
    expect(checkDocumentSchema({ ...base, guides: [pathGuide({ transform: [1, 0, 0] })] }).join()).toContain('guides[0].transform');
    expect(checkDocumentSchema({ ...base, guides: [pathGuide({ geometry: null })] }).join()).toContain('guides[0].geometry');
    expect(checkDocumentSchema({ ...base, guides: [{ id: 'a', axis: 'z', position: 3 }] }).join()).toContain('guides[0].axis');
  });

  it('format 12; a version 11 file migrates unchanged', () => {
    expect(FORMAT_VERSION).toBeGreaterThanOrEqual(12);
    const raw = { ...createDocument({ width: 10, height: 10 }), version: 11, guides: [{ id: 'a', axis: 'y', position: 4 }] };
    const out = migrate(raw as never, 11);
    expect(out.applied[0]).toBe(11);
    expect((out.doc as { guides: unknown }).guides).toEqual([{ id: 'a', axis: 'y', position: 4 }]);
  });

  it('Lock Guides is Ctrl/⌘+Alt+; in both presets; Make / Release Guides are Ctrl/⌘+5 and Ctrl/⌘+Alt+5 in the Illustrator preset', () => {
    for (const p of ['formative', 'illustrator'] as const) expect(presetBindings(p)['cmd:view.lockGuides']).toEqual(['Mod+Alt+;']);
    const ai = presetBindings('illustrator');
    expect(ai['cmd:view.makeGuides']).toEqual(['Mod+5']);
    expect(ai['cmd:view.releaseGuides']).toEqual(['Mod+Alt+5']);
  });
});

describe('New Guides (one guide, or a layout on the artboard)', () => {
  const AB = { x: 100, y: 50, width: 400, height: 300 };
  const L = (p: Partial<typeof DEFAULT_GUIDE_LAYOUT>) => ({ ...DEFAULT_GUIDE_LAYOUT, columns: 0, rows: 0, ...p });

  it('columns with gutters: both sides of each gutter; no gutter: shared edges once; the artboard edges included', () => {
    // 4 columns, 20 gutter in 400: column 85 wide
    expect(layoutGuidePositions(AB, L({ columns: 4, columnGutter: 20 })).x).toEqual([100, 185, 205, 290, 310, 395, 415, 500]);
    expect(layoutGuidePositions(AB, L({ columns: 2, columnGutter: 0 })).x).toEqual([100, 300, 500]);
    expect(layoutGuidePositions(AB, L({ rows: 3, rowGutter: 0 })).y).toEqual([50, 150, 250, 350]);
  });

  it('margins move the columns inside them and add guides on the margins', () => {
    const r = layoutGuidePositions(AB, L({ columns: 2, columnGutter: 10, margin: { top: 20, right: 30, bottom: 0, left: 30 } }));
    // inside 130..470 (340): two columns of 165
    expect(r.x).toEqual([130, 295, 305, 470]);
    expect(r.y).toEqual([70]);
    expect(layoutGuidePositions(AB, L({}))).toEqual({ x: [], y: [] });
  });

  it('impossible layouts are refused with a reason', () => {
    expect(() => layoutGuidePositions(AB, L({ columns: 10, columnGutter: 50 }))).toThrow('error.guideLayoutTooSmall');
    expect(() => layoutGuidePositions(AB, L({ margin: { top: 0, right: 200, bottom: 0, left: 200 } }))).toThrow('error.guideLayoutTooSmall');
    expect(() => layoutGuidePositions(AB, L({ columns: 2.5 }))).toThrow('error.guideLayoutCount');
    expect(() => layoutGuidePositions(AB, L({ rows: 101 }))).toThrow('error.guideLayoutCount');
    expect(() => layoutGuidePositions(AB, L({ columns: 2, columnGutter: -1 }))).toThrow('error.guideLayoutNegative');
    expect(() => layoutGuidePositions(AB, L({ columns: 2, columnGutter: NaN }))).toThrow('error.invalidNumber');
  });

  it('adding guides is one undo step; a guide already there is not doubled; Clear first keeps path guides', () => {
    const doc: FormativeDocument = { ...createDocument({ width: 400, height: 300 }), guides: [{ id: 'g1', axis: 'x', position: 100 }, { id: 'pg', axis: 'path', geometry: { fillRule: 'nonzero', subpaths: [] }, transform: [1, 0, 0, 1, 0, 0] } as PathGuide] };
    const e = new EditorEngine();
    const s = e.openDocument(doc, new RenderResources(monoMeasurer));
    const n0 = s.history.entries().past.length;
    addGuides(e, [{ axis: 'x', position: 100 }, { axis: 'x', position: 200 }, { axis: 'y', position: 50 }]);
    expect(s.doc.guides.filter((g) => g.axis !== 'path').map((g) => [g.axis, (g as { position: number }).position])).toEqual([['x', 100], ['x', 200], ['y', 50]]);
    expect(s.history.entries().past.length).toBe(n0 + 1);
    addGuides(e, [{ axis: 'y', position: 10 }], true);
    expect(s.doc.guides.map((g) => (g.axis === 'path' ? 'path' : `${g.axis}${g.position}`))).toEqual(['path', 'y10']);
    s.undo();
    expect(s.doc.guides).toHaveLength(4);
    expect(() => addGuides(e, [{ axis: 'x', position: Infinity }])).toThrow('error.invalidNumber');
    expect(checkDocumentSchema(s.doc)).toEqual([]);
  });

  it('the command opens the dialog', () => {
    const e = new EditorEngine();
    e.openDocument(createDocument({ width: 100, height: 100 }), new RenderResources(monoMeasurer));
    runCommand(e, 'view.newGuides');
    expect(e.state.dialog).toEqual({ kind: 'new-guides' });
  });
});
