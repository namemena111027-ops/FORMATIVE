// @vitest-environment happy-dom
/**
 * Editor operations that were only exercised through the UI before: units,
 * size presets, variable-width strokes, simplify / reverse / join / apply
 * transform, compound paths, align / distribute and snapping.
 */
import { describe, expect, it } from 'vitest';
import { EditorEngine } from '../../src/app/engine';
import { RenderResources } from '../../src/engine/render/resources';
import { monoMeasurer } from '../../src/engine/text/layout';
import { createDocument, createPath, createShape, makeFill, makeStroke, solid, rgba } from '../../src/core/document/factory';
import { insertNode } from '../../src/core/document/tree';
import { toPx, fromPx, SIZE_PRESETS } from '../../src/core/document/units';
import { align, distribute, paintedBounds, simplifyOp, reversePathOp, joinOp, makeCompound, releaseCompound, applyTransformOp } from '../../src/app/ops/vector';
import { variableWidthOutline } from '../../src/core/geometry/offset';
import { geometryBounds, pointInGeometry } from '../../src/core/geometry/path';
import { snapPoint, snapRect } from '../../src/tools/snap';
import { worldBounds } from '../../src/engine/render/bounds';
import { corner, type PathGeometry } from '../../src/core/geometry/path';
import type { FormativeDocument, PathNode } from '../../src/core/document/types';
import { selectTool } from '../../src/tools/select';
import type { ToolPointer } from '../../src/tools/types';

function engineWith(build: (d: FormativeDocument) => FormativeDocument) {
  const e = new EditorEngine();
  const s = e.openDocument(build(createDocument({ width: 400, height: 300 })), new RenderResources(monoMeasurer));
  return { e, s };
}
const rect = (x: number, y: number, w: number, h: number, name = 'R') => createShape({ kind: 'rect', x, y, width: w, height: h, radius: 0 }, { name, fills: [makeFill(solid(rgba(0, 0, 0)))], strokes: [] });

describe('units and size presets (DOC-08, DOC-09)', () => {
  it('converts every unit at any PPI and back', () => {
    expect(toPx(1, 'in', 300)).toBe(300);
    expect(toPx(72, 'pt', 150)).toBe(150);
    expect(toPx(25.4, 'mm', 96)).toBeCloseTo(96);
    expect(toPx(2.54, 'cm', 72)).toBeCloseTo(72);
    for (const u of ['px', 'mm', 'cm', 'pt', 'in'] as const) for (const ppi of [72, 96, 150, 300]) expect(fromPx(toPx(123.4, u, ppi), u, ppi)).toBeCloseTo(123.4, 9);
  });
  it('presets have the published physical sizes', () => {
    const p = Object.fromEntries(SIZE_PRESETS.map((x) => [x.id, x]));
    expect([p.a4.width, p.a4.height, p.a4.units]).toEqual([210, 297, 'mm']);
    expect([p.a3.width, p.a3.height]).toEqual([297, 420]);
    expect([p.b4.width, p.b4.height]).toEqual([250, 353]);
    // A4 at 300 ppi = 2480 × 3508 px (rounded)
    expect(Math.round(toPx(p.a4.width, 'mm', 300))).toBe(2480);
    expect(Math.round(toPx(p.a4.height, 'mm', 300))).toBe(3508);
    for (const x of SIZE_PRESETS) expect(x.width > 0 && x.height > 0 && x.ppi > 0).toBe(true);
  });
});

describe('variable-width stroke (VEC-13)', () => {
  it('follows the width profile along the path', () => {
    const line: PathGeometry = { fillRule: 'nonzero', subpaths: [{ closed: false, points: [corner(0, 0), corner(200, 0)] }] };
    // width 2 at the start growing linearly to 40 at the end
    const out = variableWidthOutline(line, (t) => 2 + 38 * t);
    const halfWidthAt = (x: number) => {
      let hi = 0;
      for (let y = 0; y <= 30; y += 0.25) if (pointInGeometry(out, { x, y })) hi = y;
      return hi;
    };
    expect(halfWidthAt(10)).toBeCloseTo((2 + 38 * 0.05) / 2, 0);
    expect(halfWidthAt(100)).toBeCloseTo((2 + 38 * 0.5) / 2, 0);
    expect(halfWidthAt(190)).toBeCloseTo((2 + 38 * 0.95) / 2, 0);
    const b = geometryBounds(out)!;
    expect(b.x).toBeLessThanOrEqual(0.5);
    expect(b.x + b.width).toBeGreaterThanOrEqual(199.5);
  });

  it('honours a non-linear profile on a straight segment (the peak between the two anchors is drawn)', () => {
    // a two-anchor line flattens to its endpoints only; a taper (thin–thick–thin) must still swell in the middle
    const line: PathGeometry = { fillRule: 'nonzero', subpaths: [{ closed: false, points: [corner(0, 0), corner(200, 0)] }] };
    const taper = (t: number) => 30 * (t < 0.5 ? 0.05 + 1.9 * t : 0.05 + 1.9 * (1 - t));
    const out = variableWidthOutline(line, taper);
    const halfWidthAt = (x: number) => {
      let hi = 0;
      for (let y = 0; y <= 30; y += 0.25) if (pointInGeometry(out, { x, y })) hi = y;
      return hi;
    };
    expect(halfWidthAt(100)).toBeCloseTo(taper(0.5) / 2, 0);
    expect(halfWidthAt(50)).toBeCloseTo(taper(0.25) / 2, 0);
    expect(halfWidthAt(195)).toBeLessThan(2.5);
  });
});

describe('path operations (VEC-16, VEC-17)', () => {
  it('simplify keeps the shape within tolerance with far fewer anchors', () => {
    const pts = Array.from({ length: 200 }, (_, i) => {
      const a = (i / 200) * Math.PI * 2;
      return corner(200 + 80 * Math.cos(a), 150 + 80 * Math.sin(a));
    });
    const p = createPath({ fillRule: 'nonzero', subpaths: [{ closed: true, points: pts }] }, { fills: [makeFill(solid(rgba(0, 0, 0)))], strokes: [] });
    const { e, s } = engineWith((d) => insertNode(d, p));
    e.select([p.id]);
    simplifyOp(e, 1);
    const g = (s.doc.nodes[p.id] as PathNode).geometry;
    expect(g.subpaths[0].points.length).toBeLessThan(20);
    for (let i = 0; i < 64; i++) {
      const a = (i / 64) * Math.PI * 2;
      expect(pointInGeometry(g, { x: 200 + 78 * Math.cos(a), y: 150 + 78 * Math.sin(a) })).toBe(true);
      expect(pointInGeometry(g, { x: 200 + 82 * Math.cos(a), y: 150 + 82 * Math.sin(a) })).toBe(false);
    }
    expect(s.history.entries().past.at(-1)!.label).toBeTruthy();
  });

  it('reverse flips anchor order, join merges two open paths, apply-transform bakes the matrix', () => {
    const a = createPath({ fillRule: 'nonzero', subpaths: [{ closed: false, points: [corner(0, 0), corner(50, 0)] }] }, { fills: [], strokes: [makeStroke(solid(rgba(0, 0, 0)), 2)] });
    const b = createPath({ fillRule: 'nonzero', subpaths: [{ closed: false, points: [corner(50, 0), corner(50, 50)] }] }, { fills: [], strokes: [makeStroke(solid(rgba(0, 0, 0)), 2)] });
    const { e, s } = engineWith((d) => insertNode(insertNode(d, a), b));
    e.select([a.id]);
    reversePathOp(e);
    expect((s.doc.nodes[a.id] as PathNode).geometry.subpaths[0].points.map((p) => p.x)).toEqual([50, 0]);
    reversePathOp(e);
    e.select([a.id, b.id]);
    joinOp(e);
    const paths = Object.values(s.doc.nodes).filter((n) => n.type === 'path') as PathNode[];
    expect(paths).toHaveLength(1);
    expect(paths[0].geometry.subpaths).toHaveLength(1);
    expect(paths[0].geometry.subpaths[0].points.map((p) => [p.x, p.y])).toEqual([[0, 0], [50, 0], [50, 50]]);
    // apply transform
    const id = paths[0].id;
    s.execute('t', (d) => ({ ...d, nodes: { ...d.nodes, [id]: { ...d.nodes[id], transform: [2, 0, 0, 2, 10, 20] } } }));
    e.select([id]);
    applyTransformOp(e);
    const n = s.doc.nodes[id] as PathNode;
    expect(n.transform).toEqual([1, 0, 0, 1, 0, 0]);
    expect(n.geometry.subpaths[0].points.map((p) => [p.x, p.y])).toEqual([[10, 20], [110, 20], [110, 120]]);
  });

  it('make compound path makes holes with even-odd; release restores separate paths', () => {
    const outer = rect(50, 50, 200, 200, 'Outer');
    const inner = rect(100, 100, 100, 100, 'Inner');
    const { e, s } = engineWith((d) => insertNode(insertNode(d, outer), inner));
    e.select([outer.id, inner.id]);
    makeCompound(e);
    const paths = () => Object.values(s.doc.nodes).filter((n) => n.type === 'path') as PathNode[];
    expect(paths()).toHaveLength(1);
    const c = paths()[0];
    expect(c.geometry.subpaths).toHaveLength(2);
    expect(pointInGeometry(c.geometry, { x: 70, y: 70 })).toBe(true);
    expect(pointInGeometry(c.geometry, { x: 150, y: 150 })).toBe(false); // hole
    e.select([c.id]);
    releaseCompound(e);
    expect(paths()).toHaveLength(2);
  });
});

describe('align and distribute (VEC-19)', () => {
  it('aligns edges/centres to the selection or the artboard and distributes centres and spacing', () => {
    const a = rect(10, 10, 20, 20, 'A'), b = rect(100, 50, 40, 40, 'B'), c = rect(300, 30, 10, 10, 'C');
    const { e, s } = engineWith((d) => insertNode(insertNode(insertNode(d, a), b), c));
    const box = (id: string) => worldBounds(s.doc, id, monoMeasurer, false)!;
    e.select([a.id, b.id, c.id]);
    align(e, 'left');
    expect([box(a.id).x, box(b.id).x, box(c.id).x]).toEqual([10, 10, 10]);
    align(e, 'bottom');
    for (const id of [a.id, b.id, c.id]) expect(box(id).y + box(id).height).toBeCloseTo(90);
    align(e, 'hcenter', 'artboard');
    for (const id of [a.id, b.id, c.id]) expect(box(id).x + box(id).width / 2).toBeCloseTo(200);
    // distribute horizontally: put them apart first
    s.execute('spread', (d) => {
      const m = (id: string, x: number) => ({ ...d.nodes[id], transform: [1, 0, 0, 1, x - 10, 0] as [number, number, number, number, number, number] });
      return { ...d, nodes: { ...d.nodes, [a.id]: { ...m(a.id, 10) }, [b.id]: m(b.id, 60), [c.id]: m(c.id, 300) } };
    });
    distribute(e, 'x', 'center');
    const cx = [a.id, b.id, c.id].map((id) => box(id).x + box(id).width / 2).sort((p, q) => p - q);
    expect(cx[1] - cx[0]).toBeCloseTo(cx[2] - cx[1]);
    distribute(e, 'x', 'spacing');
    const bs = [a.id, b.id, c.id].map(box).sort((p, q) => p.x - q.x);
    expect(bs[1].x - (bs[0].x + bs[0].width)).toBeCloseTo(bs[2].x - (bs[1].x + bs[1].width));
  });
});

describe('key object, edge distribution and exact spacing (Align panel)', () => {
  const at = (s: { worldToScreen(p: { x: number; y: number }): { x: number; y: number } }, x: number, y: number, mods: Partial<ToolPointer> = {}): ToolPointer => ({
    world: { x, y }, screen: s.worldToScreen({ x, y }), button: 0, buttons: 1, shift: false, alt: false, mod: false, pressure: 0.5, tiltX: 0, tiltY: 0, pointerType: 'mouse', time: 0, ...mods,
  });
  const click = (e: EditorEngine, s: Parameters<typeof at>[0], x: number, y: number, mods: Partial<ToolPointer> = {}) => {
    const ctx = e.toolContext();
    selectTool.down!(ctx, at(s, x, y, mods));
    selectTool.up!(ctx, { ...at(s, x, y, mods), buttons: 0 });
  };

  it('a click on a selected object of a multiple selection makes it the key object; again cancels it; it never moves', () => {
    const a = rect(10, 10, 20, 20, 'A'), b = rect(100, 50, 40, 40, 'B'), c = rect(300, 30, 10, 10, 'C');
    const { e, s } = engineWith((d) => insertNode(insertNode(insertNode(d, a), b), c));
    const box = (id: string) => worldBounds(s.doc, id, monoMeasurer, false)!;
    e.select([a.id, b.id, c.id]);
    expect(() => align(e, 'left', 'keyObject')).toThrow('error.noKeyObject');
    click(e, s, 120, 70); // on B, already selected
    expect(s.selection).toEqual([a.id, b.id, c.id]); // the selection is kept
    expect(s.validKeyObject()).toBe(b.id);
    const before = s.history.entries().past.length;
    align(e, 'left', 'keyObject');
    expect([box(a.id).x, box(b.id).x, box(c.id).x]).toEqual([100, 100, 100]); // to B's left edge, B stays
    align(e, 'bottom', 'keyObject');
    for (const id of [a.id, b.id, c.id]) expect(box(id).y + box(id).height).toBeCloseTo(90);
    expect(s.history.entries().past.length).toBe(before + 2);
    // clicking the key object again cancels it; a Shift-click or a new selection without it does too
    click(e, s, 120, 70);
    expect(s.validKeyObject()).toBeNull();
    click(e, s, 120, 70);
    expect(s.validKeyObject()).toBe(b.id);
    click(e, s, 120, 70, { shift: true }); // removes B from the selection
    expect(s.selection).not.toContain(b.id);
    expect(s.validKeyObject()).toBeNull();
    // one object selected: no key object
    e.select([a.id]);
    click(e, s, a.transform[4] + 15, 75);
    expect(s.keyObject).toBeNull();
  });

  it('distributes left edges, right edges, top and bottom edges between the outermost objects', () => {
    const a = rect(0, 0, 10, 10, 'A'), b = rect(50, 40, 30, 30, 'B'), c = rect(200, 100, 20, 60, 'C');
    const { e, s } = engineWith((d) => insertNode(insertNode(insertNode(d, a), b), c));
    const box = (id: string) => worldBounds(s.doc, id, monoMeasurer, false)!;
    e.select([a.id, b.id, c.id]);
    distribute(e, 'x', 'start');
    expect([box(a.id).x, box(b.id).x, box(c.id).x]).toEqual([0, 100, 200]);
    distribute(e, 'x', 'end');
    expect([a, b, c].map((n) => box(n.id).x + box(n.id).width)).toEqual([10, 115, 220]);
    distribute(e, 'y', 'start');
    expect([box(a.id).y, box(b.id).y, box(c.id).y]).toEqual([0, 50, 100]);
    distribute(e, 'y', 'end');
    expect([a, b, c].map((n) => box(n.id).y + box(n.id).height)).toEqual([10, 85, 160]);
    expect(() => {
      e.select([a.id, b.id]);
      distribute(e, 'x', 'start');
    }).toThrow('error.distributeNeedsThree');
  });

  it('Distribute Spacing with a value: exact gaps outwards from the key object, which stays; needs a key object', () => {
    const a = rect(0, 0, 10, 10, 'A'), b = rect(100, 0, 30, 10, 'B'), c = rect(300, 0, 20, 10, 'C'), d0 = rect(500, 0, 5, 10, 'D');
    const { e, s } = engineWith((d) => insertNode(insertNode(insertNode(insertNode(d, a), b), c), d0));
    const box = (id: string) => worldBounds(s.doc, id, monoMeasurer, false)!;
    e.select([a.id, b.id, c.id, d0.id]);
    expect(() => distribute(e, 'x', 'spacing', 12)).toThrow('error.noKeyObject');
    s.keyObject = b.id;
    distribute(e, 'x', 'spacing', 12);
    // B (100..130) stays; A ends 12 before it; C starts 12 after it, D 12 after C
    expect([box(a.id).x, box(b.id).x, box(c.id).x, box(d0.id).x]).toEqual([78, 100, 142, 174]);
    // a negative value overlaps them; two objects (one of them the key) are enough
    e.select([b.id, c.id]);
    s.keyObject = c.id;
    distribute(e, 'x', 'spacing', -5);
    expect(box(b.id).x + box(b.id).width).toBe(box(c.id).x + 5);
    expect(box(c.id).x).toBe(142);
  });
});

describe('Use Preview Bounds (Align panel option)', () => {
  it('aligns and distributes by the painted bounds, stroke width included, when the option is on', () => {
    // A: no stroke at x 10…60; B: a 20-wide stroke on x 200…250 (paints 190…260)
    const a = rect(10, 10, 50, 50, 'A');
    const b = createShape({ kind: 'rect', x: 200, y: 100, width: 50, height: 50, radius: 0 }, { name: 'B', fills: [], strokes: [makeStroke(solid(rgba(0, 0, 0)), 20)] });
    const { e, s } = engineWith((d) => insertNode(insertNode(d, a), b));
    const geo = (id: string) => worldBounds(s.doc, id, s.res.measurer, false)!;
    s.setSelection([a.id, b.id]);
    // off: the paths' left edges meet at 10
    align(e, 'left');
    expect(geo(b.id).x).toBeCloseTo(10, 6);
    s.undo();
    // on: what they paint — B's stroke edge meets A's edge, so B's path is 10 further right
    e.store.set((st) => ({ view: { ...st.view, previewBounds: true } }));
    align(e, 'left');
    expect(geo(a.id).x).toBeCloseTo(10, 6);
    expect(geo(b.id).x).toBeCloseTo(20, 6);
    expect(paintedBounds(s, s.doc, b.id)).toEqual({ x: 10, y: 90, width: 70, height: 70 });
    s.undo();
    // distribute spacing with three objects: equal painted gaps
    const c = rect(320, 10, 30, 30, 'C');
    s.execute('add', (d) => insertNode(d, c));
    s.setSelection([a.id, b.id, c.id]);
    distribute(e, 'x', 'spacing');
    const pb = (id: string) => paintedBounds(s, s.doc, id)!;
    const g1 = pb(b.id).x - (pb(a.id).x + pb(a.id).width), g2 = pb(c.id).x - (pb(b.id).x + pb(b.id).width);
    expect(g1).toBeCloseTo(g2, 6);
  });
});

describe('painted bounds (Use Preview Bounds)', () => {
  it('follow caps, stroke alignment and transforms', () => {
    const butt = createPath({ fillRule: 'nonzero', subpaths: [{ closed: false, points: [corner(0, 0), corner(100, 0)] }] }, { fills: [], strokes: [makeStroke(solid(rgba(0, 0, 0)), 10, { cap: 'butt' })] });
    const round = createPath({ fillRule: 'nonzero', subpaths: [{ closed: false, points: [corner(0, 50), corner(100, 50)] }] }, { fills: [], strokes: [makeStroke(solid(rgba(0, 0, 0)), 10, { cap: 'round' })], transform: [2, 0, 0, 2, 0, 0] });
    const inside = createShape({ kind: 'rect', x: 0, y: 200, width: 40, height: 40, radius: 0 }, { fills: [], strokes: [makeStroke(solid(rgba(0, 0, 0)), 8, { align: 'inside' })] });
    const { s } = engineWith((d) => [butt, round, inside].reduce((x, n) => insertNode(x, n), d));
    const r = (id: string) => {
      const b = paintedBounds(s, s.doc, id)!;
      return [b.x, b.y, b.width, b.height].map((v) => Math.round(v * 1000) / 1000);
    };
    expect(r(butt.id)).toEqual([0, -5, 100, 10]);
    // round caps reach 5 past each end (the outline's arcs are curves fitted to the circle: within 0.2); the object is scaled 2×
    r(round.id).forEach((v, i) => expect(Math.abs(v - [-10, 90, 220, 20][i])).toBeLessThan(0.2));
    // an inside stroke paints nothing outside the path
    expect(r(inside.id)).toEqual([0, 200, 40, 40]);
  });
});

describe('snapping (VEC-21)', () => {
  it('snaps points and moving rectangles to artboard edges/centres, objects, guides and grid', () => {
    const a = rect(100, 100, 50, 50, 'A');
    const { e, s } = engineWith((d) => ({ ...insertNode(d, a), guides: [{ id: 'g1', axis: 'x', position: 333 }] }));
    expect(e.state.view.snap.enabled).toBe(true);
    // snapping to objects starts off, as the design's Properties show it; this test turns it on
    expect(e.state.view.snap.objects).toBe(false);
    e.store.set((st) => ({ view: { ...st.view, snap: { ...st.view.snap, objects: true } } }));
    // a point 2 px from the guide snaps onto it; one 2 px from A's right edge snaps there
    expect(snapPoint(e, s, { x: 331, y: 10 }).x).toBeCloseTo(333);
    expect(snapPoint(e, s, { x: 152, y: 10 }).x).toBeCloseTo(150);
    // artboard centre (200, 150)
    const p = snapPoint(e, s, { x: 198.5, y: 151.5 });
    expect([p.x, p.y]).toEqual([200, 150]);
    // far from everything: unchanged
    const q = snapPoint(e, s, { x: 260.3, y: 222.7 });
    expect([q.x, q.y]).toEqual([260.3, 222.7]);
    // moving a rect so its left edge lands near A's right edge
    const d = snapRect(e, s, { x: 152, y: 300, width: 30, height: 30 }, []);
    expect(152 + d.dx).toBeCloseTo(150);
  });
});
