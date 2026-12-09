import { test, expect } from '@playwright/test';
import { freshApp, newDocument, sample, engineEval } from './helpers';
import { compositePixel, type RGB } from '../../src/engine/compositing/blend';
import { BLEND_MODES } from '../../src/core/document/types';

/**
 * Rendering consistency (§39, §47): the Canvas compositor used for the
 * viewport and raster export must match the W3C reference math for every
 * blend mode, including partial alpha. Tolerance: ±3 of 255 (8-bit rounding).
 */
const cb: [number, number, number] = [200, 120, 40];
const cs: [number, number, number] = [60, 160, 220];

test('all 27 blend modes match the reference formulas (opaque and 50 % source)', async ({ page }) => {
  await freshApp(page);
  await newDocument(page, 120, 60, 'Blend');
  for (const alpha of [1, 0.5]) {
    for (const mode of BLEND_MODES) {
      await engineEval(page, `(e) => {
        const s = e.active();
        s.execute('setup', (d) => {
          const root = d.nodes[d.rootId];
          const mk = (id, color, blendMode, opacity) => ({ id, type: 'path', name: id, parent: d.rootId, transform: [1,0,0,1,0,0], visible: true, locked: false, opacity, blendMode, clipped: false, mask: null, vectorMask: null, effects: [], rev: 0, shape: null,
            geometry: { fillRule: 'nonzero', subpaths: [{ closed: true, points: [[0,0],[120,0],[120,60],[0,60]].map(([x,y]) => ({ x, y, inX: x, inY: y, outX: x, outY: y, kind: 'corner' })) }] },
            fills: [{ id: id + 'f', paint: { type: 'solid', color }, opacity: 1, enabled: true }], strokes: [] });
          const nodes = { ...d.nodes };
          for (const c of root.children) delete nodes[c];
          nodes.bg = mk('bg', { r: ${cb[0]}, g: ${cb[1]}, b: ${cb[2]}, a: 1 }, 'normal', 1);
          nodes.fg = mk('fg', { r: ${cs[0]}, g: ${cs[1]}, b: ${cs[2]}, a: 1 }, '${mode}', ${alpha});
          nodes[d.rootId] = { ...root, children: ['bg', 'fg'], rev: root.rev + 1 };
          return { ...d, nodes };
        });
      }`);
      if (mode === 'dissolve' && alpha < 1) {
        // dissolve: each pixel is either the source or the backdrop; the share of source pixels ≈ the opacity
        const shares = await page.evaluate(() => { const f = (window as unknown as { __formative: { sample(x: number, y: number): number[] } }).__formative; let n = 0, src = 0; for (let y = 5; y < 55; y += 2) for (let x = 5; x < 115; x += 2) { const p = f.sample(x, y); n++; if (Math.abs(p[0] - 60) < 4 && Math.abs(p[2] - 220) < 4) src++; else if (!(Math.abs(p[0] - 200) < 4 && Math.abs(p[2] - 40) < 4)) return -1; } return src / n; });
        expect(shares, 'dissolve shows only source or backdrop pixels').toBeGreaterThan(0.4);
        expect(shares).toBeLessThan(0.6);
        continue;
      }
      const got = await sample(page, 60, 30);
      const r = compositePixel(mode, cb.map((v) => v / 255) as RGB, 1, cs.map((v) => v / 255) as RGB, alpha);
      const want = r.c.map((v) => Math.round(v * 255));
      for (let i = 0; i < 3; i++) expect(Math.abs(got[i] - want[i]), `${mode} α=${alpha} channel ${i}: got ${got.slice(0, 3)} want ${want}`).toBeLessThanOrEqual(3);
    }
  }
});

test('gradient interpolation and transparent edges (no dark fringes) in export', async ({ page }) => {
  await freshApp(page);
  await newDocument(page, 100, 20, 'Grad');
  await engineEval(page, `(e) => {
    const s = e.active();
    s.execute('setup', (d) => {
      const root = d.nodes[d.rootId];
      const n = { id: 'g', type: 'path', name: 'g', parent: d.rootId, transform: [1,0,0,1,0,0], visible: true, locked: false, opacity: 1, blendMode: 'normal', clipped: false, mask: null, vectorMask: null, effects: [], rev: 0, shape: null,
        geometry: { fillRule: 'nonzero', subpaths: [{ closed: true, points: [[0,0],[100,0],[100,20],[0,20]].map(([x,y]) => ({ x, y, inX: x, inY: y, outX: x, outY: y, kind: 'corner' })) }] },
        fills: [{ id: 'gf', paint: { type: 'linear', x1: 0, y1: 0, x2: 100, y2: 0, stops: [{ offset: 0, color: { r: 0, g: 0, b: 0, a: 1 } }, { offset: 1, color: { r: 255, g: 255, b: 255, a: 1 } }] }, opacity: 1, enabled: true }], strokes: [] };
      return { ...d, artboards: d.artboards.map(a => ({ ...a, background: null })), nodes: { ...d.nodes, g: n, [d.rootId]: { ...root, children: ['g'], rev: root.rev + 1 } } };
    });
  }`);
  const mid = await sample(page, 50, 10);
  expect(Math.abs(mid[0] - 128)).toBeLessThanOrEqual(4);
  const left = await sample(page, 1, 10);
  const right = await sample(page, 98, 10);
  expect(left[0]).toBeLessThan(right[0]);
  // white circle with soft anti-aliased edge over transparency: edge pixels stay white (straight alpha)
  await engineEval(page, `(e) => {
    const s = e.active();
    s.execute('setup2', (d) => {
      const root = d.nodes[d.rootId];
      const K = 0.5522847498307936, r = 7.3, cx = 50.4, cy = 10.2;
      const pts = [[cx + r, cy, 0, K], [cx, cy + r, -K, 0], [cx - r, cy, 0, -K], [cx, cy - r, K, 0]].map(([x, y, dx, dy]) => ({ x, y, inX: x - dx * r, inY: y - dy * r, outX: x + dx * r, outY: y + dy * r, kind: 'symmetric' }));
      const n = { ...d.nodes.g, id: 'c', name: 'c', geometry: { fillRule: 'nonzero', subpaths: [{ closed: true, points: pts }] }, fills: [{ id: 'cf', paint: { type: 'solid', color: { r: 255, g: 255, b: 255, a: 1 } }, opacity: 1, enabled: true }] };
      const nodes = { ...d.nodes, c: n, [d.rootId]: { ...root, children: ['c'], rev: root.rev + 1 } };
      delete nodes.g;
      return { ...d, nodes };
    });
  }`);
  const edge = await sample(page, 57, 10);
  expect(edge[3]).toBeGreaterThan(0);
  expect(edge[3]).toBeLessThan(255);
  expect(edge[0]).toBeGreaterThanOrEqual(250);
  const outside = await sample(page, 80, 10);
  expect(outside[3]).toBe(0);
});
