import { test, expect } from '@playwright/test';
import { freshApp, newDocument, doc, nodesOfType, tool, clickWorld, dragWorld, command, engineEval } from './helpers';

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

  test('batch export: all artboards → zip; Image Size resamples pixels', async ({ page }) => {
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
  });

  test('PWA: the app starts offline after the first visit', async ({ page, context }) => {
    await page.goto('./');
    await expect(page.getByTestId('home')).toBeVisible();
    // wait until the service worker controls the page
    await page.evaluate(async () => {
      await navigator.serviceWorker.ready;
      if (!navigator.serviceWorker.controller) await new Promise((r) => navigator.serviceWorker.addEventListener('controllerchange', r, { once: true }));
    });
    await page.reload();
    await context.setOffline(true);
    // a fresh navigation (not reload): Playwright's WebKit reports an internal
    // error for reload() while offline, even when a service worker answers
    await page.goto('./');
    await expect(page.getByTestId('home')).toBeVisible();
    await page.getByTestId('home-new').click();
    await page.getByTestId('create-document').click();
    await expect(page.getByTestId('doc-tab')).toHaveCount(1);
    await context.setOffline(false);
  });
});
