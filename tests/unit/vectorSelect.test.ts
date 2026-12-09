// @vitest-environment happy-dom
/** Vector Magic Wand, vector Lasso and Group Selection (takeover §4.1; Illustrator's Y, Q and the tool under A). */
import { describe, expect, it } from 'vitest';
import { EditorEngine } from '../../src/app/engine';
import { RenderResources } from '../../src/engine/render/resources';
import { monoMeasurer } from '../../src/engine/text/layout';
import { createDocument, createGroup, createShape, makeFill, makeStroke, solid, rgba } from '../../src/core/document/factory';
import { insertNode } from '../../src/core/document/tree';
import { DEFAULT_VECTOR_WAND, insidePolygon, lassoSelect, vectorWandSelect, wandMatches } from '../../src/app/ops/vectorSelect';
import { enterIsolation } from '../../src/app/ops/isolation';
import { groupSelectTool } from '../../src/tools/select';
import { vectorLassoTool } from '../../src/tools/vectorSelectTools';
import { directTool } from '../../src/tools/pathTools';
import type { ToolPointer } from '../../src/tools/types';
import type { FormativeDocument, PathNode, SceneNode } from '../../src/core/document/types';

const rect = (name: string, x: number, y: number, color: [number, number, number], extra: Partial<PathNode> = {}) =>
  ({ ...createShape({ kind: 'rect', x, y, width: 40, height: 40, radius: 0 }, { name, fills: [makeFill(solid(rgba(...color)))], strokes: [] }), ...extra }) as PathNode;

/**
 * A: red 200,40,40          B: red within 32 (220,60,20)     C: red outside 32 (200,40,90)
 * D: red, inside group G (and G inside group H)              E: blue
 * hidden / locked: red but not pickable                       S: red with a 4 px stroke, opacity 50 %
 */
function scene() {
  const g = createGroup('G');
  const h = createGroup('H');
  let doc: FormativeDocument = createDocument({ width: 600, height: 400 });
  const nodes: SceneNode[] = [
    rect('A', 0, 0, [200, 40, 40]),
    rect('B', 60, 0, [220, 60, 20]),
    rect('C', 120, 0, [200, 40, 90]),
    h,
    rect('E', 240, 0, [30, 30, 220]),
    rect('hidden', 300, 0, [200, 40, 40], { visible: false }),
    rect('locked', 360, 0, [200, 40, 40], { locked: true }),
    rect('S', 420, 0, [200, 40, 40], { strokes: [makeStroke(solid(rgba(0, 0, 0)), 4)], opacity: 0.5 }),
  ];
  for (const n of nodes) doc = insertNode(doc, n);
  doc = insertNode(doc, g, h.id);
  doc = insertNode(doc, rect('D', 180, 0, [200, 40, 40]), g.id);
  doc = insertNode(doc, rect('F', 180, 100, [30, 30, 220]), g.id);
  const e = new EditorEngine();
  const s = e.openDocument(doc, new RenderResources(monoMeasurer));
  const id = (name: string) => Object.values(s.doc.nodes).find((n) => n.name === name)!.id;
  const names = (ids: string[] = s.selection) => ids.map((i) => s.doc.nodes[i].name).sort();
  const ctx = { engine: e, session: s };
  const ptr = (x: number, y: number, mods: Partial<ToolPointer> = {}): ToolPointer => ({
    screen: s.worldToScreen({ x, y }), world: { x, y }, button: 0, buttons: 1, shift: false, alt: false, mod: false, pressure: 0.5, tiltX: 0, tiltY: 0, pointerType: 'mouse', time: 0, ...mods,
  });
  return { e, s, id, names, ctx, ptr };
}

describe('Magic Wand (vector objects)', () => {
  it('selects objects whose fill is within the tolerance, inside groups, skipping hidden and locked ones', () => {
    const { e, id, names } = scene();
    expect(names(vectorWandSelect(e, id('A'), DEFAULT_VECTOR_WAND))).toEqual(['A', 'B', 'D', 'S']);
    // tolerance 0: only the exact colour
    expect(names(vectorWandSelect(e, id('A'), { ...DEFAULT_VECTOR_WAND, fillTolerance: 0 }))).toEqual(['A', 'D', 'S']);
    // tolerance 50 reaches C (blue channel 50 away), not E
    expect(names(vectorWandSelect(e, id('A'), { ...DEFAULT_VECTOR_WAND, fillTolerance: 50 }))).toEqual(['A', 'B', 'C', 'D', 'S']);
  });

  it('combines attributes; Shift adds and Alt subtracts', () => {
    const { e, s, id, names } = scene();
    const strokeAndOpacity = { ...DEFAULT_VECTOR_WAND, fillColor: false, strokeWeight: true, weightTolerance: 1, opacity: true, opacityTolerance: 10 };
    expect(names(vectorWandSelect(e, id('S'), strokeAndOpacity))).toEqual(['S']);
    // without the stroke, A's weight is 0: within a 5 px tolerance of S's 4 px, but opacity 100 % vs 50 % does not match
    expect(wandMatches(s.doc.nodes[id('S')], s.doc.nodes[id('A')], { ...strokeAndOpacity, weightTolerance: 5 })).toBe(false);
    expect(wandMatches(s.doc.nodes[id('S')], s.doc.nodes[id('A')], { ...strokeAndOpacity, weightTolerance: 5, opacity: false })).toBe(true);
    expect(wandMatches(s.doc.nodes[id('A')], s.doc.nodes[id('E')], { ...DEFAULT_VECTOR_WAND, fillColor: false, blendMode: true })).toBe(true);
    vectorWandSelect(e, id('E'), DEFAULT_VECTOR_WAND);
    expect(names()).toEqual(['E', 'F']);
    vectorWandSelect(e, id('A'), { ...DEFAULT_VECTOR_WAND, fillTolerance: 0 }, 'add');
    expect(names()).toEqual(['A', 'D', 'E', 'F', 'S']);
    vectorWandSelect(e, id('D'), { ...DEFAULT_VECTOR_WAND, fillTolerance: 0 }, 'subtract');
    expect(names()).toEqual(['E', 'F']);
  });

  it('only searches the isolated group in isolation mode', () => {
    const { e, s, id, names } = scene();
    enterIsolation(e, id('G'));
    vectorWandSelect(e, id('D'), DEFAULT_VECTOR_WAND);
    expect(names()).toEqual(['D']);
    expect(s.isolated).toBe(id('G'));
  });
});

describe('Lasso (vector anchors)', () => {
  const square = (x0: number, y0: number, x1: number, y1: number) => [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];

  it('point in polygon', () => {
    const tri = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 0, y: 10 }];
    expect(insidePolygon({ x: 2, y: 2 }, tri)).toBe(true);
    expect(insidePolygon({ x: 8, y: 8 }, tri)).toBe(false);
  });

  it('anchors of one path become selected anchors; Shift adds anchors, Alt takes them away', () => {
    const { e, s, id } = scene();
    // around A's two left corners (A is 0..40)
    lassoSelect(e, square(-5, -5, 10, 45));
    expect(s.selection).toEqual([id('A')]);
    expect(s.pathEdit).toEqual({ nodeId: id('A'), points: [{ sub: 0, index: 0 }, { sub: 0, index: 3 }] });
    lassoSelect(e, square(30, -5, 45, 10), 'add');
    expect(s.pathEdit!.points).toEqual([{ sub: 0, index: 0 }, { sub: 0, index: 3 }, { sub: 0, index: 1 }]);
    lassoSelect(e, square(-5, 30, 10, 45), 'subtract');
    expect(s.pathEdit!.points).toEqual([{ sub: 0, index: 0 }, { sub: 0, index: 1 }]);
  });

  it('several paths caught: the paths are selected as objects (inside groups too); hidden and locked are skipped', () => {
    const { e, s, names } = scene();
    lassoSelect(e, square(-5, -5, 500, 20));
    expect(names()).toEqual(['A', 'B', 'C', 'D', 'E', 'S']);
    expect(s.pathEdit).toBeNull();
    lassoSelect(e, square(55, -5, 500, 20), 'subtract');
    expect(names()).toEqual(['A']);
    // nothing caught: deselects
    lassoSelect(e, square(500, 300, 550, 350));
    expect(s.selection).toEqual([]);
  });

  it('the tool: a drag selects, a click on nothing deselects; selected anchors move with the arrows, then with Direct Selection', () => {
    const { s, id, ctx, ptr } = scene();
    const path = [[-5, -5], [12, -5], [12, 50], [-5, 50]];
    vectorLassoTool.down!(ctx, ptr(path[0][0], path[0][1]));
    for (const [x, y] of path.slice(1)) vectorLassoTool.move!(ctx, ptr(x, y));
    vectorLassoTool.up!(ctx, ptr(-5, 50, { buttons: 0 }));
    expect(s.pathEdit?.points.length).toBe(2);
    const before = (s.doc.nodes[id('A')] as PathNode).geometry.subpaths[0].points.map((p) => p.x);
    expect(vectorLassoTool.key!(ctx, new KeyboardEvent('keydown', { key: 'ArrowRight' }))).toBe(true);
    const after = (s.doc.nodes[id('A')] as PathNode).geometry.subpaths[0].points.map((p) => p.x);
    // the two left corners moved 1 px, the right ones did not
    expect(after.map((x, i) => x - before[i])).toEqual([1, 0, 0, 1]);
    // Direct Selection keeps the anchors the lasso selected
    directTool.activate!(ctx);
    expect(s.pathEdit?.points.length).toBe(2);
    vectorLassoTool.down!(ctx, ptr(550, 350));
    vectorLassoTool.up!(ctx, ptr(550, 350, { buttons: 0 }));
    expect(s.selection).toEqual([]);
    expect(s.pathEdit).toBeNull();
  });
});

describe('Group Selection', () => {
  it('first click selects the object inside the groups; each further click adds one group level; a drag moves', () => {
    const { s, id, ctx, ptr } = scene();
    const click = (x: number, y: number, mods: Partial<ToolPointer> = {}) => {
      groupSelectTool.down!(ctx, ptr(x, y, mods));
      groupSelectTool.up!(ctx, ptr(x, y, { ...mods, buttons: 0 }));
    };
    click(200, 20);
    expect(s.selection).toEqual([id('D')]);
    click(200, 20);
    expect(s.selection).toEqual([id('G')]);
    click(200, 20);
    expect(s.selection).toEqual([id('H')]);
    click(200, 20); // the top level: stays
    expect(s.selection).toEqual([id('H')]);
    // Shift adds another object, at its own level
    click(20, 20, { shift: true });
    expect(s.selection).toEqual([id('H'), id('A')]);
    // empty canvas deselects
    click(560, 380);
    expect(s.selection).toEqual([]);
    // pressing on a selected object and dragging moves it, without going up a level
    click(200, 20);
    groupSelectTool.down!(ctx, ptr(200, 20));
    groupSelectTool.move!(ctx, ptr(210, 20)); // starts the move
    groupSelectTool.move!(ctx, ptr(230, 20));
    groupSelectTool.up!(ctx, ptr(230, 20, { buttons: 0 }));
    expect(s.selection).toEqual([id('D')]);
    expect(s.doc.nodes[id('D')].transform[4]).toBeCloseTo(30);
    expect(s.doc.nodes[id('F')].transform[4]).toBeCloseTo(0);
  });
});
