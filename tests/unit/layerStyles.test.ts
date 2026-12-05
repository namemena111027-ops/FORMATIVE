import { describe, expect, it } from 'vitest';
import { applyLayerStyles, blurField, distanceField, layerStylePadding } from '../../src/engine/render/layerStyles';
import { applyEffectChain } from '../../src/engine/render/effects';
import { defaultEffect } from '../../src/app/ops/layers';
import { checkNodeSchema } from '../../src/core/serialization/schema';
import { createShape } from '../../src/core/document/factory';
import { migrate } from '../../src/core/serialization/migrations';
import { createDocument } from '../../src/core/document/factory';
import { FORMAT_VERSION, type Effect, type EffectBody, type RGBA } from '../../src/core/document/types';
import type { PixelBuffer } from '../../src/engine/raster/surface';

const W = 60, H = 60;
/** A 60×60 buffer with an opaque mid-grey square from (20,20) to (40,40) on transparent. */
function square(c: [number, number, number] = [128, 128, 128]): PixelBuffer {
  const data = new Uint8ClampedArray(W * H * 4);
  for (let y = 20; y < 40; y++) for (let x = 20; x < 40; x++) data.set([...c, 255], (y * W + x) * 4);
  return { width: W, height: H, channels: 4, data };
}
const px = (b: PixelBuffer, x: number, y: number) => Array.from(b.data.slice((y * b.width + x) * 4, (y * b.width + x) * 4 + 4));
const fx = <T extends EffectBody['type']>(type: T, patch: Partial<Extract<EffectBody, { type: T }>> = {}) => ({ id: type, enabled: true, ...defaultEffect(type), ...patch }) as Effect;
const red: RGBA = { r: 255, g: 0, b: 0, a: 1 };
const lum = (p: number[]) => p[0] + p[1] + p[2];

describe('layer style building blocks', () => {
  it('distanceField is the exact Euclidean distance to the nearest seed', () => {
    const w = 17, h = 13;
    const seeds = [[2, 3], [14, 1], [8, 11]];
    const d = distanceField((i) => seeds.some(([x, y]) => y * w + x === i), w, h);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) expect(d[y * w + x]).toBeCloseTo(Math.min(...seeds.map(([sx, sy]) => Math.hypot(x - sx, y - sy))), 4);
  });

  it('blurField keeps a constant field constant inside and spreads an edge over the radius', () => {
    const f = new Float32Array(100 * 100).fill(0);
    for (let y = 0; y < 100; y++) for (let x = 50; x < 100; x++) f[y * 100 + x] = 1;
    const b = blurField(f, 100, 100, 10);
    expect(b[50 * 100 + 75]).toBeCloseTo(1, 2); // far from both the edge and the image border (outside the image counts as transparent)
    expect(b[50 * 100 + 10]).toBeCloseTo(0, 2);
    expect(b[50 * 100 + 50]).toBeGreaterThan(0.35);
    expect(b[50 * 100 + 50]).toBeLessThan(0.65);
  });
});

describe('layer styles (Photoshop-style, non-destructive)', () => {
  it('stroke outside / inside / centre sits exactly on its side of the edge', () => {
    const outside = applyLayerStyles(square(), [fx('layerStroke', { size: 3, position: 'outside', color: red })], 1);
    expect(px(outside, 18, 30)).toEqual([255, 0, 0, 255]); // 2 px outside
    expect(px(outside, 15, 30)[3]).toBe(0); // 5 px outside: nothing
    expect(px(outside, 21, 30)).toEqual([128, 128, 128, 255]); // inside untouched
    const inside = applyLayerStyles(square(), [fx('layerStroke', { size: 3, position: 'inside', color: red })], 1);
    expect(px(inside, 21, 30)).toEqual([255, 0, 0, 255]);
    expect(px(inside, 30, 30)).toEqual([128, 128, 128, 255]);
    expect(px(inside, 18, 30)[3]).toBe(0);
    const centre = applyLayerStyles(square(), [fx('layerStroke', { size: 4, position: 'center', color: red })], 1);
    expect(px(centre, 19, 30)).toEqual([255, 0, 0, 255]);
    expect(px(centre, 20, 30)).toEqual([255, 0, 0, 255]);
    expect(px(centre, 24, 30)).toEqual([128, 128, 128, 255]);
    // the stroke scales with the view (2 device px per unit)
    const big = applyLayerStyles(square(), [fx('layerStroke', { size: 3, position: 'outside', color: red })], 2);
    expect(px(big, 15, 30)).toEqual([255, 0, 0, 255]);
  });

  it('colour overlay mixes by its opacity and stays inside the shape', () => {
    const o = applyLayerStyles(square([0, 0, 0]), [fx('colorOverlay', { color: { r: 200, g: 100, b: 0, a: 1 }, opacity: 0.5 })], 1);
    expect(px(o, 30, 30)).toEqual([100, 50, 0, 255]);
    expect(px(o, 10, 10)[3]).toBe(0);
  });

  it('gradient overlay runs across the shape at its angle', () => {
    const g = applyLayerStyles(square(), [fx('gradientOverlay', { angle: 0 })], 1); // black (left) → white (right)
    expect(lum(px(g, 20, 30))).toBeLessThan(40);
    expect(lum(px(g, 39, 30))).toBeGreaterThan(720);
    const v = applyLayerStyles(square(), [fx('gradientOverlay', { angle: 90 })], 1); // bottom → top
    expect(lum(px(v, 30, 39))).toBeLessThan(40);
    expect(lum(px(v, 30, 20))).toBeGreaterThan(720);
    const r = applyLayerStyles(square(), [fx('gradientOverlay', { angle: 0, reverse: true })], 1);
    expect(lum(px(r, 20, 30))).toBeGreaterThan(720);
  });

  it('inner shadow falls on the edges facing away from the light, inside the shape only', () => {
    const s = applyLayerStyles(square(), [fx('innerShadow', { dx: 4, dy: 4, blur: 2, opacity: 1 })], 1);
    expect(lum(px(s, 21, 30))).toBeLessThan(lum(px(s, 38, 30)) - 100); // shadow on the left (offset to the right)
    expect(lum(px(s, 30, 21))).toBeLessThan(lum(px(s, 30, 38)) - 100); // and at the top
    expect(px(s, 30, 30)).toEqual([128, 128, 128, 255]);
    expect(px(s, 10, 10)[3]).toBe(0);
  });

  it('inner glow from the edge tints the rim, from the centre tints the middle', () => {
    const white: RGBA = { r: 255, g: 255, b: 255, a: 1 };
    const e = applyLayerStyles(square([0, 0, 0]), [fx('innerGlow', { blur: 6, color: white, opacity: 1, source: 'edge' })], 1);
    expect(lum(px(e, 20, 30))).toBeGreaterThan(lum(px(e, 30, 30)) + 200);
    const c = applyLayerStyles(square([0, 0, 0]), [fx('innerGlow', { blur: 6, color: white, opacity: 1, source: 'center' })], 1);
    expect(lum(px(c, 30, 30))).toBeGreaterThan(lum(px(c, 20, 30)) + 200);
  });

  it('inner bevel lights the edges facing the light and shades the opposite ones; flat middle unchanged', () => {
    const b = applyLayerStyles(square(), [fx('bevel', { style: 'inner', size: 5, angle: 135, altitude: 30 })], 1); // light from the upper left
    expect(lum(px(b, 21, 30))).toBeGreaterThan(384 + 40); // left edge lit
    expect(lum(px(b, 38, 30))).toBeLessThan(384 - 40); // right edge shaded
    expect(lum(px(b, 30, 21))).toBeGreaterThan(384 + 40); // top edge lit
    expect(px(b, 30, 30)).toEqual([128, 128, 128, 255]);
    const down = applyLayerStyles(square(), [fx('bevel', { style: 'inner', size: 5, angle: 135, direction: 'down' })], 1);
    expect(lum(px(down, 21, 30))).toBeLessThan(384 - 40); // direction down swaps light and shade
  });

  it('outer bevel and emboss draw outside the shape too (with padding reserved)', () => {
    const o = applyLayerStyles(square(), [fx('bevel', { style: 'outer', size: 5, angle: 135 })], 1);
    expect(px(o, 17, 30)[3]).toBeGreaterThan(0);
    expect(px(o, 30, 30)).toEqual([128, 128, 128, 255]); // the content itself is not shaded by an outer bevel
    expect(layerStylePadding([fx('bevel', { style: 'outer', size: 5, soften: 0 })])).toBeGreaterThanOrEqual(10);
    expect(layerStylePadding([fx('bevel', { style: 'inner', size: 5 })])).toBe(0);
    expect(layerStylePadding([fx('layerStroke', { size: 6, position: 'outside' })])).toBeGreaterThanOrEqual(6);
  });

  it('satin adds bands inside the shape; disabled styles do nothing; empty layers stay empty', () => {
    const s = applyLayerStyles(square([200, 200, 200]), [fx('satin', { dx: 6, dy: 6, blur: 4, opacity: 1, invert: false })], 1);
    expect(px(s, 10, 10)[3]).toBe(0);
    let changed = 0;
    for (let y = 20; y < 40; y++) for (let x = 20; x < 40; x++) if (lum(px(s, x, y)) !== 600) changed++;
    expect(changed).toBeGreaterThan(50);
    const off = applyLayerStyles(square(), [{ ...fx('colorOverlay', { color: red }), enabled: false }], 1);
    expect(px(off, 30, 30)).toEqual([128, 128, 128, 255]);
    const empty: PixelBuffer = { width: 8, height: 8, channels: 4, data: new Uint8ClampedArray(256) };
    expect(applyLayerStyles(empty, [fx('layerStroke')], 1).data.every((v) => v === 0)).toBe(true);
  });

  it('styles stack in a fixed order (overlay under stroke) and combine with a drop shadow from the same chain', () => {
    const out = applyEffectChain(square(), [fx('layerStroke', { size: 2, color: red }), fx('colorOverlay', { color: { r: 0, g: 0, b: 255, a: 1 } }), fx('dropShadow', { dx: 6, dy: 6, blur: 0, opacity: 1 })], 1);
    expect(px(out, 30, 30)).toEqual([0, 0, 255, 255]); // overlay on the content
    expect(px(out, 19, 30)).toEqual([255, 0, 0, 255]); // stroke outside it
    expect(px(out, 44, 44)[3]).toBeGreaterThan(200); // shadow, beneath, offset
  });

  it('schema accepts every default style and rejects bad values; v3 files migrate to v4 unchanged', () => {
    const node = createShape({ kind: 'rect', x: 0, y: 0, width: 10, height: 10, radius: 0 });
    for (const t of ['innerShadow', 'innerGlow', 'bevel', 'layerStroke', 'colorOverlay', 'gradientOverlay', 'satin'] as const) expect(checkNodeSchema({ ...node, effects: [fx(t)] }), t).toEqual([]);
    expect(checkNodeSchema({ ...node, effects: [fx('layerStroke', { size: 1e9 })] }).length).toBeGreaterThan(0);
    expect(checkNodeSchema({ ...node, effects: [fx('bevel', { style: 'twist' as never })] }).length).toBeGreaterThan(0);
    expect(checkNodeSchema({ ...node, effects: [fx('gradientOverlay', { stops: [] })] }).length).toBeGreaterThan(0);
    expect(checkNodeSchema({ ...node, effects: [fx('innerGlow', { opacity: 2 })] }).length).toBeGreaterThan(0);
    const v3 = { ...createDocument({ width: 10, height: 10 }), formatVersion: 3 } as Record<string, unknown>;
    const m = migrate(v3, 3);
    expect(m.applied[0]).toBe(3); // v3 → v4 is the identity; later steps follow
    expect(m.applied).toEqual(Array.from({ length: FORMAT_VERSION - 3 }, (_, i) => i + 3));
    expect(m.doc.formatVersion).toBe(FORMAT_VERSION);
  });
});

describe('fill opacity (format v4)', () => {
  it('fades the content but not the stroke, overlays or drop shadow', () => {
    const out = applyEffectChain(square(), [fx('layerStroke', { size: 3, position: 'outside', color: red }), fx('dropShadow', { dx: 8, dy: 8, blur: 0, opacity: 1 })], 1, 0);
    expect(px(out, 23, 23)[3]).toBe(0); // content gone (this corner is outside the 8-px-offset shadow)
    expect(px(out, 18, 30)).toEqual([255, 0, 0, 255]); // stroke intact
    expect(px(out, 45, 45)[3]).toBeGreaterThan(200); // shadow intact (from the shape, not the faded fill)
    const half = applyEffectChain(square(), [], 1, 0.5);
    expect(px(half, 30, 30)).toEqual([128, 128, 128, 128]);
    const overlay = applyEffectChain(square(), [fx('colorOverlay', { color: { r: 0, g: 0, b: 255, a: 1 }, opacity: 1 })], 1, 0);
    expect(px(overlay, 30, 30)).toEqual([0, 0, 255, 255]); // the overlay keeps its strength at fill 0
  });

  it('exports fold fill opacity into opacity when the object has no effects', async () => {
    const { foldFillOpacity } = await import('../../src/engine/render/expand');
    const { insertNode } = await import('../../src/core/document/tree');
    const a = { ...createShape({ kind: 'rect', x: 0, y: 0, width: 5, height: 5, radius: 0 }), opacity: 0.8, fillOpacity: 0.5 };
    const b = { ...createShape({ kind: 'rect', x: 0, y: 0, width: 5, height: 5, radius: 0 }), fillOpacity: 0.5, effects: [fx('layerStroke')] };
    const d = foldFillOpacity(insertNode(insertNode(createDocument({ width: 10, height: 10 }), a), b));
    expect(d.nodes[a.id].opacity).toBeCloseTo(0.4);
    expect(d.nodes[a.id].fillOpacity).toBe(1);
    expect(d.nodes[b.id].fillOpacity).toBe(0.5); // kept: styles must not fade with it
    expect(checkNodeSchema({ ...a, fillOpacity: 1.5 }).length).toBeGreaterThan(0);
    expect(checkNodeSchema({ ...createShape({ kind: 'rect', x: 0, y: 0, width: 1, height: 1, radius: 0 }) })).toEqual([]);
  });
});
