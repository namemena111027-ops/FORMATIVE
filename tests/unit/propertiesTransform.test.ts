// @vitest-environment happy-dom
/** Properties ▸ Transform: the 9-point reference point (X / Y / W / H / rotation about it) and the shear field; both repeat with Transform Again. */
import { describe, expect, it } from 'vitest';
import { EditorEngine } from '../../src/app/engine';
import { RenderResources } from '../../src/engine/render/resources';
import { monoMeasurer } from '../../src/engine/text/layout';
import { createDocument, createShape, makeFill, solid, rgba } from '../../src/core/document/factory';
import { insertNode, worldMatrix } from '../../src/core/document/tree';
import { apply, decompose } from '../../src/core/geometry/matrix';
import { worldBounds } from '../../src/engine/render/bounds';
import { refPointOf, rotateBy, sanitizeRefPoint, setFrame, shearOf, shearTo } from '../../src/app/ops/vector';
import { transformAgain } from '../../src/app/ops/transform';
import type { FormativeDocument } from '../../src/core/document/types';

const near = (a: number, b: number, eps = 1e-6) => expect(Math.abs(a - b)).toBeLessThan(eps);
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
  s.setSelection(ids);
  const box = (id: string) => worldBounds(s.doc, id, monoMeasurer, false)!;
  const rounded = (id: string) => {
    const b = box(id);
    return [b.x, b.y, b.width, b.height].map((v) => Math.round(v * 1000) / 1000 + 0);
  };
  return { e, s, ids, box, rounded };
}
const TL = { u: 0, v: 0 }, C = { u: 0.5, v: 0.5 }, BR = { u: 1, v: 1 };

describe('reference point', () => {
  it('only the nine grid points are accepted from saved preferences; anything else is the centre', () => {
    expect(sanitizeRefPoint({ u: 1, v: 0 })).toEqual({ u: 1, v: 0 });
    expect(sanitizeRefPoint({ u: 0.5, v: 1 })).toEqual({ u: 0.5, v: 1 });
    for (const bad of [null, undefined, 3, 'x', { u: 0.3, v: 0 }, { u: 1 }, { u: '0', v: 0 }, { u: Number.NaN, v: 0 }, { u: 2, v: 0 }]) expect(sanitizeRefPoint(bad)).toEqual(C);
    expect(refPointOf({ x: 10, y: 20, width: 100, height: 50 }, BR)).toEqual({ x: 110, y: 70 });
  });

  it('X / Y place the chosen point; W / H scale about it, with or without the aspect lock', () => {
    const { e, ids, rounded } = scene([[100, 100, 80, 40]]);
    setFrame(e, { x: 300 }, false, BR); // the right edge goes to 300
    expect(rounded(ids[0])).toEqual([220, 100, 80, 40]);
    setFrame(e, { y: 50 }, false, C); // the centre goes to y = 50
    expect(rounded(ids[0])).toEqual([220, 30, 80, 40]);
    setFrame(e, { width: 160 }, false, BR); // grows to the left; the bottom-right corner stays
    expect(rounded(ids[0])).toEqual([140, 30, 160, 40]);
    setFrame(e, { width: 80 }, true, C); // the centre stays, the height follows
    expect(rounded(ids[0])).toEqual([180, 40, 80, 20]);
    setFrame(e, { height: 60 }, false, TL); // the default: the top-left corner stays
    expect(rounded(ids[0])).toEqual([180, 40, 80, 60]);
  });

  it('rotation turns about the reference point; Transform Again repeats it about the same point of the new bounds', () => {
    const { e, s, ids, box } = scene([[100, 100, 80, 40]]);
    rotateBy(e, 90, TL);
    const b = box(ids[0]);
    // the top-left corner (100, 100) stays; the 80 × 40 box turns clockwise into 40 × 80 to its left
    near(b.x, 60, 1e-6);
    near(b.y, 100, 1e-6);
    near(b.width, 40, 1e-6);
    near(b.height, 80, 1e-6);
    expect(e.lastTransform).toMatchObject({ kind: 'about', u: 0, v: 0, box: 'bounds' });
    transformAgain(e);
    const b2 = box(ids[0]);
    // again about the top-left corner of the new bounds (60, 100)
    near(b2.x, -20, 1e-6);
    near(b2.y, 100, 1e-6);
    near(b2.width, 80, 1e-6);
    near((decompose(worldMatrix(s.doc, ids[0])).rotation * 180) / Math.PI, 180, 1e-6);
  });
});

describe('shear field', () => {
  it('one object: the value is its shear, replaced (not added); rotation and scale stay; about the reference point', () => {
    const { e, s, ids, box } = scene([[100, 100, 80, 40]]);
    expect(shearOf(worldMatrix(s.doc, ids[0]))).toBe(0);
    shearTo(e, 30, { u: 0.5, v: 1 }); // the bottom edge stays put
    const W = worldMatrix(s.doc, ids[0]);
    near(shearOf(W), 30);
    const b = box(ids[0]);
    near(b.y, 100);
    near(b.height, 40);
    const k = Math.tan(Math.PI / 6);
    near(b.width, 80 + 40 * k);
    // the top leans right (clockwise): the top-left corner moves right by 40·tan 30°
    const tl = apply(W, { x: 0, y: 0 });
    const bl = apply(W, { x: 0, y: 40 });
    near(tl.x - bl.x, 40 * k);
    near(bl.y - tl.y, 40);
    // typing 30 again changes nothing; 10 replaces the 30
    shearTo(e, 30, C);
    near(shearOf(worldMatrix(s.doc, ids[0])), 30);
    shearTo(e, 10, C);
    near(shearOf(worldMatrix(s.doc, ids[0])), 10);
    // rotate, then change the shear: the rotation and size stay
    rotateBy(e, 25, C);
    const before = decompose(worldMatrix(s.doc, ids[0]));
    shearTo(e, -20, C);
    const after = decompose(worldMatrix(s.doc, ids[0]));
    near(shearOf(worldMatrix(s.doc, ids[0])), -20);
    near(after.rotation, before.rotation);
    near(after.sx, before.sx);
    near(after.sy, before.sy);
    s.undo();
    near(shearOf(worldMatrix(s.doc, ids[0])), 10);
  });

  it('several objects: a horizontal shear by the value about the reference point of the shared bounds, one undo step', () => {
    const { e, s, ids, box } = scene([[0, 0, 40, 40], [100, 60, 40, 40]]);
    const past = s.history.entries().past.length;
    shearTo(e, 45, { u: 0.5, v: 1 }); // about the bottom of the shared bounds (y = 100)
    near(box(ids[1]).x, 100); // on the bottom edge: its bottom stays, its top moves right by 40
    near(box(ids[1]).width, 80);
    near(box(ids[0]).x, 60); // 100 above the pivot line: its bottom moves right by 60
    expect(s.history.entries().past.length).toBe(past + 1);
    expect(() => shearTo(e, 90)).toThrow('error.shearRange');
    expect(() => shearTo(e, Number.NaN)).toThrow('error.shearRange');
    s.setSelection([]);
    expect(() => shearTo(e, 10)).toThrow('error.nothingSelected');
  });
});
