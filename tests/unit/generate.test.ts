// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { EditorEngine } from '../../src/app/engine';
import { RenderResources } from '../../src/engine/render/resources';
import { monoMeasurer } from '../../src/engine/text/layout';
import { createDocument, createShape, makeFill, solid, rgba, makeStroke } from '../../src/core/document/factory';
import { insertNode } from '../../src/core/document/tree';
import { blendPaths, repeatGrid, repeatRadial } from '../../src/app/ops/generate';
import { worldBounds } from '../../src/engine/render/bounds';
import type { FormativeDocument, GroupNode, PathNode } from '../../src/core/document/types';

function engineWith(build: (d: FormativeDocument) => FormativeDocument) {
  const e = new EditorEngine();
  const s = e.openDocument(build(createDocument({ width: 600, height: 400 })), new RenderResources(monoMeasurer));
  return { e, s };
}

describe('Blend (VEC-22, expanded)', () => {
  it('interpolates geometry, fill colour and stroke width; result is a group start…steps…end', () => {
    const A = createShape({ kind: 'rect', x: 0, y: 0, width: 100, height: 100, radius: 0 }, { name: 'A', fills: [makeFill(solid(rgba(0, 0, 0)))], strokes: [makeStroke(solid(rgba(0, 0, 0)), 2)] });
    const B = createShape({ kind: 'rect', x: 200, y: 0, width: 50, height: 50, radius: 0 }, { name: 'B', fills: [makeFill(solid(rgba(255, 255, 255)))], strokes: [makeStroke(solid(rgba(0, 0, 0)), 10)] });
    const { e, s } = engineWith((d) => insertNode(insertNode(d, A), B));
    e.select([A.id, B.id]);
    const past = s.history.entries().past.length;
    const gid = blendPaths(e, 3);
    expect(s.history.entries().past.length).toBe(past + 1);
    const g = s.doc.nodes[gid] as GroupNode;
    expect(g.children).toHaveLength(5);
    expect(g.children[0]).toBe(A.id);
    expect(g.children[4]).toBe(B.id);
    const mid = s.doc.nodes[g.children[2]] as PathNode; // t = 0.5
    const b = worldBounds(s.doc, mid.id, monoMeasurer, false)!;
    expect([b.x, b.y, b.width, b.height].map((v) => Math.round(v * 100) / 100)).toEqual([100, 0, 75, 75]);
    const c = (mid.fills[0].paint as { color: { r: number } }).color;
    expect(c.r).toBeCloseTo(127.5);
    expect(mid.strokes[0].width).toBeCloseTo(6);
    s.undo();
    expect(s.doc.nodes[gid]).toBeUndefined();
    expect(Object.values(s.doc.nodes).filter((n) => n.type === 'path')).toHaveLength(2);
  });

  it('matches different anchor counts without changing either shape; refuses incompatible paths', () => {
    const A = createShape({ kind: 'rect', x: 0, y: 0, width: 100, height: 100, radius: 0 }, { name: 'A' });
    const B = createShape({ kind: 'star', cx: 300, cy: 50, outer: 50, inner: 25, points: 5, rotation: 0 }, { name: 'B' });
    const { e, s } = engineWith((d) => insertNode(insertNode(d, A), B));
    e.select([A.id, B.id]);
    const gid = blendPaths(e, 1);
    const g = s.doc.nodes[gid] as GroupNode;
    const step = s.doc.nodes[g.children[1]] as PathNode;
    expect(step.geometry.subpaths[0].points).toHaveLength(10);
    // originals untouched
    expect((s.doc.nodes[A.id] as PathNode).geometry.subpaths[0].points).toHaveLength(4);
    const C = createShape({ kind: 'line', x1: 0, y1: 300, x2: 100, y2: 300 }, { name: 'C' });
    s.execute('add', (d) => insertNode(d, C));
    e.select([A.id, C.id]);
    expect(() => blendPaths(e, 2)).toThrow(/blendSubpaths/);
  });
});

describe('Repeat (VEC-22, expanded)', () => {
  it('grid: columns × rows copies spaced by size + gap, grouped, one undo step', () => {
    const R = createShape({ kind: 'rect', x: 10, y: 20, width: 20, height: 20, radius: 0 }, { name: 'R' });
    const { e, s } = engineWith((d) => insertNode(d, R));
    e.select([R.id]);
    const gid = repeatGrid(e, 3, 2, 10, 5);
    const g = s.doc.nodes[gid] as GroupNode;
    expect(g.children).toHaveLength(6);
    const pos = g.children.map((id) => worldBounds(s.doc, id, monoMeasurer, false)!).map((b) => [Math.round(b.x), Math.round(b.y)]);
    expect(pos.sort((a, b) => a[1] - b[1] || a[0] - b[0])).toEqual([[10, 20], [40, 20], [70, 20], [10, 45], [40, 45], [70, 45]]);
    s.undo();
    expect(Object.values(s.doc.nodes).filter((n) => n.type === 'path')).toHaveLength(1);
  });

  it('radial: copies rotated evenly around a centre below the object', () => {
    const R = createShape({ kind: 'rect', x: 290, y: 90, width: 20, height: 20, radius: 0 }, { name: 'R' }); // centre (300, 100)
    const { e, s } = engineWith((d) => insertNode(d, R));
    e.select([R.id]);
    const gid = repeatRadial(e, 4, 100); // centre (300, 200)
    const centres = (s.doc.nodes[gid] as GroupNode).children
      .map((id) => worldBounds(s.doc, id, monoMeasurer, false)!)
      .map((b) => [Math.round(b.x + b.width / 2), Math.round(b.y + b.height / 2)])
      .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    expect(centres).toEqual([[200, 200], [300, 100], [300, 300], [400, 200]]);
  });
});
