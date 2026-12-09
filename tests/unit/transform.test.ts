// @vitest-environment happy-dom
/** Object ▸ Transform: Move / Rotate / Reflect / Scale / Shear (with Copy), Transform Each, Transform Again; transform tools' drag maths. */
import { describe, expect, it } from 'vitest';
import { EditorEngine } from '../../src/app/engine';
import { isEnabled } from '../../src/app/commands';
import { RenderResources } from '../../src/engine/render/resources';
import { monoMeasurer } from '../../src/engine/text/layout';
import { createDocument, createShape, makeFill, solid, rgba } from '../../src/core/document/factory';
import { insertNode, worldMatrix } from '../../src/core/document/tree';
import { apply, rotation, scaling } from '../../src/core/geometry/matrix';
import { worldBounds } from '../../src/engine/render/bounds';
import {
  DEFAULT_DIALOG_VALUES, applyMemory, eachValuesFor, memoryFor, moveBy, reflectAbout, reflectAcross, rotateAbout, scaleAbout, shearAbout, shearAlong, transformAgain, transformEach,
} from '../../src/app/ops/transform';
import { dragMatrix } from '../../src/tools/transformTools';
import { COMMANDS } from '../../src/app/commands';
import type { FormativeDocument } from '../../src/core/document/types';

const near = (a: number, b: number, eps = 1e-6) => expect(Math.abs(a - b)).toBeLessThan(eps);
const nearPt = (p: { x: number; y: number }, x: number, y: number) => {
  near(p.x, x);
  near(p.y, y);
};
function scene(rects: Array<[number, number, number, number]>) {
  let doc: FormativeDocument = createDocument({ width: 400, height: 300 });
  const ids: string[] = [];
  for (const [x, y, w, h] of rects) {
    const r = createShape({ kind: 'rect', x, y, width: w, height: h, radius: 0 }, { fills: [makeFill(solid(rgba(200, 0, 0)))] });
    doc = insertNode(doc, r);
    ids.push(r.id);
  }
  const e = new EditorEngine();
  const s = e.openDocument(doc, new RenderResources(monoMeasurer));
  const box = (id: string) => worldBounds(s.doc, id, monoMeasurer, false)!;
  const paths = () => Object.values(s.doc.nodes).filter((n) => n.type === 'path').map((n) => n.id);
  return { e, s, ids, box, paths };
}
const boxOf = (b: { x: number; y: number; width: number; height: number }) => [b.x, b.y, b.width, b.height].map((v) => Math.round(v * 1000) / 1000 + 0);

describe('transform matrices', () => {
  it('reflect across an axis; shear leans clockwise for positive angles', () => {
    nearPt(apply(reflectAcross(90), { x: 3, y: 4 }), -3, 4); // vertical axis: left ↔ right
    nearPt(apply(reflectAcross(0), { x: 3, y: 4 }), 3, -4); // horizontal axis: upside down
    nearPt(apply(reflectAcross(45), { x: 1, y: 0 }), 0, 1);
    const k = Math.tan(Math.PI / 6);
    nearPt(apply(shearAlong(30, 0), { x: 0, y: -10 }), 10 * k, -10); // the top moves right
    nearPt(apply(shearAlong(30, 90), { x: 10, y: 0 }), 10, 10 * k); // the right side moves down
  });
  it('tool drags: rotate (Shift 45°), reflect axis through the pointer, scale (Shift uniform), shear', () => {
    const o = { x: 0, y: 0 };
    nearPt(apply(dragMatrix('rotate', o, { x: 10, y: 0 }, { x: 0, y: 10 }, false), { x: 5, y: 0 }), 0, 5);
    const a = (50 * Math.PI) / 180;
    nearPt(apply(dragMatrix('rotate', o, { x: 10, y: 0 }, { x: Math.cos(a), y: Math.sin(a) }, true), { x: 1, y: 0 }), Math.SQRT1_2, Math.SQRT1_2);
    nearPt(apply(dragMatrix('reflect', o, { x: 10, y: 0 }, { x: 0, y: 10 }, false), { x: 3, y: 4 }), -3, 4);
    nearPt(apply(dragMatrix('scale', o, { x: 10, y: 10 }, { x: 20, y: 5 }, false), { x: 1, y: 1 }), 2, 0.5);
    nearPt(apply(dragMatrix('scale', o, { x: 10, y: 10 }, { x: 20, y: 5 }, true), { x: 1, y: 1 }), 2, 2);
    nearPt(apply(dragMatrix('shear', o, { x: 0, y: -10 }, { x: 5, y: -10 }, false), { x: 0, y: -10 }), 5, -10);
    nearPt(apply(dragMatrix('shear', o, { x: 10, y: 0 }, { x: 10, y: 4 }, false), { x: 10, y: 0 }), 10, 4);
  });
});

describe('Object ▸ Transform', () => {
  it('rotate about the selection centre, then Transform Again; one undo step each', () => {
    const { e, s, ids, box } = scene([[0, 0, 40, 20]]);
    e.select(ids);
    rotateAbout(e, 90);
    expect(boxOf(box(ids[0]))).toEqual([10, -10, 20, 40]);
    transformAgain(e);
    expect(boxOf(box(ids[0]))).toEqual([0, 0, 40, 20]);
    const m = worldMatrix(s.doc, ids[0]);
    nearPt(apply(m, { x: 0, y: 0 }), 40, 20); // rotated 180°: the corner (0, 0) is now at (40, 20)
    s.undo();
    expect(boxOf(box(ids[0]))).toEqual([10, -10, 20, 40]);
  });
  it('a placed origin stays put: Transform Again rotates the next object about the same point', () => {
    const { e, ids, box } = scene([[100, 0, 20, 20], [200, 0, 20, 20]]);
    e.select([ids[0]]);
    rotateAbout(e, 90, { x: 0, y: 0 });
    expect(boxOf(box(ids[0]))).toEqual([-20, 100, 20, 20]);
    e.select([ids[1]]);
    transformAgain(e);
    expect(boxOf(box(ids[1]))).toEqual([-20, 200, 20, 20]);
  });
  it('Move with Copy, then Transform Again makes an evenly spaced series', () => {
    const { e, s, ids, box, paths } = scene([[0, 0, 10, 10]]);
    e.select(ids);
    const c1 = moveBy(e, 30, 5, true);
    expect(paths()).toHaveLength(2);
    expect(s.selection).toEqual(c1);
    transformAgain(e);
    transformAgain(e);
    const xs = paths().map((id) => box(id).x).sort((a, b) => a - b);
    expect(xs).toEqual([0, 30, 60, 90]);
    expect(boxOf(box(ids[0]))).toEqual([0, 0, 10, 10]); // the original stays
    s.undo();
    expect(paths()).toHaveLength(3);
  });
  it('reflect, scale and shear about the centre', () => {
    const { e, ids, box, s } = scene([[0, 0, 40, 20]]);
    e.select(ids);
    reflectAbout(e, 90);
    expect(boxOf(box(ids[0]))).toEqual([0, 0, 40, 20]);
    nearPt(apply(worldMatrix(s.doc, ids[0]), { x: 0, y: 0 }), 40, 0);
    scaleAbout(e, 200, 50);
    expect(boxOf(box(ids[0]))).toEqual([-20, 5, 80, 10]);
    shearAbout(e, 45, 0);
    // a 45° horizontal shear of a 10-high box widens it by 10
    expect(boxOf(box(ids[0]))).toEqual([-25, 5, 90, 10]);
    expect(() => shearAbout(e, 89.9)).toThrow('error.shearRange');
    expect(() => scaleAbout(e, 0, 100)).toThrow('error.sizeZero');
  });
  it('Transform Each: every object about its own reference point, then again', () => {
    const { e, ids, box } = scene([[0, 0, 40, 40], [100, 0, 20, 20]]);
    e.select(ids);
    const p = { ...DEFAULT_DIALOG_VALUES().each, scaleX: 50, scaleY: 50 };
    transformEach(e, p);
    expect(boxOf(box(ids[0]))).toEqual([10, 10, 20, 20]);
    expect(boxOf(box(ids[1]))).toEqual([105, 5, 10, 10]);
    transformEach(e, { ...p, scaleX: 200, scaleY: 200, u: 0, v: 0, moveX: 5 });
    expect(boxOf(box(ids[0]))).toEqual([15, 10, 40, 40]);
    expect(boxOf(box(ids[1]))).toEqual([110, 5, 20, 20]);
    transformAgain(e);
    expect(boxOf(box(ids[0]))).toEqual([20, 10, 80, 80]);
  });
  it('Transform Each Random: each object its own values within the given ones (scale keeps proportions); seeded, so Transform Again repeats them', () => {
    const rects: Array<[number, number, number, number]> = Array.from({ length: 12 }, (_, i) => [(i % 6) * 60, Math.floor(i / 6) * 60, 40, 40]);
    const { e, ids, box } = scene(rects);
    e.select(ids);
    const p = { ...DEFAULT_DIALOG_VALUES().each, scaleX: 50, scaleY: 50, moveX: 20, moveY: -10, angle: 0, random: true, seed: 7 };
    const v = ids.map((id) => eachValuesFor(id, p));
    for (const q of v) {
      expect(q.scaleX).toBeGreaterThanOrEqual(50);
      expect(q.scaleX).toBeLessThanOrEqual(100);
      expect(q.scaleY).toBe(q.scaleX);
      expect(q.moveX).toBeGreaterThanOrEqual(0);
      expect(q.moveX).toBeLessThanOrEqual(20);
      expect(q.moveY).toBeLessThanOrEqual(0);
      expect(q.moveY).toBeGreaterThanOrEqual(-10);
    }
    // the objects differ from each other; the same seed and ID always give the same values; another seed others
    expect(new Set(v.map((q) => q.scaleX.toFixed(6))).size).toBe(12);
    expect(eachValuesFor(ids[3], p)).toEqual(v[3]);
    expect(eachValuesFor(ids[3], { ...p, seed: 8 })).not.toEqual(v[3]);
    // off: exactly the given values
    expect(eachValuesFor(ids[0], { ...p, random: false })).toMatchObject({ scaleX: 50, scaleY: 50, moveX: 20, moveY: -10, angle: 0 });
    transformEach(e, p);
    ids.forEach((id, i) => {
      const b = box(id);
      const k = v[i].scaleX / 100;
      near(b.width, 40 * k, 1e-6);
      // about its own centre, then moved
      near(b.x, rects[i][0] + 20 - 20 * k + v[i].moveX, 1e-6);
      near(b.y, rects[i][1] + 20 - 20 * k + v[i].moveY, 1e-6);
    });
    const w1 = ids.map((id) => box(id).width);
    transformAgain(e);
    ids.forEach((id, i) => near(box(id).width, w1[i] * (v[i].scaleX / 100), 1e-6));
  });

  it("bounding-box scaling is remembered in the object's own axes", () => {
    const { e, s, ids, box } = scene([[0, 0, 40, 20], [100, 100, 40, 20]]);
    e.select([ids[1]]);
    rotateAbout(e, 90); // the second object now stands upright
    e.lastTransform = { kind: 'frame', L: scaling(2, 1), u: 0, v: 0.5, copy: false, label: 'history.scale' };
    e.select([ids[0]]);
    transformAgain(e);
    expect(boxOf(box(ids[0]))).toEqual([0, 0, 80, 20]);
    e.select([ids[1]]);
    transformAgain(e);
    // along its own (rotated) width: taller, not wider
    expect(boxOf(box(ids[1]))).toEqual([110, 90, 20, 80]);
    void s;
  });
  it('dialog values become a memory; impossible values are refused', () => {
    const v = DEFAULT_DIALOG_VALUES();
    expect(memoryFor('rotate', { ...v, angle: 30 }, null, false)).toMatchObject({ kind: 'about', u: 0.5, v: 0.5, label: 'history.rotate' });
    expect(memoryFor('rotate', { ...v, angle: 30 }, { x: 1, y: 2 }, true)).toMatchObject({ kind: 'world', copy: true });
    expect(memoryFor('move', { ...v, dx: 3 }, null, false)).toMatchObject({ kind: 'world', D: [1, 0, 0, 1, 3, 0] });
    expect(() => memoryFor('scale', { ...v, scale: 0 }, null, false)).toThrow('error.sizeZero');
    expect(() => memoryFor('shear', { ...v, angle: 90 }, null, false)).toThrow('error.shearRange');
    expect(() => memoryFor('move', { ...v, dx: NaN }, null, false)).toThrow('error.invalidNumber');
    const m = memoryFor('rotate', { ...v, angle: 90 }, null, false);
    expect(m.kind === 'about' && m.L).toEqual(rotation(Math.PI / 2));
  });
  it('Transform Again is disabled until something was transformed; needs a selection', () => {
    const { e, ids } = scene([[0, 0, 10, 10]]);
    const cmd = COMMANDS.find((c) => c.id === 'object.transformAgain')!;
    e.select(ids);
    expect(isEnabled(e, cmd)).toBe('error.nothingToTransformAgain');
    applyMemory(e, memoryFor('move', { ...DEFAULT_DIALOG_VALUES(), dx: 1 }, null, false));
    expect(isEnabled(e, cmd)).toBe(true);
    e.select([]);
    expect(isEnabled(e, cmd)).toBe('reason.noSelection');
    expect(() => transformAgain(e)).toThrow('error.nothingSelected');
  });
});
