import { describe, expect, it } from 'vitest';
import { Surface } from '../../src/engine/raster/surface';
import { StrokeSession, defaultBrush, dabAlpha, fillSurface, clearSurface, gradientFill } from '../../src/engine/raster/brush';

const red = { r: 255, g: 0, b: 0, a: 1 };

describe('brush engine', () => {
  it('dab profile: hard brush is opaque inside, soft brush falls off', () => {
    expect(dabAlpha(0, 10, 1)).toBe(1);
    expect(dabAlpha(9, 10, 1)).toBe(1);
    expect(dabAlpha(10, 10, 1)).toBe(0);
    expect(dabAlpha(5, 10, 0)).toBeGreaterThan(0);
    expect(dabAlpha(5, 10, 0)).toBeLessThan(1);
  });

  it('a stroke paints along the path and is one undo patch', () => {
    const s = new Surface(300, 100);
    const st = new StrokeSession(s, { ...defaultBrush(red), size: 10, hardness: 1, smoothing: 0 }, { mode: 'paint' });
    for (let x = 10; x <= 290; x += 7) st.addPoint({ x, y: 50, pressure: 1 });
    const patch = st.end()!;
    expect(s.getPixel(150, 50)).toEqual([255, 0, 0, 255]);
    expect(s.getPixel(150, 80)[3]).toBe(0);
    // evenly spaced dabs
    expect(st.dabs.length).toBeGreaterThan(150);
    patch.undo();
    expect(s.allocatedTiles).toBe(0);
    patch.redo();
    expect(s.getPixel(100, 50)).toEqual([255, 0, 0, 255]);
  });

  it('opacity caps the whole stroke even where it overlaps itself', () => {
    const s = new Surface(100, 100);
    const st = new StrokeSession(s, { ...defaultBrush(red), size: 20, hardness: 1, opacity: 0.5, flow: 1, smoothing: 0 }, { mode: 'paint' });
    for (let i = 0; i < 20; i++) st.addPoint({ x: 50 + (i % 2) * 2, y: 50, pressure: 1 });
    st.end();
    expect(s.getPixel(50, 50)[3]).toBeLessThanOrEqual(128);
    expect(s.getPixel(50, 50)[3]).toBeGreaterThanOrEqual(126);
  });

  it('flow builds up toward the opacity cap', () => {
    const s = new Surface(100, 100);
    const st = new StrokeSession(s, { ...defaultBrush(red), size: 20, hardness: 1, opacity: 1, flow: 0.2, spacing: 0.05, smoothing: 0 }, { mode: 'paint' });
    st.addPoint({ x: 50, y: 50, pressure: 1 });
    const a1 = s.getPixel(50, 50)[3];
    for (let i = 1; i <= 6; i++) st.addPoint({ x: 50 + i, y: 50, pressure: 1 });
    st.end();
    expect(s.getPixel(52, 50)[3]).toBeGreaterThan(a1);
  });

  it('resamples the same pressure ramp identically across sparse and dense pointer events', () => {
    const paint = (step: number) => {
      const surface = new Surface(160, 64);
      const settings = { ...defaultBrush(red), size: 40, spacing: 0.5, smoothing: 0 };
      const stroke = new StrokeSession(surface, settings, { mode: 'paint' });
      for (let x = 0; x <= 120; x += step) {
        stroke.addPoint({ x: 20 + x, y: 32, pressure: 1 - 0.875 * x / 120 });
      }
      stroke.end();
      return { dabs: stroke.dabs, pixels: surface.toBuffer().data };
    };
    const sparse = paint(120);
    const dense = paint(2);
    expect(dense.dabs).toHaveLength(sparse.dabs.length);
    dense.dabs.forEach((dab, i) => {
      expect(dab.x).toBeCloseTo(sparse.dabs[i].x, 8);
      expect(dab.r).toBeCloseTo(sparse.dabs[i].r, 8);
    });
    expect(dense.pixels).toEqual(sparse.pixels);
  });

  it('pressure changes dab size', () => {
    const s = new Surface(200, 100);
    const st = new StrokeSession(s, { ...defaultBrush(red), size: 40, smoothing: 0, pressureSize: true }, { mode: 'paint' });
    st.addPoint({ x: 20, y: 50, pressure: 0.1 });
    st.addPoint({ x: 180, y: 50, pressure: 1 });
    st.end();
    const radii = st.dabs.map((d) => d.r);
    expect(radii[radii.length - 1]).toBeGreaterThan(radii[0] * 3);
  });

  it('eraser removes alpha; lock alpha preserves it; selection limits paint', () => {
    const s = new Surface(100, 100);
    fillSurface(s, { r: 0, g: 0, b: 255, a: 1 });
    const er = new StrokeSession(s, { ...defaultBrush(), size: 20, hardness: 1, smoothing: 0 }, { mode: 'erase' });
    er.addPoint({ x: 50, y: 50, pressure: 1 });
    er.end();
    expect(s.getPixel(50, 50)[3]).toBe(0);
    const la = new StrokeSession(s, { ...defaultBrush(red), size: 60, hardness: 1, smoothing: 0 }, { mode: 'paint', lockAlpha: true });
    la.addPoint({ x: 50, y: 50, pressure: 1 });
    la.end();
    expect(s.getPixel(50, 50)[3]).toBe(0);
    expect(s.getPixel(30, 50)).toEqual([255, 0, 0, 255]);
    const s2 = new Surface(100, 100);
    const sel = new StrokeSession(s2, { ...defaultBrush(red), size: 80, hardness: 1, smoothing: 0 }, { mode: 'paint', selection: (x) => (x < 50 ? 1 : 0) });
    sel.addPoint({ x: 50, y: 50, pressure: 1 });
    sel.end();
    expect(s2.getPixel(40, 50)[3]).toBe(255);
    expect(s2.getPixel(60, 50)[3]).toBe(0);
  });

  it('mask strokes hide and reveal on a 1-channel surface', () => {
    const m = new Surface(100, 100, 1, 255);
    const hide = new StrokeSession(m, { ...defaultBrush(), size: 20, hardness: 1, smoothing: 0 }, { mode: 'mask', maskValue: 0 });
    hide.addPoint({ x: 50, y: 50, pressure: 1 });
    hide.end();
    expect(m.getPixel(50, 50)).toEqual([0]);
    expect(m.getPixel(10, 10)).toEqual([255]);
    const reveal = new StrokeSession(m, { ...defaultBrush(), size: 20, hardness: 1, smoothing: 0 }, { mode: 'mask', maskValue: 255 });
    reveal.addPoint({ x: 50, y: 50, pressure: 1 });
    reveal.end();
    expect(m.getPixel(50, 50)).toEqual([255]);
  });

  it('clone stamp copies from the source offset (pre-stroke pixels)', () => {
    const s = new Surface(200, 100);
    fillSurface(s, { r: 0, g: 255, b: 0, a: 1 }, (x) => (x < 50 ? 1 : 0));
    const cl = new StrokeSession(s, { ...defaultBrush(), size: 20, hardness: 1, smoothing: 0 }, { mode: 'clone', cloneOffset: { dx: -125, dy: 0 } });
    cl.addPoint({ x: 150, y: 50, pressure: 1 });
    cl.end();
    expect(s.getPixel(150, 50)).toEqual([0, 255, 0, 255]);
    expect(s.getPixel(100, 50)[3]).toBe(0);
  });

  it('healing matches target colour context', () => {
    const s = new Surface(200, 100);
    fillSurface(s, { r: 200, g: 200, b: 200, a: 1 }, (x) => (x >= 100 ? 1 : 0));
    fillSurface(s, { r: 100, g: 100, b: 100, a: 1 }, (x) => (x < 100 ? 1 : 0));
    const h = new StrokeSession(s, { ...defaultBrush(), size: 10, hardness: 1, smoothing: 0 }, { mode: 'heal', cloneOffset: { dx: -100, dy: 0 } });
    h.addPoint({ x: 150, y: 50, pressure: 1 });
    h.end();
    expect(Math.abs(s.getPixel(150, 50)[0] - 200)).toBeLessThan(10);
  });

  it('dodge lightens, burn darkens, sponge desaturates', () => {
    const mk = () => {
      const s = new Surface(50, 50);
      fillSurface(s, { r: 120, g: 60, b: 30, a: 1 });
      return s;
    };
    const d = mk();
    const ds = new StrokeSession(d, { ...defaultBrush(), size: 30, hardness: 1, smoothing: 0 }, { mode: 'dodge', exposure: 0.5 });
    ds.addPoint({ x: 25, y: 25, pressure: 1 });
    ds.end();
    expect(d.getPixel(25, 25)[0]).toBeGreaterThan(120);
    const b = mk();
    const bs = new StrokeSession(b, { ...defaultBrush(), size: 30, hardness: 1, smoothing: 0 }, { mode: 'burn', exposure: 0.5 });
    bs.addPoint({ x: 25, y: 25, pressure: 1 });
    bs.end();
    expect(b.getPixel(25, 25)[0]).toBeLessThan(120);
    const sp = mk();
    const ss = new StrokeSession(sp, { ...defaultBrush(), size: 30, hardness: 1, smoothing: 0 }, { mode: 'sponge', exposure: 1, spongeSaturate: false });
    ss.addPoint({ x: 25, y: 25, pressure: 1 });
    ss.end();
    const p = sp.getPixel(25, 25);
    expect(Math.abs(p[0] - p[2])).toBeLessThan(3);
  });

  it('cancel restores the surface', () => {
    const s = new Surface(100, 100);
    const st = new StrokeSession(s, { ...defaultBrush(red), size: 30, smoothing: 0 }, { mode: 'paint' });
    st.addPoint({ x: 50, y: 50, pressure: 1 });
    st.cancel();
    expect(s.allocatedTiles).toBe(0);
  });

  it('clear and gradient fill', () => {
    const s = new Surface(100, 10);
    fillSurface(s, red);
    clearSurface(s, (x) => (x < 50 ? 1 : 0));
    expect(s.getPixel(10, 5)[3]).toBe(0);
    expect(s.getPixel(60, 5)[3]).toBe(255);
    const g = new Surface(100, 10);
    gradientFill(g, [{ offset: 0, color: { r: 0, g: 0, b: 0, a: 1 } }, { offset: 1, color: { r: 255, g: 255, b: 255, a: 1 } }], 'linear', { x: 0, y: 0 }, { x: 100, y: 0 });
    expect(g.getPixel(10, 5)[0]).toBeLessThan(g.getPixel(90, 5)[0]);
  });
});
