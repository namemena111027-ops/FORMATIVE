// @vitest-environment happy-dom
/** Path Eraser, Smooth and Knife as editor operations: targets, separate objects, kept style, one undo step, transforms. */
import { describe, expect, it } from 'vitest';
import { EditorEngine } from '../../src/app/engine';
import { RenderResources } from '../../src/engine/render/resources';
import { monoMeasurer } from '../../src/engine/text/layout';
import { createDocument, createPath, createShape, makeFill, makeStroke, solid, rgba } from '../../src/core/document/factory';
import { insertNode, worldMatrix } from '../../src/core/document/tree';
import { polygonGeometry } from '../../src/core/geometry/path';
import { erasePathsAlong, knifeAlong, smoothPathsAlong } from '../../src/app/ops/pathEdit';
import { worldBounds } from '../../src/engine/render/bounds';
import { scaling, compose, translate } from '../../src/core/geometry/matrix';
import type { FormativeDocument, PathNode } from '../../src/core/document/types';

function scene() {
  let doc: FormativeDocument = createDocument({ width: 400, height: 300 });
  const rect = createShape({ kind: 'rect', x: 0, y: 0, width: 100, height: 50, radius: 0 }, { fills: [makeFill(solid(rgba(200, 0, 0)))], strokes: [makeStroke(solid(rgba(0, 0, 0)), 2)] });
  rect.transform = translate(50, 50);
  const line = createPath(polygonGeometry(Array.from({ length: 21 }, (_, i) => ({ x: i * 10, y: i % 2 ? 2 : -2 })), false), { strokes: [makeStroke(solid(rgba(0, 0, 255)), 3)] });
  line.transform = compose(translate(50, 200), scaling(2, 2)); // 0..400 wide on screen
  doc = insertNode(doc, rect);
  doc = insertNode(doc, line);
  const e = new EditorEngine();
  const s = e.openDocument(doc, new RenderResources(monoMeasurer));
  const paths = () => Object.values(s.doc.nodes).filter((n): n is PathNode => n.type === 'path');
  return { e, s, rect: rect.id, line: line.id, paths };
}

describe('path edit tools', () => {
  it('Path Eraser needs a selected path; a cut through the middle of an open line leaves two objects with the same stroke', () => {
    const { e, s, line, paths } = scene();
    expect(() => erasePathsAlong(e, [{ x: 250, y: 150 }, { x: 250, y: 250 }], 5)).toThrow('error.selectPath');
    s.setSelection([line]);
    const past = s.history.entries().past.length;
    const ids = erasePathsAlong(e, [{ x: 250, y: 150 }, { x: 250, y: 250 }], 5);
    expect(ids).toHaveLength(2);
    expect(s.selection).toEqual(ids);
    expect(s.history.entries().past.length).toBe(past + 1);
    const [a, b] = ids.map((id) => s.doc.nodes[id] as PathNode);
    expect(b.strokes[0].paint).toEqual(a.strokes[0].paint);
    expect(b.transform).toEqual(a.transform);
    // the gap is 10 world units wide (radius 5 on both sides of x = 250)
    const ba = worldBounds(s.doc, a.id, monoMeasurer, false)!, bb = worldBounds(s.doc, b.id, monoMeasurer, false)!;
    expect(ba.x + ba.width).toBeCloseTo(245, 1);
    expect(bb.x).toBeCloseTo(255, 1);
    s.undo();
    expect(paths()).toHaveLength(2);
    // erasing everything deletes the object
    s.setSelection([line]);
    erasePathsAlong(e, [{ x: 0, y: 200 }, { x: 500, y: 200 }], 10);
    expect(s.doc.nodes[line]).toBeUndefined();
  });

  it('Path Eraser on a live rectangle opens it and makes it a plain path', () => {
    const { e, s, rect } = scene();
    s.setSelection([rect]);
    erasePathsAlong(e, [{ x: 150, y: 75 }], 6); // a dab on the right side (world x 150)
    const n = s.doc.nodes[rect] as PathNode;
    expect(n.shape).toBeNull();
    expect(n.geometry.subpaths).toHaveLength(1);
    expect(n.geometry.subpaths[0].closed).toBe(false);
  });

  it('Smooth works through the object transform: fewer anchors, the line stays within the error (in world units)', () => {
    const { e, s, line } = scene();
    s.setSelection([line]);
    const before = (s.doc.nodes[line] as PathNode).geometry.subpaths[0].points.length;
    smoothPathsAlong(e, [{ x: 40, y: 200 }, { x: 460, y: 200 }], 10, 8);
    const after = (s.doc.nodes[line] as PathNode).geometry.subpaths[0].points;
    expect(after.length).toBeLessThan(before / 3);
    // the end anchors stay where they were (world)
    const W = worldMatrix(s.doc, line);
    expect(W).toEqual(compose(translate(50, 200), scaling(2, 2)));
    expect(after[0]).toMatchObject({ x: 0, y: -2 });
    expect(after.at(-1)).toMatchObject({ x: 200, y: -2 });
    s.undo();
    expect((s.doc.nodes[line] as PathNode).geometry.subpaths[0].points.length).toBe(before);
  });

  it('Knife: with nothing selected it cuts every closed shape it crosses (not open lines); pieces keep the paint; one undo step', () => {
    const { e, s, rect, line, paths } = scene();
    const ids = knifeAlong(e, [{ x: 80, y: 0 }, { x: 80, y: 300 }]);
    expect(ids).toHaveLength(2);
    expect(ids[0]).toBe(rect);
    expect(s.doc.nodes[line]).toBeDefined();
    expect(paths()).toHaveLength(3);
    const w = ids.map((id) => worldBounds(s.doc, id, monoMeasurer, false)!.width).sort((a, b) => a - b);
    expect(w[0]).toBeCloseTo(30, 1);
    expect(w[1]).toBeCloseTo(70, 1);
    expect((s.doc.nodes[ids[1]] as PathNode).fills[0].paint).toEqual((s.doc.nodes[rect] as PathNode).fills[0].paint);
    s.undo();
    expect(paths()).toHaveLength(2);
    // a line that misses: nothing happens, no undo step
    const past = s.history.entries().past.length;
    expect(knifeAlong(e, [{ x: 300, y: 0 }, { x: 300, y: 100 }])).toEqual([]);
    expect(s.history.entries().past.length).toBe(past);
    // with a selection only the selected shapes are cut
    s.setSelection([line]);
    expect(knifeAlong(e, [{ x: 80, y: 0 }, { x: 80, y: 300 }])).toEqual([]);
  });
});
