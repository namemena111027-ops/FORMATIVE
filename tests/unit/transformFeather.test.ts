// @vitest-environment happy-dom
/** The Transform vector effect and the Feather effect (format v8; takeover §10 remaining effects). */
import { describe, expect, it } from 'vitest';
import { applyPathEffect, MAX_EFFECT_POINTS, MAX_TRANSFORM_COPIES } from '../../src/core/geometry/vectorEffects';
import { geometryBounds, type PathGeometry } from '../../src/core/geometry/path';
import { shapeToGeometry } from '../../src/core/geometry/shapes';
import { feather } from '../../src/engine/render/effects';
import { effectContextPadding, worldBounds } from '../../src/engine/render/bounds';
import { monoMeasurer } from '../../src/engine/text/layout';
import { checkDocumentSchema } from '../../src/core/serialization/schema';
import { migrate } from '../../src/core/serialization/migrations';
import { createDocument, createShape, makeFill, solid, rgba } from '../../src/core/document/factory';
import { insertNode } from '../../src/core/document/tree';
import { FORMAT_VERSION } from '../../src/core/document/types';

type T = Extract<Parameters<typeof applyPathEffect>[1], { type: 'transform' }>;
const tf = (p: Partial<T>): T => ({ type: 'transform', scaleX: 100, scaleY: 100, moveX: 0, moveY: 0, angle: 0, reflectX: false, reflectY: false, copies: 0, ...p });
const square = (): PathGeometry => shapeToGeometry({ kind: 'rect', x: 0, y: 0, width: 100, height: 100, radius: 0 });
/** signed area of a polygon through the anchors (orientation) */
const area = (pts: Array<{ x: number; y: number }>) => pts.reduce((s, p, i) => s + p.x * pts[(i + 1) % pts.length].y - pts[(i + 1) % pts.length].x * p.y, 0) / 2;

describe('Transform vector effect', () => {
  it('without copies the outline itself is transformed: scale about the centre, then move', () => {
    const g = applyPathEffect(square(), tf({ scaleX: 50, scaleY: 200, moveX: 10, moveY: -5 }));
    expect(g.subpaths).toHaveLength(1);
    const b = geometryBounds(g)!;
    expect(b.x).toBeCloseTo(35);
    expect(b.width).toBeCloseTo(50);
    expect(b.y).toBeCloseTo(-55);
    expect(b.height).toBeCloseTo(200);
  });

  it('copies: the original stays and each copy is transformed once more than the one before', () => {
    const g = applyPathEffect(square(), tf({ moveX: 120, copies: 3 }));
    expect(g.subpaths).toHaveLength(4);
    expect(g.subpaths.map((sp) => Math.round(Math.min(...sp.points.map((p) => p.x))))).toEqual([0, 120, 240, 360]);
    // rotation accumulates: the third copy is turned 3 × 30°
    const r = applyPathEffect(square(), tf({ angle: 30, copies: 3 }));
    const p0 = r.subpaths[3].points[0];
    const ang = (Math.atan2(p0.y - 50, p0.x - 50) * 180) / Math.PI;
    expect(ang).toBeCloseTo(-135 + 90, 3);
  });

  it('reflected copies keep the orientation of the original (overlaps stay filled); reflection flips the outline', () => {
    const tri: PathGeometry = shapeToGeometry({ kind: 'polygon', cx: 50, cy: 50, radius: 40, sides: 3, rotation: 0 });
    const top = Math.min(...tri.subpaths[0].points.map((p) => p.y));
    const g = applyPathEffect(tri, tf({ reflectX: true, copies: 1 }));
    expect(Math.sign(area(g.subpaths[1].points))).toBe(Math.sign(area(g.subpaths[0].points)));
    // Reflect X flips upside down about the centre of the bounds: the apex now points the other way
    const b = geometryBounds(tri)!;
    expect(Math.max(...g.subpaths[1].points.map((p) => p.y))).toBeCloseTo(b.y + b.height - (top - b.y), 6);
  });

  it('bounded: copies are capped by the schema and by the point budget', () => {
    const many = applyPathEffect(square(), tf({ moveX: 1, copies: MAX_TRANSFORM_COPIES * 10 }));
    expect(many.subpaths.length).toBe(MAX_TRANSFORM_COPIES + 1);
    const big: PathGeometry = { fillRule: 'nonzero', subpaths: [{ closed: true, points: Array.from({ length: 4000 }, (_, i) => ({ x: Math.cos(i), y: Math.sin(i), inX: Math.cos(i), inY: Math.sin(i), outX: Math.cos(i), outY: Math.sin(i), kind: 'corner' as const })) }] };
    const out = applyPathEffect(big, tf({ moveX: 3, copies: 100 }));
    expect(out.subpaths.reduce((k, sp) => k + sp.points.length, 0)).toBeLessThanOrEqual(MAX_EFFECT_POINTS);
  });
});

describe('Feather effect', () => {
  it('the alpha fades from about 0 on the outline to full at the radius inside; colours do not change', () => {
    // a 100 × 60 opaque red block in the middle of 160 × 100 transparent pixels
    const w = 160, h = 100, data = new Uint8ClampedArray(w * h * 4);
    for (let y = 20; y < 80; y++)
      for (let x = 30; x < 130; x++) data.set([255, 0, 0, 255], (y * w + x) * 4);
    const out = feather({ width: w, height: h, channels: 4, data }, 10).data;
    const a = (x: number, y: number) => out[(y * w + x) * 4 + 3];
    expect(a(30, 50)).toBeLessThan(40); // on the outline
    expect(a(35, 50)).toBeGreaterThan(80);
    expect(a(35, 50)).toBeLessThan(220);
    expect(a(42, 50)).toBeGreaterThan(245); // more than the radius inside
    expect(a(80, 50)).toBe(255);
    expect(a(20, 50)).toBe(0); // nothing spreads outside
    expect([out[(50 * w + 31) * 4], out[(50 * w + 31) * 4 + 1]]).toEqual([255, 0]);
    // radius 0: unchanged
    expect(feather({ width: w, height: h, channels: 4, data }, 0).data).toBe(data);
  });

  it('the outline does not grow, but a part of the canvas is drawn with enough pixels around it', () => {
    const r = createShape({ kind: 'rect', x: 0, y: 0, width: 60, height: 60, radius: 0 }, { fills: [makeFill(solid(rgba(200, 40, 60)))], strokes: [] });
    const plain = insertNode(createDocument({ width: 100, height: 100 }), r);
    const fx = insertNode(createDocument({ width: 100, height: 100 }), { ...r, effects: [{ id: 'f', enabled: true, type: 'feather' as const, radius: 10 }] });
    expect(worldBounds(fx, r.id, monoMeasurer)).toEqual(worldBounds(plain, r.id, monoMeasurer));
    // a 1 px region in the middle needs the pixels within the blur reach (3σ = 1.2 × radius)
    expect(effectContextPadding(fx.nodes[r.id])).toBeGreaterThanOrEqual(12);
    expect(effectContextPadding(plain.nodes[r.id])).toBe(0);
  });
});

describe('format v8', () => {
  it('the schema checks transform effects and feather; v7 files migrate unchanged', () => {
    expect(FORMAT_VERSION).toBeGreaterThanOrEqual(8);
    const r = createShape({ kind: 'rect', x: 0, y: 0, width: 10, height: 10, radius: 0 }, { fills: [makeFill(solid(rgba(1, 2, 3)))], strokes: [] });
    const ok = { ...r, pathEffects: [{ id: 'a', enabled: true, ...tf({ copies: 2 }) }], effects: [{ id: 'b', enabled: true, type: 'feather' as const, radius: 5 }] };
    const doc = insertNode(createDocument({ width: 50, height: 50 }), ok);
    expect(checkDocumentSchema(doc)).toEqual([]);
    const bad = insertNode(createDocument({ width: 50, height: 50 }), { ...ok, pathEffects: [{ id: 'a', enabled: true, ...tf({ copies: MAX_TRANSFORM_COPIES + 1 }) }] });
    expect(checkDocumentSchema(bad).length).toBeGreaterThan(0);
    const badF = insertNode(createDocument({ width: 50, height: 50 }), { ...ok, effects: [{ id: 'b', enabled: true, type: 'feather' as const, radius: -1 }] });
    expect(checkDocumentSchema(badF).length).toBeGreaterThan(0);
    const v7 = { ...createDocument({ width: 10, height: 10 }), formatVersion: 7 } as Record<string, unknown>;
    expect(migrate(v7, 7).applied[0]).toBe(7);
  });
});
