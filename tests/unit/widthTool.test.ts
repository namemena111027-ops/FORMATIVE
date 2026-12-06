// @vitest-environment happy-dom
/**
 * Width tool (takeover §7.4): width points as data, and the tool driven with
 * pointer events — add a point by dragging away from a stroke, change its
 * width by its handle, move it along the path, remove it with Delete; one
 * undo step per drag.
 */
import { describe, expect, it } from 'vitest';
import { insertWidthPoint, locateOnPath, movePoint, profileAt, removePoint, setPointWidth } from '../../src/core/geometry/widthPoints';
import { corner, type PathGeometry } from '../../src/core/geometry/path';
import { EditorEngine } from '../../src/app/engine';
import { RenderResources } from '../../src/engine/render/resources';
import { monoMeasurer } from '../../src/engine/text/layout';
import { createDocument, createPath, makeStroke, solid, rgba } from '../../src/core/document/factory';
import { insertNode } from '../../src/core/document/tree';
import type { PathNode } from '../../src/core/document/types';
import type { ToolPointer } from '../../src/tools/types';
import { widthTool, widthToolState } from '../../src/tools/widthTool';
import { hitNode } from '../../src/tools/common';

const line = (x1: number, y1: number, x2: number, y2: number): PathGeometry => ({ fillRule: 'nonzero', subpaths: [{ closed: false, points: [corner(x1, y1), corner(x2, y2)] }] });

describe('width points', () => {
  it('interpolates between points and holds the ends', () => {
    const p = [{ t: 0.2, w: 1 }, { t: 0.6, w: 3 }];
    expect(profileAt(p, 0)).toBe(1);
    expect(profileAt(p, 0.4)).toBeCloseTo(2, 9);
    expect(profileAt(p, 1)).toBe(3);
    expect(profileAt(null, 0.5)).toBe(1);
  });

  it('a first point starts from a uniform profile; a point on an existing one changes it', () => {
    const a = insertWidthPoint(null, 0.25, 4);
    expect(a).toEqual({ profile: [{ t: 0, w: 1 }, { t: 0.25, w: 4 }, { t: 1, w: 1 }], index: 1 });
    const b = insertWidthPoint(a.profile, 0.2500001, 2);
    expect(b.profile).toEqual([{ t: 0, w: 1 }, { t: 0.25, w: 2 }, { t: 1, w: 1 }]);
    expect(insertWidthPoint(a.profile, 0.5, 5000).profile[2].w).toBe(1000); // the schema's limit
    expect(setPointWidth(a.profile, 1, -3)[1].w).toBe(0);
  });

  it('moves stay between the neighbours; the end points do not move', () => {
    const p = [{ t: 0, w: 1 }, { t: 0.3, w: 2 }, { t: 0.6, w: 3 }, { t: 1, w: 1 }];
    expect(movePoint(p, 1, 0.45)[1].t).toBe(0.45);
    expect(movePoint(p, 1, 0.9)[1].t).toBeCloseTo(0.599, 9);
    expect(movePoint(p, 1, -1)[1].t).toBeCloseTo(0.001, 9);
    expect(movePoint(p, 0, 0.5)).toEqual(p);
  });

  it('removing points: a profile that is uniform at 100 % again becomes a plain stroke', () => {
    const p = [{ t: 0, w: 1 }, { t: 0.5, w: 3 }, { t: 1, w: 1 }];
    expect(removePoint(p, 1)).toBeNull();
    expect(removePoint(p, 0)).toEqual([{ t: 0.5, w: 3 }, { t: 1, w: 1 }]);
  });

  it('locates a point by length along its subpath (straight segments too)', () => {
    const g: PathGeometry = { fillRule: 'nonzero', subpaths: [{ closed: false, points: [corner(0, 0), corner(100, 0), corner(100, 100)] }] };
    const r = locateOnPath(g, { x: 50, y: 7 })!;
    expect(r.t).toBeCloseTo(0.25, 6);
    expect(r.distance).toBeCloseTo(7, 6);
    expect(locateOnPath(g, { x: 108, y: 75 })!.t).toBeCloseTo(0.875, 6);
  });
});

describe('the Width tool', () => {
  function setup() {
    const e = new EditorEngine();
    const doc = createDocument({ width: 300, height: 200 });
    const p = createPath(line(50, 100, 250, 100), { name: 'L', fills: [], strokes: [makeStroke(solid(rgba(0, 0, 0)), 4)] });
    const s = e.openDocument(insertNode(doc, p), new RenderResources(monoMeasurer));
    e.setTool('width');
    const at = (x: number, y: number, buttons = 1): ToolPointer => ({ world: { x, y }, screen: s.worldToScreen({ x, y }), button: 0, buttons, shift: false, alt: false, mod: false, pressure: 0.5, tiltX: 0, tiltY: 0, pointerType: 'mouse', time: 0 });
    const ctx = e.toolContext();
    const dragTo = (x1: number, y1: number, x2: number, y2: number) => {
      widthTool.down!(ctx, at(x1, y1));
      for (let k = 1; k <= 4; k++) widthTool.move!(ctx, at(x1 + ((x2 - x1) * k) / 4, y1 + ((y2 - y1) * k) / 4));
      widthTool.up!(ctx, at(x2, y2, 0));
    };
    const raw = () => (s.doc.nodes[p.id] as PathNode).strokes[0].widthProfile;
    // positions are lengths divided by lengths: compare them to 9 places
    const prof = () => raw()?.map((q) => ({ t: Math.round(q.t * 1e9) / 1e9, w: Math.round(q.w * 1e9) / 1e9 })) ?? null;
    const steps = () => s.history.entries().past.length;
    return { e, s, ctx, at, dragTo, prof, steps, id: p.id };
  }

  it('dragging away from the stroke adds a width point: twice the distance wide, one undo step, the selection untouched', () => {
    const { s, dragTo, prof, steps } = setup();
    const n0 = steps();
    dragTo(100, 101, 100, 112); // 12 from the path: 24 wide = 6 × 4
    expect(prof()).toEqual([{ t: 0, w: 1 }, { t: 0.25, w: 6 }, { t: 1, w: 1 }]);
    expect(steps()).toBe(n0 + 1);
    expect(s.selection).toEqual([]);
    expect(widthToolState().chosen).toMatchObject({ index: 1 });
  });

  it('a press on the stroke without dragging changes nothing', () => {
    const { ctx, at, prof, steps } = setup();
    const n0 = steps();
    widthTool.down!(ctx, at(150, 100));
    widthTool.move!(ctx, at(150.2, 100.2));
    widthTool.up!(ctx, at(150.2, 100.2, 0));
    expect(prof()).toBeNull();
    expect(steps()).toBe(n0);
  });

  it('the handle changes the width; the centre moves the point along the path; Delete removes it', () => {
    const { ctx, dragTo, prof, steps } = setup();
    dragTo(100, 101, 100, 112);
    // handle at (100, 112): drag it in to 6 from the path → 12 wide = 3 × 4
    dragTo(100, 112, 100, 106);
    expect(prof()![1]).toEqual({ t: 0.25, w: 3 });
    // centre at (100, 100): drag it along to x 200 (t 0.75)
    const n0 = steps();
    dragTo(100, 100, 200, 103);
    expect(prof()![1].t).toBeCloseTo(0.75, 3);
    expect(prof()![1].w).toBe(3);
    expect(steps()).toBe(n0 + 1);
    const del = new KeyboardEvent('keydown', { key: 'Delete' });
    expect(widthTool.key!(ctx, del)).toBe(true);
    expect(prof()).toBeNull(); // only the uniform ends were left
  });

  it('the stroke is hit where a width point makes it wider than its weight', () => {
    const { s, dragTo, id } = setup();
    dragTo(150, 101, 150, 120); // 40 wide at x 150
    expect(hitNode(s, s.doc.nodes[id], { x: 150, y: 117 }, 0.5)).toBe(true);
  });
});
