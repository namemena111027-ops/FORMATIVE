import { test } from '@playwright/test';
import { writeFileSync, mkdirSync } from 'node:fs';
import os from 'node:os';
import { freshApp, newDocument, engineEval, dragWorld, tool } from '../e2e/helpers';

/**
 * Performance baselines (§25, §57). These are measurements, not pass/fail
 * gates: results are written to test-results/perf.json and summarised in
 * docs/performance.md together with the machine and browser used.
 */
const results: Record<string, number | string> = {};
const median = (xs: number[]) => xs.slice().sort((a, b) => a - b)[Math.floor(xs.length / 2)];

test('benchmarks', async ({ page, browserName, browser }) => {
  results.browser = `${browserName} ${browser.version()}`;
  results.cpu = `${os.cpus()[0]?.model ?? 'unknown'} × ${os.cpus().length}`;
  results.memoryGB = Math.round(os.totalmem() / 1e9);
  await freshApp(page);
  const t0 = Date.now();
  await page.reload();
  await page.getByTestId('home').waitFor();
  results.appLoadMs = Date.now() - t0;
  await newDocument(page, 4096, 4096, 'Perf');
  results.emptyRenderMs = median(await engineEval<number[]>(page, `(e) => Array.from({ length: 5 }, () => window.__formative.renderTime())`));
  for (const n of [100, 1000]) {
    await engineEval(page, `(e) => {
      const s = e.active();
      s.execute('bench', (d) => {
        const root = d.nodes[d.rootId];
        const nodes = { ...d.nodes };
        const kids = [];
        for (let i = 0; i < ${n}; i++) {
          const id = 'b' + i, x = (i * 37) % 3900, y = Math.floor(i / 100) * 40 + (i % 7) * 30;
          const k = 0.5523 * 20;
          const pts = [[x + 20, y, 0, k], [x, y + 20, -k, 0], [x - 20, y, 0, -k], [x, y - 20, k, 0]].map(([px, py, dx, dy]) => ({ x: px, y: py, inX: px - dx, inY: py - dy, outX: px + dx, outY: py + dy, kind: 'symmetric' }));
          nodes[id] = { id, type: 'path', name: id, parent: d.rootId, transform: [1,0,0,1,0,0], visible: true, locked: false, opacity: 1, blendMode: 'normal', clipped: false, mask: null, vectorMask: null, effects: [], rev: 0, shape: null,
            geometry: { fillRule: 'nonzero', subpaths: [{ closed: true, points: pts }] }, fills: [{ id: id + 'f', paint: { type: 'solid', color: { r: i % 255, g: 120, b: 200, a: 1 } }, opacity: 1, enabled: true }], strokes: [{ id: id + 's', paint: { type: 'solid', color: { r: 0, g: 0, b: 0, a: 1 } }, width: 2, cap: 'butt', join: 'miter', miterLimit: 10, dash: [], dashOffset: 0, align: 'center', opacity: 1, enabled: true, widthProfile: null }] };
          kids.push(id);
        }
        nodes[d.rootId] = { ...root, children: kids, rev: root.rev + 1 };
        for (const c of root.children) if (!kids.includes(c)) delete nodes[c];
        return { ...d, nodes };
      });
      e.fitToScreen();
    }`);
    results[`render${n}VectorsMs`] = median(await engineEval<number[]>(page, `(e) => Array.from({ length: 5 }, () => window.__formative.renderTime())`));
  }
  // complex Bézier path: 10 000 anchors
  results.complexPath10kRenderMs = median(await engineEval<number[]>(page, `(e) => {
    const s = e.active();
    s.execute('bench2', (d) => {
      const root = d.nodes[d.rootId];
      const pts = [];
      for (let i = 0; i < 10000; i++) { const a = i / 10000 * Math.PI * 2 * 50, r = 1500 + 400 * Math.sin(i / 7); const x = 2048 + Math.cos(a) * r * (i / 10000), y = 2048 + Math.sin(a) * r * (i / 10000); pts.push({ x, y, inX: x - 3, inY: y, outX: x + 3, outY: y, kind: 'smooth' }); }
      const n = { ...d.nodes[root.children[0]], id: 'big', name: 'big', geometry: { fillRule: 'nonzero', subpaths: [{ closed: false, points: pts }] }, fills: [] };
      return { ...d, nodes: { [d.rootId]: { ...root, children: ['big'], rev: root.rev + 1 }, big: n } };
    });
    return Array.from({ length: 5 }, () => window.__formative.renderTime());
  }`));
  // 4096² pixel layer: brush stroke latency and save time
  await engineEval(page, `(e) => { const s = e.active(); s.execute('clear', (d) => ({ ...d, nodes: { [d.rootId]: { ...d.nodes[d.rootId], children: [] } } })); window.__formative.run('layer.newPixel'); e.fitToScreen(); }`);
  await tool(page, 'brush');
  await engineEval(page, `(e) => e.setOptions((o) => ({ brush: { ...o.brush, size: 120 } }))`);
  const s0 = Date.now();
  await dragWorld(page, 200, 2048, 3900, 2048, 60);
  results.brushStroke4096_60eventsMs = Date.now() - s0;
  results.brushRender4096Ms = median(await engineEval<number[]>(page, `(e) => Array.from({ length: 5 }, () => window.__formative.renderTime())`));
  results.save4096Ms = await engineEval<number>(page, `async (e) => { const t = performance.now(); await window.__formative.persistence.save(e.active()); return performance.now() - t; }`);
  results.renderFull4096x4096Ms = await engineEval<number>(page, `(e) => { e.setZoom(1); e.active().viewport = { zoom: 1, panX: 0, panY: 0, rotation: 0 }; return window.__formative.renderTime(4096, 4096); }`);
  results.note = 'brushStroke includes Playwright mouse-event dispatch (60 round-trips); in-memory brush cost is in engine.perf.test.ts';
  results.historyMB = await engineEval<number>(page, `(e) => Math.round(e.active().history.totalBytes / 1048576)`);
  results.jsHeapMB = await page.evaluate(() => Math.round(((performance as unknown as { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize ?? 0) / 1048576));
  mkdirSync('test-results', { recursive: true });
  writeFileSync('test-results/perf.json', JSON.stringify(results, null, 2));
  console.log(JSON.stringify(results, null, 2));
});
