// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { EditorEngine } from '../../src/app/engine';
import { RenderResources } from '../../src/engine/render/resources';
import { monoMeasurer } from '../../src/engine/text/layout';
import { createDocument, createRaster } from '../../src/core/document/factory';
import { insertNode } from '../../src/core/document/tree';
import { Surface } from '../../src/engine/raster/surface';
import { distortRaster, isValidQuad, rasterWorldCorners } from '../../src/app/ops/distort';
import { homographyFromPoints, applyHomography } from '../../src/engine/raster/warp';
import { apply, invert } from '../../src/core/geometry/matrix';
import { worldMatrix } from '../../src/core/document/tree';
import type { RasterNode } from '../../src/core/document/types';

/** 64×64 layer at (50, 40): R encodes x, G encodes y (smooth, so bilinear sampling is predictable). */
function setup(withMask = false) {
  const W = 64, H = 64;
  const res = new RenderResources(monoMeasurer);
  const surf = new Surface(W, H);
  const data = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) data.set([x * 4, y * 4, 128, 255], (y * W + x) * 4);
  surf.fromBuffer({ width: W, height: H, channels: 4, data });
  res.rasters.set('r1', surf);
  let doc = createDocument({ width: 400, height: 300 });
  doc = { ...doc, rasters: { r1: { id: 'r1', width: W, height: H, channels: 4 } } };
  const node = createRaster('r1', W, H, { name: 'Layer', transform: [1, 0, 0, 1, 50, 40] });
  if (withMask) {
    const m = new Surface(W, H, 1, 255);
    const md = new Uint8ClampedArray(W * H);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) md[y * W + x] = x < 32 ? 255 : 0; // left half visible
    m.fromBuffer({ width: W, height: H, channels: 1, data: md });
    res.rasters.set('m1', m);
    doc = { ...doc, rasters: { ...doc.rasters, m1: { id: 'm1', width: W, height: H, channels: 1 } } };
    node.mask = { rasterId: 'm1', x: 0, y: 0, width: W, height: H, enabled: true, inverted: false, outside: 0 };
  }
  doc = insertNode(doc, node);
  const e = new EditorEngine();
  const s = e.openDocument(doc, res);
  return { e, s, id: node.id };
}

/** Pixel of a raster node at a world point (nearest). */
function pixelAt(s: ReturnType<typeof setup>['s'], id: string, wx: number, wy: number, mask = false): number[] {
  const n = s.doc.nodes[id] as RasterNode;
  const inv = invert(worldMatrix(s.doc, id))!;
  const p = apply(inv, { x: wx, y: wy });
  if (mask) {
    const m = n.mask!;
    return s.res.rasters.get(m.rasterId)!.getPixel(Math.floor(p.x - m.x), Math.floor(p.y - m.y));
  }
  return s.res.rasters.get(n.rasterId)!.getPixel(Math.floor(p.x), Math.floor(p.y));
}

describe('distort / perspective (RAS-18)', () => {
  it('unchanged corners keep every pixel', () => {
    const { e, s, id } = setup();
    const before = s.res.rasters.get('r1')!.toBuffer().data.slice();
    distortRaster(e, id, rasterWorldCorners(s, id)!);
    const n = s.doc.nodes[id] as RasterNode;
    expect([n.width, n.height, n.transform[4], n.transform[5]]).toEqual([64, 64, 50, 40]);
    expect(Array.from(s.res.rasters.get(n.rasterId)!.toBuffer().data)).toEqual(Array.from(before));
  });

  it('maps every source point through the projective transform (perspective trapezoid)', () => {
    const { e, s, id } = setup();
    const dst = [{ x: 80, y: 40 }, { x: 150, y: 40 }, { x: 200, y: 160 }, { x: 30, y: 160 }];
    distortRaster(e, id, dst);
    const n = s.doc.nodes[id] as RasterNode;
    // the new layer covers the bounding box of the quad
    expect([n.transform[4], n.transform[5], n.width, n.height]).toEqual([30, 40, 170, 120]);
    const Hm = homographyFromPoints([{ x: 0, y: 0 }, { x: 64, y: 0 }, { x: 64, y: 64 }, { x: 0, y: 64 }], dst)!;
    for (const [u, v] of [[10.5, 10.5], [32.5, 32.5], [50.5, 20.5], [20.5, 55.5], [60.5, 60.5]]) {
      const w = applyHomography(Hm, { x: u, y: v });
      const px = pixelAt(s, id, w.x, w.y);
      // R = 4·x, G = 4·y of the source point (±1 source pixel of sampling slack)
      expect(Math.abs(px[0] - u * 4)).toBeLessThanOrEqual(8);
      expect(Math.abs(px[1] - v * 4)).toBeLessThanOrEqual(8);
      expect(px[3]).toBe(255);
    }
    // outside the quad, inside the bounding box: transparent
    expect(pixelAt(s, id, 35, 45)[3]).toBe(0);
    expect(pixelAt(s, id, 195, 45)[3]).toBe(0);
  });

  it('warps the layer mask with the same transform and is one undo step', () => {
    const { e, s, id } = setup(true);
    const dst = [{ x: 50, y: 40 }, { x: 178, y: 40 }, { x: 178, y: 104 }, { x: 50, y: 104 }]; // 2× horizontal stretch
    const past = s.history.entries().past.length;
    distortRaster(e, id, dst);
    expect(s.history.entries().past.length).toBe(past + 1);
    // left half of the source (x < 32) is now x < 50 + 64 in world
    expect(pixelAt(s, id, 60, 70, true)[0]).toBe(255);
    expect(pixelAt(s, id, 170, 70, true)[0]).toBe(0);
    const n = s.doc.nodes[id] as RasterNode;
    expect(n.mask!.width).toBe(128);
    s.undo();
    const back = s.doc.nodes[id] as RasterNode;
    expect([back.rasterId, back.width, back.mask!.rasterId]).toEqual(['r1', 64, 'm1']);
  });

  it('rejects folded or degenerate quads and non-pixel layers', () => {
    expect(isValidQuad([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }])).toBe(true);
    expect(isValidQuad([{ x: 0, y: 0 }, { x: 10, y: 10 }, { x: 10, y: 0 }, { x: 0, y: 10 }])).toBe(false); // bow-tie
    expect(isValidQuad([{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 10, y: 0 }, { x: 0, y: 10 }])).toBe(false); // collinear
    const { e, id } = setup();
    expect(() => distortRaster(e, id, [{ x: 0, y: 0 }, { x: 10, y: 10 }, { x: 10, y: 0 }, { x: 0, y: 10 }])).toThrow(/distortInvalidQuad/);
  });
});

import { meshWarpRaster, rasterWorldGrid } from '../../src/app/ops/distort';

describe('mesh warp (FLT-06)', () => {
  it('an unmoved grid keeps every pixel', () => {
    const { e, s, id } = setup();
    const before = s.res.rasters.get('r1')!.toBuffer().data.slice();
    meshWarpRaster(e, id, rasterWorldGrid(s, id, 3, 3)!, 3, 3);
    const n = s.doc.nodes[id] as RasterNode;
    expect([n.width, n.height, n.transform[4], n.transform[5]]).toEqual([64, 64, 50, 40]);
    expect(Array.from(s.res.rasters.get(n.rasterId)!.toBuffer().data)).toEqual(Array.from(before));
  });

  it('moving the centre point bends the image piecewise-linearly; edges stay put', () => {
    const { e, s, id } = setup();
    const g = rasterWorldGrid(s, id, 2, 2)!; // 3×3 points; centre is index 4 at world (82, 72)
    expect(g[4]).toEqual({ x: 82, y: 72 });
    g[4] = { x: 100, y: 72 }; // push the centre 18 px right
    meshWarpRaster(e, id, g, 2, 2);
    const n = s.doc.nodes[id] as RasterNode;
    expect([n.transform[4], n.transform[5], n.width, n.height]).toEqual([50, 40, 64, 64]);
    // the source centre (32, 32) — R = 128 — now sits at world x ≈ 100
    expect(Math.abs(pixelAt(s, id, 100, 72)[0] - 128)).toBeLessThanOrEqual(8);
    // halfway between the left edge (x 50) and the moved centre (x 100), the source x is 16 → R ≈ 64
    expect(Math.abs(pixelAt(s, id, 75, 72)[0] - 64)).toBeLessThanOrEqual(8);
    // corners do not move
    expect(Math.abs(pixelAt(s, id, 50.5, 40.5)[0] - 0)).toBeLessThanOrEqual(4);
    expect(Math.abs(pixelAt(s, id, 113.5, 103.5)[0] - 252)).toBeLessThanOrEqual(4);
    s.undo();
    expect((s.doc.nodes[id] as RasterNode).rasterId).toBe('r1');
  });

  it('the layer mask follows the mesh', () => {
    const { e, s, id } = setup(true);
    const g = rasterWorldGrid(s, id, 2, 2)!;
    for (const k of [1, 4, 7]) g[k] = { x: g[k].x + 20, y: g[k].y }; // move the middle column right by 20
    meshWarpRaster(e, id, g, 2, 2);
    // mask edge (source x = 32, the middle column) is now at world x ≈ 102
    expect(pixelAt(s, id, 98, 72, true)[0]).toBe(255);
    expect(pixelAt(s, id, 106, 72, true)[0]).toBe(0);
  });
});
