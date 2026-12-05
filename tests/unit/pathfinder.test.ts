// @vitest-environment happy-dom
/**
 * Pathfinder operations beyond the shape modes: Trim, Merge, Crop, Outline
 * and Minus Back. Each one runs through the editor engine (one undo step) and
 * the result is checked by area, colour and point containment in world space.
 */
import { describe, expect, it } from 'vitest';
import { EditorEngine } from '../../src/app/engine';
import { RenderResources } from '../../src/engine/render/resources';
import { monoMeasurer } from '../../src/engine/text/layout';
import { createDocument, createShape, makeFill, makeStroke, solid, rgba } from '../../src/core/document/factory';
import { insertNode, worldMatrix } from '../../src/core/document/tree';
import { pathfinderExtra } from '../../src/app/ops/vector';
import { geometryRegion } from '../../src/core/geometry/boolean';
import { multiPolygonArea } from '../../src/core/geometry/polyclip';
import { pointInGeometry, transformGeometry, type PathGeometry } from '../../src/core/geometry/path';
import { translate } from '../../src/core/geometry/matrix';
import type { FormativeDocument, GroupNode, PathNode, RGBA } from '../../src/core/document/types';

const RED = rgba(220, 0, 0);
const BLUE = rgba(0, 0, 220);
const GREEN = rgba(0, 160, 0);

const rect = (x: number, y: number, w: number, h: number, color: RGBA, name: string) =>
  createShape({ kind: 'rect', x, y, width: w, height: h, radius: 0 }, { name, fills: [makeFill(solid(color))], strokes: [makeStroke(solid(rgba(0, 0, 0)), 4)] });

function setup(shapes: PathNode[]) {
  const e = new EditorEngine();
  let d: FormativeDocument = createDocument({ width: 400, height: 300 });
  const layer = d.nodes[d.rootId] as GroupNode;
  for (const n of shapes) d = insertNode(d, n, layer.children[0] ?? d.rootId);
  const s = e.openDocument(d, new RenderResources(monoMeasurer));
  s.setSelection(shapes.map((n) => n.id));
  return { e, s };
}

const area = (g: PathGeometry) => multiPolygonArea(geometryRegion(g));
function paths(doc: FormativeDocument) {
  return Object.values(doc.nodes)
    .filter((n): n is PathNode => n.type === 'path')
    .map((n) => ({ node: n, world: transformGeometry(n.geometry, worldMatrix(doc, n.id)) }));
}
const fillOf = (n: PathNode) => (n.fills[0]?.paint.type === 'solid' ? n.fills[0].paint.color : null);

describe('Pathfinder: Trim', () => {
  it('removes the hidden part of each object and all strokes, keeps colours', () => {
    const a = rect(0, 0, 100, 100, RED, 'A');
    const b = rect(50, 50, 100, 100, BLUE, 'B');
    const { e, s } = setup([a, b]);
    const ids = pathfinderExtra(e, 'trim');
    expect(ids).toHaveLength(2);
    const out = paths(s.doc);
    expect(out).toHaveLength(2);
    const red = out.find((p) => fillOf(p.node)?.r === 220)!;
    const blue = out.find((p) => fillOf(p.node)?.b === 220)!;
    expect(area(red.world)).toBeCloseTo(7500, 3); // the part of A that B hides is gone
    expect(area(blue.world)).toBeCloseTo(10000, 3);
    expect(pointInGeometry(red.world, { x: 75, y: 75 })).toBe(false);
    expect(out.every((p) => p.node.strokes.length === 0)).toBe(true);
    // the results are grouped and selected; one undo restores the originals
    const sel = s.selection[0];
    expect(s.doc.nodes[sel].type).toBe('group');
    s.undo();
    expect(paths(s.doc).map((p) => p.node.id).sort()).toEqual([a.id, b.id].sort());
  });

  it('drops objects that are completely hidden', () => {
    const { e, s } = setup([rect(60, 60, 20, 20, RED, 'small'), rect(0, 0, 200, 200, BLUE, 'big')]);
    expect(pathfinderExtra(e, 'trim')).toHaveLength(1);
    expect(paths(s.doc)).toHaveLength(1);
  });

  it('works on transformed objects in world space', () => {
    const a = rect(0, 0, 100, 100, RED, 'A');
    a.transform = translate(30, 0);
    const b = rect(50, 50, 100, 100, BLUE, 'B');
    const { e, s } = setup([a, b]);
    pathfinderExtra(e, 'trim');
    const red = paths(s.doc).find((p) => fillOf(p.node)?.r === 220)!;
    // A spans x 30..130; B hides x 50..130 for y 50..100
    expect(area(red.world)).toBeCloseTo(10000 - 80 * 50, 3);
    expect(pointInGeometry(red.world, { x: 40, y: 90 })).toBe(true);
    expect(pointInGeometry(red.world, { x: 100, y: 90 })).toBe(false);
  });
});

describe('Pathfinder: Merge', () => {
  it('unites visible pieces with the same fill and trims the others', () => {
    const { e, s } = setup([rect(0, 0, 100, 100, RED, 'A'), rect(80, 0, 100, 100, RED, 'B'), rect(150, 50, 100, 100, BLUE, 'C')]);
    pathfinderExtra(e, 'merge');
    const out = paths(s.doc);
    expect(out).toHaveLength(2);
    const red = out.find((p) => fillOf(p.node)?.r === 220)!;
    // A ∪ B = 0..180 × 0..100 (18000), minus C's overlap 150..180 × 50..100 (1500)
    expect(area(red.world)).toBeCloseTo(18000 - 1500, 3);
    expect(red.world.subpaths.length).toBe(1);
    expect(out.every((p) => p.node.strokes.length === 0)).toBe(true);
  });
  it('keeps differently coloured objects apart', () => {
    const { e, s } = setup([rect(0, 0, 100, 100, RED, 'A'), rect(50, 50, 100, 100, GREEN, 'B')]);
    pathfinderExtra(e, 'merge');
    expect(paths(s.doc)).toHaveLength(2);
  });
});

describe('Pathfinder: Crop', () => {
  it('keeps only what lies inside the front-most object and removes it', () => {
    const a = rect(0, 0, 100, 100, RED, 'A');
    const g = rect(0, 100, 100, 50, GREEN, 'outside');
    const top = rect(50, 50, 100, 100, BLUE, 'crop');
    const { e, s } = setup([a, g, top]);
    pathfinderExtra(e, 'crop');
    const out = paths(s.doc);
    expect(out.some((p) => p.node.id === top.id)).toBe(false);
    const red = out.find((p) => fillOf(p.node)?.r === 220)!;
    expect(area(red.world)).toBeCloseTo(2500, 3);
    const green = out.find((p) => fillOf(p.node)?.g === 160)!;
    expect(area(green.world)).toBeCloseTo(50 * 50, 3);
    expect(out.every((p) => p.node.strokes.length === 0)).toBe(true);
  });
  it('trims lower objects by the ones above them before cropping', () => {
    const { e, s } = setup([rect(0, 0, 100, 100, RED, 'A'), rect(0, 0, 50, 100, GREEN, 'B'), rect(0, 0, 100, 100, BLUE, 'crop')]);
    pathfinderExtra(e, 'crop');
    const red = paths(s.doc).find((p) => fillOf(p.node)?.r === 220)!;
    expect(area(red.world)).toBeCloseTo(5000, 3);
  });
  it('reports nothing to keep when the crop object misses everything', () => {
    const { e, s } = setup([rect(0, 0, 50, 50, RED, 'A'), rect(200, 200, 50, 50, BLUE, 'crop')]);
    expect(() => pathfinderExtra(e, 'crop')).toThrow('error.booleanEmpty');
    expect(paths(s.doc)).toHaveLength(2);
  });
});

describe('Pathfinder: Outline', () => {
  it('turns every face into an unfilled outline stroked in its fill colour', () => {
    const { e, s } = setup([rect(0, 0, 100, 100, RED, 'A'), rect(50, 50, 100, 100, BLUE, 'B')]);
    pathfinderExtra(e, 'outline');
    const out = paths(s.doc);
    expect(out).toHaveLength(3); // A only, overlap, B only
    for (const p of out) {
      expect(p.node.fills).toHaveLength(0);
      expect(p.node.strokes).toHaveLength(1);
    }
    const colors = out.map((p) => (p.node.strokes[0].paint.type === 'solid' ? p.node.strokes[0].paint.color : null));
    // the overlap face takes the front-most (blue) colour
    expect(colors.filter((c) => c?.b === 220)).toHaveLength(2);
    expect(colors.filter((c) => c?.r === 220)).toHaveLength(1);
  });
});

describe('Pathfinder: Minus Back', () => {
  it('subtracts everything behind from the front-most object', () => {
    const a = rect(0, 0, 100, 100, RED, 'A');
    const b = rect(50, 50, 100, 100, BLUE, 'B');
    const { e, s } = setup([a, b]);
    pathfinderExtra(e, 'minusBack');
    const out = paths(s.doc);
    expect(out).toHaveLength(1);
    expect(fillOf(out[0].node)).toEqual(BLUE);
    expect(out[0].node.strokes).toHaveLength(1); // keeps the front object's stroke, like Minus Front keeps the back's
    expect(area(out[0].world)).toBeCloseTo(7500, 3);
    expect(pointInGeometry(out[0].world, { x: 75, y: 75 })).toBe(false);
    expect(pointInGeometry(out[0].world, { x: 125, y: 125 })).toBe(true);
  });
  it('needs two paths', () => {
    const { e } = setup([rect(0, 0, 10, 10, RED, 'A')]);
    expect(() => pathfinderExtra(e, 'minusBack')).toThrow('error.needTwoPaths');
  });
});
