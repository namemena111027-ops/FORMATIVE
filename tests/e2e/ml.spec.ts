import { test, expect, type Page } from '@playwright/test';
import { freshApp, newDocument, tool, clickWorld, doc, nodesOfType, engineEval, swControlled } from './helpers';

/**
 * Object Selection (RAS-20) with the real MediaPipe MagicTouch model, in the
 * production build (CSP on, service worker active). The scene is a synthetic
 * photo: a shaded ball (centre 300,200, radius 80) on a noisy gradient.
 */
async function scenePng(page: Page): Promise<Buffer> {
  const b64 = await page.evaluate(async () => {
    const c = new OffscreenCanvas(512, 384);
    const g = c.getContext('2d')!;
    const bg = g.createLinearGradient(0, 0, 512, 384);
    bg.addColorStop(0, '#9fb6c8');
    bg.addColorStop(1, '#5d7a52');
    g.fillStyle = bg;
    g.fillRect(0, 0, 512, 384);
    const id = g.getImageData(0, 0, 512, 384);
    let s = 7;
    for (let i = 0; i < id.data.length; i += 4) {
      s = (s * 1103515245 + 12345) & 0x7fffffff;
      const n = (s % 21) - 10;
      id.data[i] += n;
      id.data[i + 1] += n;
      id.data[i + 2] += n;
    }
    g.putImageData(id, 0, 0);
    const rg = g.createRadialGradient(280, 170, 10, 300, 200, 90);
    rg.addColorStop(0, '#ff8a7a');
    rg.addColorStop(1, '#8e1010');
    g.fillStyle = rg;
    g.beginPath();
    g.arc(300, 200, 80, 0, Math.PI * 2);
    g.fill();
    const bytes = new Uint8Array(await (await c.convertToBlob({ type: 'image/png' })).arrayBuffer());
    let bin = '';
    for (const v of bytes) bin += String.fromCharCode(v);
    return btoa(bin);
  });
  return Buffer.from(b64, 'base64');
}

/** IoU of the current pixel selection with the ball (world coordinates). */
const ballIoU = (page: Page) =>
  engineEval<number>(page, `(e) => {
    const m = e.active().rasterSelection;
    if (!m) return 0;
    let tp = 0, fp = 0, fn = 0;
    for (let y = 0; y < m.height; y++) for (let x = 0; x < m.width; x++) {
      const wx = m.x + x + 0.5, wy = m.y + y + 0.5;
      const inside = (wx - 300) ** 2 + (wy - 200) ** 2 <= 80 * 80;
      const on = m.data[y * m.width + x] > 127;
      if (on && inside) tp++; else if (on) fp++; else if (inside) fn++;
    }
    return tp / (tp + fp + fn);
  }`);

test('Object Selection: the local model selects the clicked object; Alt subtracts; undo; no other host is contacted; cached for offline', async ({ page }) => {
  test.setTimeout(150_000);
  const origins = new Set<string>();
  page.on('request', (r) => origins.add(new URL(r.url()).origin));
  // diagnostics, printed if the model gives no selection (e.g. a browser-specific failure)
  const logs: string[] = [];
  page.on('console', (m) => logs.push(`${m.type()}: ${m.text().slice(0, 400)}`));
  page.on('pageerror', (e) => logs.push(`pageerror: ${e.message.slice(0, 400)}`));
  await freshApp(page);
  // let the service worker take control, so first-use downloads are cached
  await swControlled(page);
  await expect(page.getByTestId('home')).toBeVisible();
  await newDocument(page, 512, 384, 'Object selection');
  await page.getByTestId('file-place').setInputFiles({ name: 'scene.png', mimeType: 'image/png', buffer: await scenePng(page) });
  await expect.poll(async () => nodesOfType(await doc(page), 'image').length).toBe(1);
  const img = nodesOfType(await doc(page), 'image')[0].id;
  await engineEval(page, `(e) => { const s = e.active(); const n = s.doc.nodes['${img}']; s.execute('place', (d) => ({ ...d, nodes: { ...d.nodes, [n.id]: { ...n, transform: [1, 0, 0, 1, 0, 0], rev: n.rev + 1 } } })); e.select([]); }`);

  await tool(page, 'objectSelect');
  await expect(page.getByTestId('ml-status')).toHaveAttribute('data-state', 'idle'); // nothing is preloaded
  const webgl = await page.evaluate(() => { const c = document.createElement('canvas'); return !!(c.getContext('webgl2') || c.getContext('webgl')); });
  if (!webgl) {
    // e.g. headless Firefox on the CI runner: the model cannot run here, and the
    // tool must say why instead of failing silently (the selection itself is not verified)
    test.info().annotations.push({ type: 'not verified', description: 'no WebGL in this browser: only the explicit error path was checked' });
    await clickWorld(page, 300, 200);
    await expect(page.getByTestId('ml-status')).toHaveAttribute('data-state', 'error');
    await expect(page.getByTestId('ml-status')).toContainText(/WebGL/);
    expect(await ballIoU(page)).toBe(0);
    expect([...origins]).toEqual([new URL(page.url()).origin]);
    return;
  }
  await clickWorld(page, 300, 200);
  await expect(page.getByTestId('ml-status')).toHaveAttribute('data-state', 'ready', { timeout: 90_000 });
  try {
    await expect.poll(() => ballIoU(page), { timeout: 30_000 }).toBeGreaterThan(0.9);
  } catch (err) {
    console.log(`object selection failed; toasts: ${await page.locator('.toasts').innerText().catch(() => '')}\n${logs.join('\n')}`);
    throw err;
  }
  const iou = await ballIoU(page);
  test.info().annotations.push({ type: 'IoU', description: iou.toFixed(3) });
  console.log(`object selection IoU ${iou.toFixed(3)}`);

  // Alt-click on the object subtracts it again; undo brings it back
  await clickWorld(page, 300, 200, { modifiers: ['Alt'] });
  await expect.poll(() => ballIoU(page), { timeout: 30_000 }).toBeLessThan(0.05);
  await page.keyboard.press('Control+z');
  await expect.poll(() => ballIoU(page)).toBeGreaterThan(0.9);

  // privacy: every request went to this site
  expect([...origins]).toEqual([new URL(page.url()).origin]);
  // offline: the runtime and the model were cached when first used
  await expect
    .poll(() => page.evaluate(async () => [!!(await caches.match(new URL('ml/magic_touch.tflite', location.href).href)), !!(await caches.match(new URL('ml/wasm/vision_wasm_internal.wasm', location.href).href))]))
    .toEqual([true, true]);
});

test('Object Selection: the model library sends no usage statistics to a third party, even after its one-minute timer', async ({ page, browserName }) => {
  // MediaPipe Tasks POSTs usage logs to a Google endpoint every minute; FORMATIVE switches
  // that logger off (the page's CSP would refuse the request with a console error otherwise).
  // The logger is the same in every browser; the fake clock run is checked in Chromium.
  test.skip(browserName !== 'chromium', 'timer-driven check, browser-independent code path');
  test.setTimeout(150_000);
  const hits: string[] = [];
  page.on('console', (m) => { if (/googleapis|Refused to connect/.test(m.text())) hits.push(m.text().slice(0, 200)); });
  const site = new URL(test.info().project.use.baseURL ?? 'http://localhost/').origin;
  page.on('request', (r) => { if (/^https?:/.test(r.url()) && new URL(r.url()).origin !== site) hits.push(`request ${r.url()}`); });
  await page.clock.install();
  await freshApp(page);
  await newDocument(page, 300, 200, 'Telemetry');
  await tool(page, 'objectSelect');
  await clickWorld(page, 150, 100);
  await expect(page.getByTestId('ml-status')).toHaveAttribute('data-state', /ready|error/, { timeout: 90_000 });
  test.skip((await page.getByTestId('ml-status').getAttribute('data-state')) !== 'ready', 'the model could not load here (no WebGL)');
  await page.clock.fastForward(125_000);
  await page.clock.runFor(2_000);
  await page.waitForTimeout(1_000);
  expect(hits).toEqual([]);
});
