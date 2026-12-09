// @vitest-environment happy-dom
/**
 * Pencil (freehand → fitted Bézier path) and Scissors (cut at a point), plus
 * the pure subpath cut they rely on.
 */
import { describe, expect, it } from 'vitest';
import { EditorEngine } from '../../src/app/engine';
import { RenderResources } from '../../src/engine/render/resources';
import { monoMeasurer } from '../../src/engine/text/layout';
import { createDocument, createShape, createPath, makeFill, makeStroke, solid, rgba } from '../../src/core/document/factory';
import { insertNode } from '../../src/core/document/tree';
import { corner, cutSubPathAt, flattenGeometry, getSegment, segmentCount, type SubPath } from '../../src/core/geometry/path';
import { cubicPoint } from '../../src/core/geometry/bezier';
import { pencilPath, cutPathAt } from '../../src/tools/pencilTools';
import type { FormativeDocument, PathNode } from '../../src/core/document/types';

function engineWith(nodes: PathNode[] = []) {
  const e = new EditorEngine();
  let d: FormativeDocument = createDocument({ width: 400, height: 300 });
  for (const n of nodes) d = insertNode(d, n);
  const s = e.openDocument(d, new RenderResources(monoMeasurer));
  return { e, s };
}
const paths = (d: FormativeDocument) => Object.values(d.nodes).filter((n): n is PathNode => n.type === 'path');
/** sample a subpath densely (the shape a cut must not change) */
const trace = (sp: SubPath) => {
  const out: Array<{ x: number; y: number }> = [];
  for (let i = 0; i < segmentCount(sp); i++) for (let k = 0; k <= 8; k++) out.push(cubicPoint(getSegment(sp, i), k / 8));
  return out;
};

describe('cutSubPathAt', () => {
  const square: SubPath = { closed: true, points: [corner(0, 0), corner(100, 0), corner(100, 100), corner(0, 100)] };
  it('opens a closed subpath at the anchor without changing its outline', () => {
    const r = cutSubPathAt(square, 2)!;
    expect(r).toHaveLength(1);
    expect(r[0].closed).toBe(false);
    expect(r[0].points.map((p) => [p.x, p.y])).toEqual([[100, 100], [0, 100], [0, 0], [100, 0], [100, 100]]);
    const before = trace(square).map((p) => `${p.x.toFixed(3)},${p.y.toFixed(3)}`).sort();
    const after = trace(r[0]).map((p) => `${p.x.toFixed(3)},${p.y.toFixed(3)}`).sort();
    expect(new Set(after)).toEqual(new Set(before));
  });
  it('keeps curve handles on both sides of the cut', () => {
    const curve: SubPath = { closed: true, points: [{ x: 0, y: 0, inX: -10, inY: 10, outX: 10, outY: -10, kind: 'smooth' }, corner(100, 0), corner(50, 80)] };
    const r = cutSubPathAt(curve, 0)!;
    const pts = r[0].points;
    expect([pts[0].outX, pts[0].outY]).toEqual([10, -10]);
    expect([pts[0].inX, pts[0].inY]).toEqual([0, 0]);
    expect([pts[3].inX, pts[3].inY]).toEqual([-10, 10]);
    expect([pts[3].outX, pts[3].outY]).toEqual([0, 0]);
  });
  it('splits an open subpath in two at an inner anchor and refuses its ends', () => {
    const line: SubPath = { closed: false, points: [corner(0, 0), corner(50, 0), corner(100, 0)] };
    const r = cutSubPathAt(line, 1)!;
    expect(r.map((sp) => sp.points.map((p) => p.x))).toEqual([[0, 50], [50, 100]]);
    expect(cutSubPathAt(line, 0)).toBeNull();
    expect(cutSubPathAt(line, 2)).toBeNull();
  });
});

describe('Scissors tool operation', () => {
  const rect = () => createShape({ kind: 'rect', x: 0, y: 0, width: 100, height: 100, radius: 0 }, { fills: [makeFill(solid(rgba(200, 0, 0)))], strokes: [makeStroke(solid(rgba(0, 0, 0)), 2)] });
  it('opens a closed path on a segment, then a second cut makes two objects; undo restores', () => {
    const r = rect();
    const { e, s } = engineWith([r]);
    const ctx = e.toolContext();
    // the rectangle's top edge is segment 0; cut half-way
    cutPathAt(ctx, r.id, 0, { seg: 0, t: 0.5 });
    let p = paths(s.doc);
    expect(p).toHaveLength(1);
    expect(p[0].geometry.subpaths[0].closed).toBe(false);
    expect(p[0].geometry.subpaths[0].points[0]).toMatchObject({ x: 50, y: 0 });
    // cut the now-open path at its bottom-right corner
    const idx = p[0].geometry.subpaths[0].points.findIndex((q) => q.x === 100 && q.y === 100);
    const ids = cutPathAt(ctx, r.id, 0, { index: idx });
    expect(ids).toHaveLength(2);
    p = paths(s.doc);
    expect(p).toHaveLength(2);
    // both pieces keep the original appearance
    for (const n of p) {
      expect(n.strokes[0].width).toBe(2);
      expect(n.fills).toHaveLength(1);
    }
    s.undo();
    s.undo();
    expect(paths(s.doc)).toHaveLength(1);
    expect(paths(s.doc)[0].geometry.subpaths[0].closed).toBe(true);
  });
  it('cutting the end point of an open path is refused', () => {
    const line = createPath({ fillRule: 'nonzero', subpaths: [{ closed: false, points: [corner(0, 0), corner(100, 0)] }] });
    const { e } = engineWith([line]);
    expect(() => cutPathAt(e.toolContext(), line.id, 0, { index: 1 })).toThrow('error.scissorsEnd');
  });
});

describe('Pencil tool operation', () => {
  it('fits a freehand circle with few anchors that stay on the drawn stroke', () => {
    const { e, s } = engineWith();
    const pts = Array.from({ length: 200 }, (_, i) => ({ x: 200 + 80 * Math.cos((i / 200) * Math.PI * 2), y: 150 + 80 * Math.sin((i / 200) * Math.PI * 2) }));
    const id = pencilPath(e.toolContext(), pts, true)!;
    const n = s.doc.nodes[id] as PathNode;
    const sp = n.geometry.subpaths[0];
    expect(sp.closed).toBe(true);
    expect(sp.points.length).toBeLessThan(20);
    expect(sp.points.length).toBeGreaterThanOrEqual(2); // two cubic half-circles are within 1.5 px at r = 80
    // every point of the fitted curve is within fidelity (2.5 px) of the circle
    for (const fp of flattenGeometry(n.geometry, 0.2)[0].points) expect(Math.abs(Math.hypot(fp.x - 200, fp.y - 150) - 80)).toBeLessThan(2.6);
    // stroke only by default (the "fill new pencil strokes" option is off)
    expect(n.fills).toHaveLength(0);
    expect(n.strokes).toHaveLength(1);
    expect(s.selection).toEqual([id]);
  });
  it('higher fidelity gives fewer anchors; an open stroke stays open', () => {
    const wave = Array.from({ length: 300 }, (_, i) => ({ x: i, y: 100 + 30 * Math.sin(i / 20) + (i % 3) * 0.4 }));
    const count = (fid: number) => {
      const { e, s } = engineWith();
      e.setOptions((o) => ({ pencil: { ...o.pencil, fidelity: fid } }));
      const id = pencilPath(e.toolContext(), wave, false)!;
      const sp = (s.doc.nodes[id] as PathNode).geometry.subpaths[0];
      expect(sp.closed).toBe(false);
      return sp.points.length;
    };
    expect(count(10)).toBeLessThan(count(0.5));
  });
  it('fills new strokes when asked and ignores a click without movement', () => {
    const { e, s } = engineWith();
    e.setOptions((o) => ({ pencil: { ...o.pencil, fillNew: true } }));
    expect(pencilPath(e.toolContext(), [{ x: 5, y: 5 }, { x: 5, y: 5 }], false)).toBeNull();
    const id = pencilPath(e.toolContext(), Array.from({ length: 50 }, (_, i) => ({ x: 10 + i * 2, y: 10 + (i % 10) })), false)!;
    expect((s.doc.nodes[id] as PathNode).fills.length).toBe(e.state.fill ? 1 : 0);
  });
});
