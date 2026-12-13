import { test, expect } from '@playwright/test';
import { freshApp, newDocument, doc, nodesOfType, tool, clickWorld, dragWorld, command, engineEval, swControlled } from './helpers';

test.describe('Feature verification', () => {
  test('Create Outlines converts Inter text to editable paths (with confirmation)', async ({ page }) => {
    await freshApp(page);
    await newDocument(page, 600, 300, 'Outlines');
    await tool(page, 'type');
    await clickWorld(page, 40, 150);
    await page.keyboard.type('FORM');
    await page.keyboard.press('Escape');
    await engineEval(page, `(e) => { const s = e.active(); const t = Object.values(s.doc.nodes).find(n => n.type === 'text'); e.setTool('select'); e.select([t.id]); }`);
    await command(page, 'type.outlines');
    await expect(page.getByTestId('dialog-confirm')).toBeVisible();
    await page.getByTestId('confirm-ok').click();
    await expect.poll(async () => nodesOfType(await doc(page), 'text').length).toBe(0);
    const d = await doc(page);
    const paths = nodesOfType(d, 'path');
    expect(paths.length).toBeGreaterThan(0);
    const anchors = paths.reduce((s, p) => s + p.geometry!.subpaths.reduce((a, sp) => a + sp.points.length, 0), 0);
    expect(anchors).toBeGreaterThan(20);
    // one undo restores the editable text
    await page.keyboard.press('Control+z');
    expect(nodesOfType(await doc(page), 'text')).toHaveLength(1);
  });

  test('copy / paste creates independent copies with fresh ids', async ({ page }) => {
    await freshApp(page);
    await newDocument(page, 400, 300, 'Clipboard');
    await tool(page, 'rect');
    await dragWorld(page, 50, 50, 150, 150);
    await tool(page, 'select');
    await clickWorld(page, 100, 100);
    await page.keyboard.press('Control+c');
    await page.keyboard.press('Control+v');
    await page.keyboard.press('Control+v');
    let d = await doc(page);
    const paths = nodesOfType(d, 'path');
    expect(paths).toHaveLength(3);
    expect(new Set(paths.map((p) => p.id)).size).toBe(3);
    // editing a copy does not change the original
    const [orig, copy] = paths;
    await engineEval(page, `(e) => { const s = e.active(); s.execute('t', d => ({ ...d, nodes: { ...d.nodes, '${copy.id}': { ...d.nodes['${copy.id}'], name: 'changed', geometry: { ...d.nodes['${copy.id}'].geometry, subpaths: [] } } } })); }`);
    d = await doc(page);
    expect(d.nodes[orig.id].geometry!.subpaths[0].points).toHaveLength(4);
  });

  test('command search finds the same command in Chinese and English', async ({ page }) => {
    await freshApp(page);
    await newDocument(page, 200, 200, 'Search');
    for (const q of ['高斯模糊', 'Gaussian Blur']) {
      await page.keyboard.press('Control+k');
      await page.getByTestId('palette-input').fill(q);
      await expect(page.getByTestId('palette-filter.gaussianBlur')).toBeVisible();
      await page.keyboard.press('Escape');
    }
  });

  test('batch export: all artboards → zip; Image Size resamples pixels; Canvas Size anchors', async ({ page }) => {
    await freshApp(page);
    await newDocument(page, 200, 100, 'Batch');
    await command(page, 'object.artboard.new');
    expect((await doc(page)).artboards).toHaveLength(2);
    await page.keyboard.press('Control+Shift+e');
    await page.getByTestId('export-target').selectOption('all-artboards');
    const dl = page.waitForEvent('download');
    await page.getByTestId('do-export').click();
    expect((await dl).suggestedFilename()).toMatch(/\.zip$/);
    await command(page, 'layer.newPixel');
    await command(page, 'image.imageSize');
    await page.getByTestId('image-size-w').fill('400');
    await page.getByTestId('image-size-w').press('Enter');
    await page.getByTestId('apply-image-size').click();
    const d = await doc(page);
    expect(d.artboards[0].width).toBe(400);
    expect(d.artboards[0].height).toBe(200);
    const raster = Object.values(d.nodes).find((n) => n.type === 'raster') as unknown as { width: number };
    expect(raster.width).toBe(400);
    // Image ▸ Canvas Size grows the artboard around the chosen anchor (top left keeps x/y) and undoes in one step
    await command(page, 'image.canvasSize');
    await page.getByTestId('canvas-size-w').fill('500');
    await page.getByTestId('canvas-size-w').press('Tab');
    await page.getByTestId('dialog-canvas-size').getByRole('button', { name: /^(Top left|左上)$/ }).click();
    await page.getByTestId('apply-canvas-size').click();
    // it acts on the active artboard (the second one, made above)
    const grown = (await doc(page)).artboards.find((a) => a.width === 500)!;
    const before = d.artboards.find((a) => a.id === grown.id)!;
    expect([grown.x, grown.y, grown.height]).toEqual([before.x, before.y, 200]);
    await page.keyboard.press('Control+z');
    expect((await doc(page)).artboards.find((a) => a.id === grown.id)!.width).toBe(400);
  });

  async function controlledBySw(page: import('@playwright/test').Page) {
    await page.goto('./?start=home');
    await expect(page.getByTestId('home')).toBeVisible();
    // wait until the service worker controls the page, then load once more under it
    await swControlled(page);
    await page.reload();
    await expect(page.getByTestId('home')).toBeVisible();
  }

  test('PWA: every resource the app loaded is in the service-worker cache', async ({ page }) => {
    await controlledBySw(page);
    const { controlled, missing } = await page.evaluate(async () => {
      const urls = new Set([location.href, ...performance.getEntriesByType('resource').map((e) => e.name)]);
      const missing: string[] = [];
      for (const u of urls) if (new URL(u).origin === location.origin && !(await caches.match(u, { ignoreSearch: true, ignoreVary: true }))) missing.push(u);
      return { controlled: !!navigator.serviceWorker.controller, missing };
    });
    expect(controlled).toBe(true);
    expect(missing).toEqual([]);
  });

  test('PWA: the service worker answers script and style requests from its cache even when the host sends "Vary: Origin"', async ({ page, context, browserName }) => {
    test.skip(browserName === 'webkit', "Playwright's WebKit offline emulation also blocks service-worker responses");
    test.skip(browserName === 'firefox', "under Playwright's Firefox offline emulation a page fetch() fails with NetworkError (not investigated further); offline start of the app passes in Firefox");
    await controlledBySw(page);
    await context.setOffline(true);
    // Ask the service worker (not the browser's memory cache) for every
    // precached file with an Origin header, the way module scripts are loaded.
    const results = await page.evaluate(async () => {
      const urls = performance.getEntriesByType('resource').map((e) => e.name).filter((u) => /\/assets\/.*\.(js|css)$/.test(u));
      return Promise.all(urls.map(async (u) => {
        const r = await fetch(u, { mode: 'cors', cache: 'no-store' });
        return { u, ok: r.ok, type: r.headers.get('content-type') ?? '' };
      }));
    });
    await context.setOffline(false);
    expect(results.length).toBeGreaterThan(0);
    for (const r of results) expect(r.ok && /javascript|css/.test(r.type), r.u).toBe(true);
  });

  test('PWA: the app starts offline after the first visit', async ({ page, context, browserName }) => {
    test.skip(browserName === 'webkit', "Playwright's WebKit fails every navigation while emulating offline (internal error), even when a service worker answers; the cache contents are verified in WebKit by the test above");
    await controlledBySw(page);
    await context.setOffline(true);
    await page.goto('./?start=home');
    await expect(page.getByTestId('home')).toBeVisible();
    await page.getByTestId('home-new').click();
    await page.getByTestId('create-document').click();
    await expect(page.getByTestId('doc-tab')).toHaveCount(1);
    await context.setOffline(false);
  });

  for (const id of ['poster', 'logo', 'photo', 'social', 'hybrid']) {
    test(`template "${id}" saves, reloads and reopens with identical content`, async ({ page }) => {
      await freshApp(page);
      await page.getByTestId(`home-template-${id}`).click();
      await expect(page.getByTestId('home')).toBeHidden();
      const before = await doc(page);
      await page.keyboard.press('Control+s');
      await expect(page.getByTestId('save-state')).toHaveText(/Saved|已保存/);
      await page.reload();
      await page.getByTestId('project-card').first().locator('.project-thumb').click();
      await expect(page.getByTestId('home')).toBeHidden();
      const after = await doc(page);
      expect(Object.keys(after.nodes).sort()).toEqual(Object.keys(before.nodes).sort());
      for (const k of Object.keys(before.nodes)) expect(after.nodes[k], k).toEqual(before.nodes[k]);
    });
  }
});
