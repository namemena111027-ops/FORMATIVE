// @vitest-environment happy-dom
/**
 * Join tool (takeover §5.9): scrub over overhangs → trim and join at the
 * crossing (exact pieces of the original curves); scrub across a gap → join
 * the two ends, extended to where their lines meet or bridged straight; the
 * two ends of one path close it; a path crossing itself becomes the closed
 * loop. In the document: the upper object survives, one undo step, transforms
 * respected, compound paths keep their other sub-paths.
 */
import { describe, expect, it } from 'vitest';
import { EditorEngine } from '../../src/app/engine';
import { RenderResources } from '../../src/engine/render/resources';
import { monoMeasurer } from '../../src/engine/text/layout';
import { createDocument, createPath, makeStroke, solid, rgba } from '../../src/core/document/factory';
import { insertNode, worldMatrix } from '../../src/core/document/tree';
import type { FormativeDocument, PathNode } from '../../src/core/document/types';
import { corner, getSegment, segmentCount, transformGeometry, type PathPoint, type SubPath } from '../../src/core/geometry/path';
import { cubicNearest } from '../../src/core/geometry/bezier';
import { joinAlongStroke, sliceSubPath } from '../../src/core/geometry/join';
import { joinAlong } from '../../src/app/ops/pathEdit';
import { getTool, TOOLBAR } from '../../src/tools/registry';
import { presetBindings } from '../../src/app/keymap';

const line = (...xy: number[]): SubPath => {
  const points: PathPoint[] = [];
  for (let i = 0; i < xy.length; i += 2) points.push(corner(xy[i], xy[i + 1]));
  return { closed: false, points };
};
const anchors = (sp: SubPath) => sp.points.map((p) => [Math.round(p.x * 1e6) / 1e6, Math.round(p.y * 1e6) / 1e6]);
const P = (x: number, y: number) => ({ x, y });

describe('Join tool geometry', () => {
  it('overhangs: the parts beyond the crossing that the stroke crosses are cut off; the paths join there', () => {
    const A = line(0, 50, 100, 50), B = line(50, 0, 50, 100);
    // a stroke over A's right end and B's bottom end
    const r = joinAlongStroke([{ key: 'a', sp: A }, { key: 'b', sp: B }], [P(90, 45), P(45, 90)], 8)!;
    expect(r.kind).toBe('trim');
    expect([r.a, r.b]).toEqual(['a', 'b']);
    expect(r.sub.closed).toBe(false);
    expect(anchors(r.sub)).toEqual([[0, 50], [50, 50], [50, 0]]);
    // the other two ends instead
    const r2 = joinAlongStroke([{ key: 'a', sp: A }, { key: 'b', sp: B }], [P(10, 55), P(55, 10)], 8)!;
    expect(anchors(r2.sub)).toEqual([[100, 50], [50, 50], [50, 100]]);
  });

  it('overhangs on curves: what is kept lies exactly on the original curves', () => {
    // a curve from (0, 0) to (100, 100) and a vertical line through it at x 60
    const curve: SubPath = { closed: false, points: [{ x: 0, y: 0, inX: 0, inY: 0, outX: 70, outY: -10, kind: 'corner' }, { x: 100, y: 100, inX: 110, inY: 30, outX: 100, outY: 100, kind: 'corner' }] };
    const B = line(60, -50, 60, 150);
    const r = joinAlongStroke([{ key: 'c', sp: curve }, { key: 'b', sp: B }], [P(90, 20), P(90, 140), P(40, 140)], 8)!;
    expect(r.kind).toBe('trim');
    // the stroke crossed the curve's end and the line's bottom: the curve from its start to the crossing, then the line up to its top end
    const X = r.sub.points[1];
    expect(X.x).toBeCloseTo(60, 9);
    const orig = getSegment(curve, 0);
    expect(cubicNearest(orig, X).distance).toBeLessThan(1e-6);
    const kept = getSegment(r.sub, 0);
    for (const t of [0.1, 0.3, 0.5, 0.7, 0.9]) {
      const p = { x: kept.p0.x * (1 - t) ** 3 + 3 * kept.p1.x * t * (1 - t) ** 2 + 3 * kept.p2.x * t * t * (1 - t) + kept.p3.x * t ** 3, y: kept.p0.y * (1 - t) ** 3 + 3 * kept.p1.y * t * (1 - t) ** 2 + 3 * kept.p2.y * t * t * (1 - t) + kept.p3.y * t ** 3 };
      expect(cubicNearest(orig, p, 64).distance).toBeLessThan(1e-6);
    }
    expect(anchors(r.sub)[0]).toEqual([0, 0]);
    expect(anchors(r.sub)[2]).toEqual([60, -50]);
  });

  it('a gap at a corner: both ends extended along their lines to where they meet', () => {
    const A = line(0, 50, 40, 50), B = line(50, 100, 50, 60);
    const r = joinAlongStroke([{ key: 'a', sp: A }, { key: 'b', sp: B }], [P(35, 65), P(55, 45)], 8)!;
    expect(r).toMatchObject({ kind: 'gap', extended: true });
    expect(anchors(r.sub)).toEqual([[0, 50], [50, 50], [50, 100]]);
  });

  it('a gap the stroke crosses counts even when the ends are out of reach; too long a gap does not', () => {
    const A = line(0, 50, 40, 50), B = line(50, 100, 50, 60);
    // a short stroke through the middle of the gap, 7 from each end; reach 3 (a gap of up to 18)
    const r = joinAlongStroke([{ key: 'a', sp: A }, { key: 'b', sp: B }], [P(42, 58), P(48, 52)], 3)!;
    expect(r).toMatchObject({ kind: 'gap', extended: true });
    expect(anchors(r.sub)).toEqual([[0, 50], [50, 50], [50, 100]]);
    // reach 2: the gap (14.1) is longer than six reaches (12)
    expect(joinAlongStroke([{ key: 'a', sp: A }, { key: 'b', sp: B }], [P(42, 58), P(48, 52)], 2)).toBeNull();
  });

  it('a gap between parallel ends (or lines meeting too far ahead): a straight segment', () => {
    const A = line(0, 50, 40, 50), B = line(50, 60, 100, 60);
    const r = joinAlongStroke([{ key: 'a', sp: A }, { key: 'b', sp: B }], [P(45, 40), P(45, 70)], 8)!;
    expect(r).toMatchObject({ kind: 'gap', extended: false });
    expect(anchors(r.sub)).toEqual([[0, 50], [40, 50], [50, 60], [100, 60]]);
    // narrow V: the lines meet 100 ahead of ends 10 apart (more than three times the gap) → straight
    const C = line(0, 40, 100, 45), D = line(0, 60, 100, 55);
    const r2 = joinAlongStroke([{ key: 'c', sp: C }, { key: 'd', sp: D }], [P(102, 40), P(102, 60)], 8)!;
    expect(r2).toMatchObject({ kind: 'gap', extended: false });
    expect(anchors(r2.sub)).toEqual([[0, 40], [100, 45], [100, 55], [0, 60]]);
  });

  it('a curved end is extended with a new straight segment; its curve is unchanged', () => {
    const A: SubPath = { closed: false, points: [{ x: 0, y: 0, inX: 0, inY: 0, outX: 20, outY: 30, kind: 'corner' }, { x: 40, y: 50, inX: 20, inY: 50, outX: 40, outY: 50, kind: 'corner' }] };
    const B = line(50, 100, 50, 60);
    const r = joinAlongStroke([{ key: 'a', sp: A }, { key: 'b', sp: B }], [P(35, 65), P(55, 45)], 8)!;
    expect(r).toMatchObject({ kind: 'gap', extended: true });
    expect(anchors(r.sub)).toEqual([[0, 0], [40, 50], [50, 50], [50, 100]]);
    expect(r.sub.points[1]).toMatchObject({ inX: 20, inY: 50, outX: 40, outY: 50 });
  });

  it('the two ends of one path close it', () => {
    const U = line(0, 0, 0, 50, 50, 50, 50, 0);
    const r = joinAlongStroke([{ key: 'u', sp: U }], [P(-5, -3), P(55, -3)], 8)!;
    expect(r).toMatchObject({ kind: 'gap', a: 'u', b: 'u' });
    expect(r.sub.closed).toBe(true);
    expect(anchors(r.sub)).toEqual([[0, 0], [0, 50], [50, 50], [50, 0]]);
    // a path drawn short of its corner closes at the corner
    const L = line(10, 0, 50, 0, 50, 50, 0, 50, 0, 10);
    const r2 = joinAlongStroke([{ key: 'l', sp: L }], [P(-4, 14), P(14, -4)], 8)!;
    expect(r2).toMatchObject({ kind: 'gap', extended: true });
    expect(r2.sub.closed).toBe(true);
    expect(anchors(r2.sub).sort()).toEqual([[0, 0], [0, 50], [50, 0], [50, 50]].sort());
  });

  it('a path crossing itself: scrubbing both ends beyond the crossing leaves the closed loop', () => {
    const alpha = line(0, 0, 100, 100, 100, 0, 0, 100);
    const r = joinAlongStroke([{ key: 'z', sp: alpha }], [P(20, -10), P(20, 110)], 8)!;
    expect(r.kind).toBe('trim');
    expect(r.sub.closed).toBe(true);
    expect(anchors(r.sub)).toEqual([[50, 50], [100, 100], [100, 0]]);
  });

  it('nothing near: null; closed paths are left alone', () => {
    const A = line(0, 0, 100, 0);
    expect(joinAlongStroke([{ key: 'a', sp: A }], [P(200, 200), P(250, 250)], 8)).toBeNull();
    const sq: SubPath = { ...line(0, 0, 50, 0, 50, 50, 0, 50), closed: true };
    expect(joinAlongStroke([{ key: 's', sp: sq }], [P(-5, -5), P(5, 5)], 8)).toBeNull();
  });

  it('slices are exact pieces with the original anchors in between', () => {
    const sp = line(0, 0, 10, 0, 10, 10);
    sp.points[1].kind = 'smooth';
    const s = sliceSubPath(sp, 0.5, 1.5)!;
    expect(anchors(s)).toEqual([[5, 0], [10, 0], [10, 5]]);
    expect(s.points.map((p) => p.kind)).toEqual(['corner', 'smooth', 'corner']);
    expect(segmentCount(s)).toBe(2);
    expect(sliceSubPath(sp, 1, 1)).toBeNull();
  });
});

describe('Join tool in the document', () => {
  function setup(extra?: (d: FormativeDocument) => FormativeDocument) {
    const e = new EditorEngine();
    let doc: FormativeDocument = createDocument({ width: 400, height: 300 });
    const a = createPath({ fillRule: 'nonzero', subpaths: [line(0, 50, 100, 50)] }, { name: 'A', fills: [], strokes: [makeStroke(solid(rgba(255, 0, 0)), 3)] });
    // B is moved by (50, 0): its own coordinates are 0…100 on x = 0
    const b = createPath({ fillRule: 'nonzero', subpaths: [line(0, 0, 0, 100)] }, { name: 'B', fills: [], strokes: [makeStroke(solid(rgba(0, 0, 255)), 5)], transform: [1, 0, 0, 1, 50, 0] });
    doc = insertNode(insertNode(doc, a), b);
    if (extra) doc = extra(doc);
    const s = e.openDocument(doc, new RenderResources(monoMeasurer));
    return { e, s, a, b };
  }
  const world = (s: { doc: FormativeDocument }, id: string) => anchors(transformGeometry((s.doc.nodes[id] as PathNode).geometry, worldMatrix(s.doc, id)).subpaths[0]);

  it('two objects: the upper one (its paint) holds the joined path, the other is deleted; one undo step; selected', () => {
    const { e, s, a, b } = setup();
    s.setSelection([]);
    const steps = s.history.entries().past.length;
    const r = joinAlong(e, [P(90, 45), P(45, 90)], 8);
    expect(r?.kind).toBe('trim');
    expect(s.doc.nodes[a.id]).toBeUndefined();
    const nb = s.doc.nodes[b.id] as PathNode;
    expect(nb.strokes[0].width).toBe(5);
    expect(world(s, b.id)).toEqual([[0, 50], [50, 50], [50, 0]]);
    expect(s.history.entries().past.length).toBe(steps + 1);
    expect(s.selection).toEqual([b.id]);
    s.undo();
    expect(s.doc.nodes[a.id]).toBeDefined();
    expect(world(s, b.id)).toEqual([[50, 0], [50, 100]]);
  });

  it('with a selection only the selected paths are joined; nothing to join: null and no undo step', () => {
    const { e, s, a } = setup();
    s.setSelection([a.id]);
    const steps = s.history.entries().past.length;
    expect(joinAlong(e, [P(90, 45), P(45, 90)], 8)).toBeNull();
    expect(s.history.entries().past.length).toBe(steps);
  });

  it('a compound path keeps its other sub-paths', () => {
    let cid = '';
    const { e, s, b } = setup((d) => {
      const c = createPath({ fillRule: 'nonzero', subpaths: [line(0, 50, 100, 50), line(200, 200, 250, 250)] }, { name: 'C', fills: [], strokes: [makeStroke(solid(rgba(0, 0, 0)), 1)] });
      cid = c.id;
      return insertNode(d, c);
    });
    // select B and the compound path C (C is on top)
    s.setSelection([b.id, cid]);
    expect(joinAlong(e, [P(90, 45), P(45, 90)], 8)?.kind).toBe('trim');
    // C is the upper one: it now holds the joined path and its own second sub-path; B is gone
    expect(s.doc.nodes[b.id]).toBeUndefined();
    const c = s.doc.nodes[cid] as PathNode;
    expect(c.geometry.subpaths).toHaveLength(2);
    const j = anchors(c.geometry.subpaths[0]);
    expect(j[0][0] === 0 ? j : j.slice().reverse()).toEqual([[0, 50], [50, 50], [50, 0]]);
    expect(anchors(c.geometry.subpaths[1])).toEqual([[200, 200], [250, 250]]);
  });

  it('the tool is in the Pencil group, with no shortcut in either preset', () => {
    expect(getTool('join').meta.group).toBe('pencil');
    expect(TOOLBAR.find((g) => g.group === 'pencil')?.tools).toContain('join');
    for (const p of ['formative', 'illustrator'] as const) expect(presetBindings(p)['tool:join'] ?? []).toEqual([]);
  });
});
