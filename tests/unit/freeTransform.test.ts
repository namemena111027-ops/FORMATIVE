// @vitest-environment happy-dom
/**
 * Free Transform tool (takeover §7): paths through a projective map (curves
 * halved until within tolerance, straight lines exact), the box drags (scale,
 * shear, rotate, move) and Free / Perspective Distort, driven with pointer
 * events; one undo step per drag; E in the Illustrator preset.
 */
import { describe, expect, it, vi } from 'vitest';
import { mapGeometry } from '../../src/core/geometry/projective';
import { corner, type PathGeometry } from '../../src/core/geometry/path';
import { ellipseSubPath, rectSubPath } from '../../src/core/geometry/shapes';
import { cubicPoint } from '../../src/core/geometry/bezier';
import { getSegment, segmentCount } from '../../src/core/geometry/path';
import { apply, rotation, compose, translate } from '../../src/core/geometry/matrix';
import { applyHomography, homographyFromPoints } from '../../src/engine/raster/warp';
import { affineMatrix, corners, distortQuad, freeTransformTool } from '../../src/tools/freeTransformTool';
import { EditorEngine } from '../../src/app/engine';
import { RenderResources } from '../../src/engine/render/resources';
import { monoMeasurer } from '../../src/engine/text/layout';
import { createDocument, createShape, createText, makeFill, solid, rgba } from '../../src/core/document/factory';
import { insertNode, validateDocument, worldMatrix } from '../../src/core/document/tree';
import type { PathNode } from '../../src/core/document/types';
import type { ToolPointer } from '../../src/tools/types';
import { presetBindings } from '../../src/app/keymap';
import { selectionBounds } from '../../src/tools/common';

const box = { x: 0, y: 0, width: 100, height: 100 };
/** the largest distance between samples of `a` mapped by `f` and the same parameters of `b`, over each original segment */
function worstError(orig: PathGeometry, mapped: PathGeometry, f: (p: { x: number; y: number }) => { x: number; y: number }): number {
  // compare by dense samples: every mapped sample must be near the mapped original curve
  const target: { x: number; y: number }[] = [];
  for (const sp of orig.subpaths) for (let i = 0; i < segmentCount(sp); i++) for (let k = 0; k <= 2000; k++) target.push(f(cubicPoint(getSegment(sp, i), k / 2000)));
  let worst = 0;
  for (const sp of mapped.subpaths)
    for (let i = 0; i < segmentCount(sp); i++)
      for (let k = 0; k <= 20; k++) {
        const p = cubicPoint(getSegment(sp, i), k / 20);
        worst = Math.max(worst, Math.min(...target.map((q) => Math.hypot(q.x - p.x, q.y - p.y))));
      }
  return worst;
}

describe('paths through a projective map', () => {
  const H = homographyFromPoints(corners(box), [{ x: 10, y: 0 }, { x: 90, y: 10 }, { x: 120, y: 100 }, { x: -20, y: 90 }])!;
  const f = (p: { x: number; y: number }) => applyHomography(H, p);

  it('straight segments map exactly, with no extra anchors; corners stay corners', () => {
    const g: PathGeometry = { fillRule: 'evenodd', subpaths: [rectSubPath(0, 0, 100, 100), { closed: false, points: [corner(10, 10), corner(90, 50)] }] };
    const m = mapGeometry(g, f, 0.01)!;
    expect(m.fillRule).toBe('evenodd');
    expect(m.subpaths.map((s) => s.points.length)).toEqual([4, 2]);
    expect(m.subpaths[0].points.map((p) => [p.x, p.y].map((v) => Math.round(v * 1e9) / 1e9))).toEqual([[10, 0], [90, 10], [120, 100], [-20, 90]]);
    expect(m.subpaths[0].points.every((p) => p.kind === 'corner' && p.inX === p.x && p.outY === p.y)).toBe(true);
    expect(m.subpaths[1].closed).toBe(false);
  });

  it('a circle is split until it is within the tolerance everywhere; split anchors are smooth', () => {
    const g: PathGeometry = { fillRule: 'nonzero', subpaths: [ellipseSubPath(50, 50, 40, 40)] };
    for (const tol of [1, 0.1]) {
      const m = mapGeometry(g, f, tol)!;
      expect(m.subpaths[0].points.length).toBeGreaterThan(4);
      expect(worstError(g, m, f)).toBeLessThan(tol * 1.5);
    }
    const m = mapGeometry(g, f, 0.1)!;
    // the four original anchors come first in each run, symmetric → smooth
    expect(m.subpaths[0].points.every((p) => p.kind === 'smooth')).toBe(true);
    expect(m.subpaths[0].points[0].x).toBeCloseTo(f({ x: 90, y: 50 }).x, 9);
  });

  it('an affine map is matched without splitting; a point sent to infinity fails', () => {
    const A = compose(translate(5, 7), rotation(0.3));
    const g: PathGeometry = { fillRule: 'nonzero', subpaths: [ellipseSubPath(50, 50, 40, 20)] };
    const m = mapGeometry(g, (p) => apply(A, p), 0.001)!;
    expect(m.subpaths[0].points).toHaveLength(4);
    expect(mapGeometry(g, () => ({ x: Infinity, y: 0 }), 1)).toBeNull();
  });
});

describe('box drags', () => {
  const s0 = { x: 100, y: 100 };
  it('corner: scales about the opposite corner; Shift in proportion; Alt about the centre', () => {
    const br = { kind: 'corner' as const, index: 2 };
    const M = affineMatrix('scale', br, box, s0, { x: 150, y: 120 }, { shift: false, alt: false });
    expect(apply(M, { x: 0, y: 0 })).toEqual({ x: 0, y: 0 });
    expect(apply(M, { x: 100, y: 100 })).toEqual({ x: 150, y: 120 });
    const P = affineMatrix('scale', br, box, s0, { x: 150, y: 120 }, { shift: true, alt: false });
    expect(apply(P, { x: 100, y: 100 })).toEqual({ x: 150, y: 150 });
    const C = affineMatrix('scale', br, box, s0, { x: 150, y: 120 }, { shift: false, alt: true });
    expect(apply(C, { x: 50, y: 50 })).toEqual({ x: 50, y: 50 });
    expect(apply(C, { x: 100, y: 100 })).toEqual({ x: 150, y: 120 });
  });

  it('side: scales one way; shear slides the grabbed side along itself; inside moves; outside rotates about the centre', () => {
    const right = { kind: 'side' as const, index: 1 };
    const S = affineMatrix('scale', right, box, { x: 100, y: 50 }, { x: 140, y: 80 }, { shift: false, alt: false });
    expect(apply(S, { x: 100, y: 100 })).toEqual({ x: 140, y: 100 });
    const top = { kind: 'side' as const, index: 0 };
    const H = affineMatrix('shear', top, box, { x: 50, y: 0 }, { x: 80, y: 10 }, { shift: false, alt: false });
    expect(apply(H, { x: 0, y: 0 })).toEqual({ x: 30, y: 0 });
    expect(apply(H, { x: 0, y: 100 })).toEqual({ x: 0, y: 100 });
    // Shift: the nearest 45° direction, the same distance
    const T = apply(affineMatrix('move', { kind: 'move' }, box, { x: 50, y: 50 }, { x: 80, y: 52 }, { shift: true, alt: false }), { x: 0, y: 0 });
    expect(T.x).toBeCloseTo(Math.hypot(30, 2), 9);
    expect(T.y).toBeCloseTo(0, 9);
    const R = affineMatrix('rotate', { kind: 'rotate' }, box, { x: 150, y: 50 }, { x: 50, y: 150 }, { shift: false, alt: false });
    const q = apply(R, { x: 100, y: 50 });
    expect(q.x).toBeCloseTo(50, 9);
    expect(q.y).toBeCloseTo(100, 9);
  });

  it('Free Distort moves one corner; Perspective moves the other end of the edge the opposite way', () => {
    expect(distortQuad('distort', 2, box, 10, 5)).toEqual([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 110, y: 105 }, { x: 0, y: 100 }]);
    expect(distortQuad('perspective', 0, box, 20, 3)).toEqual([{ x: 20, y: 0 }, { x: 80, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }]);
    expect(distortQuad('perspective', 1, box, 2, 30)).toEqual([{ x: 0, y: 0 }, { x: 100, y: 30 }, { x: 100, y: 70 }, { x: 0, y: 100 }]);
  });
});

describe('the Free Transform tool', () => {
  function setup() {
    const e = new EditorEngine();
    const rect = createShape({ kind: 'rect', x: 100, y: 100, width: 100, height: 100, radius: 0 }, { fills: [makeFill(solid(rgba(200, 0, 0)))], strokes: [] });
    const s = e.openDocument(insertNode(createDocument({ width: 400, height: 300 }), rect), new RenderResources(monoMeasurer));
    e.setTool('freeTransform');
    s.setSelection([rect.id]);
    const at = (x: number, y: number, mods: Partial<ToolPointer> = {}, buttons = 1): ToolPointer => ({ world: { x, y }, screen: s.worldToScreen({ x, y }), button: 0, buttons, shift: false, alt: false, mod: false, pressure: 0.5, tiltX: 0, tiltY: 0, pointerType: 'mouse', time: 0, ...mods });
    const ctx = e.toolContext();
    const dragTo = (x1: number, y1: number, x2: number, y2: number, mods: Partial<ToolPointer> = {}) => {
      freeTransformTool.down!(ctx, at(x1, y1, mods));
      for (let k = 1; k <= 4; k++) freeTransformTool.move!(ctx, at(x1 + ((x2 - x1) * k) / 4, y1 + ((y2 - y1) * k) / 4, mods));
      freeTransformTool.up!(ctx, at(x2, y2, mods, 0));
    };
    const worldPts = () => {
      const n = s.doc.nodes[rect.id] as PathNode;
      const W = worldMatrix(s.doc, rect.id);
      return n.geometry.subpaths[0].points.map((p) => apply(W, p)).map((p) => [Math.round(p.x * 1e6) / 1e6, Math.round(p.y * 1e6) / 1e6]);
    };
    const steps = () => s.history.entries().past.length;
    return { e, s, ctx, dragTo, worldPts, steps, rect };
  }

  it('a corner drag scales (one undo step); a corner drag with Ctrl/⌘ distorts the path itself', () => {
    const { s, dragTo, worldPts, steps, rect } = setup();
    const n0 = steps();
    dragTo(200, 200, 250, 220);
    expect(steps()).toBe(n0 + 1);
    expect(worldPts()).toEqual([[100, 100], [250, 100], [250, 220], [100, 220]]);
    s.undo();
    dragTo(200, 200, 230, 260, { mod: true });
    expect(worldPts()).toEqual([[100, 100], [200, 100], [230, 260], [100, 200]]);
    // the live rectangle is a plain path now; the transform is untouched
    expect((s.doc.nodes[rect.id] as PathNode).shape).toBeNull();
    expect(validateDocument(s.doc)).toEqual([]);
    expect(steps()).toBe(n0 + 1);
  });

  it('Perspective Distort mode: the top edge narrows symmetrically; Ctrl/⌘ on a side shears; outside rotates', () => {
    const { e, s, dragTo, worldPts } = setup();
    e.setOptions({ freeTransform: { mode: 'perspective' } });
    dragTo(100, 100, 130, 102);
    expect(worldPts()).toEqual([[130, 100], [170, 100], [200, 200], [100, 200]]);
    s.undo();
    dragTo(150, 100, 180, 100, { mod: true });
    expect(worldPts()).toEqual([[130, 100], [230, 100], [200, 200], [100, 200]]);
    s.undo();
    dragTo(250, 150, 150, 250);
    const p = worldPts()[0];
    expect(p[0]).toBeCloseTo(200, 6);
    expect(p[1]).toBeCloseTo(100, 6);
  });

  it('distorting text is refused with a message and changes nothing', () => {
    const { e, s, dragTo, steps } = setup();
    const t = createText('Hi', { transform: translate(300, 50) });
    s.execute('t', (d) => insertNode(d, t));
    s.setSelection([t.id]);
    const before = s.doc;
    const toast = vi.spyOn(e, 'toast');
    const n0 = steps();
    e.setOptions({ freeTransform: { mode: 'distort' } });
    // the text's box corner
    const r = selectionBounds(s, [t.id])!;
    dragTo(r.x + r.width, r.y + r.height, r.x + r.width + 30, r.y + r.height + 20);
    expect(toast).toHaveBeenCalledWith('error', 'error.distortPathsOnly');
    expect(steps()).toBe(n0);
    expect(s.doc).toBe(before);
  });

  it('E is the Free Transform tool in the Illustrator preset (the Eraser moves to Shift+E); FORMATIVE keeps E for the Eraser', () => {
    expect(presetBindings('illustrator')['tool:freeTransform']).toEqual(['E']);
    expect(presetBindings('illustrator')['tool:eraser']).toEqual(['Shift+E']);
    expect(presetBindings('formative')['tool:freeTransform'] ?? []).toEqual([]);
    expect(presetBindings('formative')['tool:eraser']).toEqual(['E']);
  });
});
