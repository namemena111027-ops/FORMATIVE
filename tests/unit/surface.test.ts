import { describe, expect, it } from 'vitest';
import { Surface, TileRecorder, TILE } from '../../src/engine/raster/surface';
import { decodeSurface, encodeSurface } from '../../src/core/serialization/rasterCodec';

describe('tiled surface', () => {
  it('is sparse until written', () => {
    const s = new Surface(1000, 700);
    expect(s.allocatedTiles).toBe(0);
    s.writeRect(300, 300, 2, 2, new Uint8ClampedArray(16).fill(200));
    expect(s.allocatedTiles).toBe(1);
    expect(s.getPixel(301, 301)).toEqual([200, 200, 200, 200]);
    expect(s.getPixel(0, 0)).toEqual([0, 0, 0, 0]);
  });

  it('read/write rects across tile boundaries', () => {
    const s = new Surface(600, 600);
    const w = 100, h = 80;
    const data = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < data.length; i++) data[i] = i % 251;
    s.writeRect(TILE - 50, TILE - 40, w, h, data);
    expect(s.allocatedTiles).toBe(4);
    expect(Array.from(s.readRect(TILE - 50, TILE - 40, w, h))).toEqual(Array.from(data));
  });

  it('recorder produces exact undo/redo patches', () => {
    const s = new Surface(512, 512);
    s.writeRect(0, 0, 10, 10, new Uint8ClampedArray(400).fill(50));
    const before = s.toBuffer().data.slice();
    const rec = new TileRecorder();
    s.record(rec);
    s.writeRect(5, 5, 300, 300, new Uint8ClampedArray(300 * 300 * 4).fill(255));
    s.record(null);
    const after = s.toBuffer().data.slice();
    const patch = rec.finish()!;
    expect(patch.bytes).toBeGreaterThan(0);
    patch.undo();
    expect(s.toBuffer().data).toEqual(before);
    patch.redo();
    expect(s.toBuffer().data).toEqual(after);
  });

  it('rollback restores and unallocated tiles stay null', () => {
    const s = new Surface(300, 300);
    const rec = new TileRecorder();
    s.record(rec);
    s.writeRect(280, 280, 10, 10, new Uint8ClampedArray(400).fill(9));
    rec.rollback();
    expect(s.tiles.every((t) => t === null)).toBe(true);
  });

  it('codec round-trips RGBA and mask surfaces', () => {
    const s = new Surface(700, 300, 4);
    s.writeRect(10, 10, 300, 20, new Uint8ClampedArray(300 * 20 * 4).fill(77));
    const r = decodeSurface(encodeSurface(s), { width: 700, height: 300, channels: 4 });
    expect(r.toBuffer().data).toEqual(s.toBuffer().data);
    const m = new Surface(100, 100, 1, 255);
    m.writeRect(0, 0, 10, 10, new Uint8ClampedArray(100));
    const r2 = decodeSurface(encodeSurface(m));
    expect(r2.getPixel(50, 50)).toEqual([255]);
    expect(r2.getPixel(5, 5)).toEqual([0]);
  });

  it('codec rejects truncated / foreign data', () => {
    const s = new Surface(10, 10);
    s.writeRect(0, 0, 1, 1, new Uint8ClampedArray(4).fill(1));
    const b = encodeSurface(s);
    expect(() => decodeSurface(b.slice(0, b.length - 10))).toThrow();
    expect(() => decodeSurface(new Uint8Array(40))).toThrow();
    expect(() => decodeSurface(b, { width: 11, height: 10, channels: 4 })).toThrow();
  });

  it('rejects invalid sizes', () => {
    expect(() => new Surface(0, 10)).toThrow();
    expect(() => new Surface(10.5, 10)).toThrow();
    expect(() => new Surface(20000, 20000)).toThrow();
  });
});
