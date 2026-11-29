import { test } from '@playwright/test';
import { writeFileSync, mkdirSync } from 'node:fs';
import { freshApp, newDocument, engineEval } from '../e2e/helpers';

/**
 * The same key measurements under Chrome DevTools CPU throttling (4× and 6×
 * slower), as a stand-in for low-end laptops and tablets until the app is
 * measured on real devices (§57, §87). Throttling slows JavaScript and
 * rendering on the main thread; it does not emulate a slower GPU or less RAM.
 */
test.skip(({ browserName }) => browserName !== 'chromium', 'CPU throttling is a Chrome DevTools Protocol feature');

const median = (xs: number[]) => xs.slice().sort((a, b) => a - b)[Math.floor(xs.length / 2)];

const ADD_VECTORS = (n: number) => `(e) => {
  const s = e.active();
  s.execute('bench', (d) => {
    const root = d.nodes[d.rootId];
    const nodes = { ...d.nodes };
    const kids = [];
    for (let i = 0; i < ${n}; i++) {
      const id = 'b' + i, x = (i * 37) % 1900, y = Math.floor(i / 50) * 30 + (i % 7) * 20;
      const k = 0.5523 * 12;
      const pts = [[x + 12, y, 0, k], [x, y + 12, -k, 0], [x - 12, y, 0, -k], [x, y - 12, k, 0]].map(([px, py, dx, dy]) => ({ x: px, y: py, inX: px - dx, inY: py - dy, outX: px + dx, outY: py + dy, kind: 'symmetric' }));
      nodes[id] = { id, type: 'path', name: id, parent: d.rootId, transform: [1,0,0,1,0,0], visible: true, locked: false, opacity: 1, blendMode: 'normal', clipped: false, mask: null, vectorMask: null, effects: [], rev: 0, shape: null,
        geometry: { fillRule: 'nonzero', subpaths: [{ closed: true, points: pts }] }, fills: [{ id: id + 'f', paint: { type: 'solid', color: { r: i % 255, g: 120, b: 200, a: 1 } }, opacity: 1, enabled: true }], strokes: [{ id: id + 's', paint: { type: 'solid', color: { r: 0, g: 0, b: 0, a: 1 } }, width: 2, cap: 'butt', join: 'miter', miterLimit: 10, dash: [], dashOffset: 0, align: 'center', opacity: 1, enabled: true, widthProfile: null }] };
      kids.push(id);
    }
    nodes[d.rootId] = { ...root, children: kids, rev: root.rev + 1 };
    for (const c of root.children) if (!kids.includes(c)) delete nodes[c];
    return { ...d, nodes };
  });
  e.fitToScreen();
}`;

const results: Record<string, Record<string, number>> = {};

for (const rate of [1, 4, 6]) {
  test(`CPU ${rate}× slower`, async ({ page }) => {
    const cdp = await page.context().newCDPSession(page);
    await freshApp(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate });
    const r: Record<string, number> = {};
    const t0 = Date.now();
    await page.reload();
    await page.getByTestId('home').waitFor();
    r.appLoadMs = Date.now() - t0;
    await newDocument(page, 2000, 1500, 'Throttled');
    const renders = () => engineEval<number[]>(page, `(e) => Array.from({ length: 5 }, () => window.__formative.renderTime())`).then(median);
    r.emptyRenderMs = await renders();
    for (const n of [100, 1000]) {
      await engineEval(page, ADD_VECTORS(n));
      r[`render${n}VectorsMs`] = await renders();
    }
    // nudging 1000 selected objects with the arrow key (Selection tool) = one transaction + one render
    await engineEval(page, `(e) => { e.setTool('select'); e.select(e.active().doc.nodes[e.active().doc.rootId].children); }`);
    r.nudge1000Ms = await engineEval<number>(page, `(e) => {
      const s = e.active(), first = s.doc.nodes[s.doc.rootId].children[0], x0 = s.doc.nodes[first].transform[4];
      const t = performance.now();
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', code: 'ArrowRight', bubbles: true }));
      window.__formative.renderTime();
      const dt = performance.now() - t;
      if (s.doc.nodes[first].transform[4] !== x0 + 1) throw new Error('nudge did not move the selection');
      return dt;
    }`);
    r.save1000VectorsMs = await engineEval<number>(page, `async (e) => { const t = performance.now(); await window.__formative.persistence.save(e.active()); return performance.now() - t; }`);
    results[`${rate}x`] = Object.fromEntries(Object.entries(r).map(([k, v]) => [k, Math.round(v * 10) / 10]));
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
    mkdirSync('test-results', { recursive: true });
    writeFileSync('test-results/perf-throttled.json', JSON.stringify(results, null, 2));
    console.log(rate + 'x', JSON.stringify(results[`${rate}x`]));
  });
}
