import { test, expect } from '@playwright/test';
import { freshApp, newDocument, tool, dragWorld, engineEval } from './helpers';

/** Bugs found by the final QA pass, checked through the real UI (each failed before its fix). */
test.describe('final QA fixes', () => {
  test('an emptied number field changes nothing; a huge width can be brought back', async ({ page }) => {
    await freshApp(page);
    await newDocument(page, 800, 600);
    await tool(page, 'rect');
    await dragWorld(page, 100, 100, 300, 200);
    const width = () => engineEval<number>(page, `(e) => { const s = e.active(); const n = s.doc.nodes[s.selection[0]]; const xs = n.geometry.subpaths[0].points.map((p) => n.transform[0] * p.x + n.transform[2] * p.y + n.transform[4]); return Math.max(...xs) - Math.min(...xs); }`);
    const w0 = await width();
    expect(w0).toBeGreaterThan(150);
    const field = page.getByTestId('prop-w');
    for (const text of ['', '   ']) {
      await field.click();
      await field.fill(text);
      await field.press('Enter');
      expect(await width()).toBeCloseTo(w0, 6);
      await expect(field).not.toHaveValue('0');
    }
    // leaving an emptied field (Tab / click away) is the same
    await field.click();
    await field.fill('');
    await field.press('Tab');
    expect(await width()).toBeCloseTo(w0, 6);
    // far too big, then a normal width again
    await field.click();
    await field.fill('1e30');
    await field.press('Enter');
    expect(await width()).toBeGreaterThan(1e8);
    await field.click();
    await field.fill('120');
    await field.press('Enter');
    await expect(field).toHaveValue('120');
    // two values typed one right after the other are two undo steps, not one
    for (const v of ['130', '140']) {
      await field.click();
      await field.fill(v);
      await field.press('Enter');
    }
    await page.keyboard.press('Control+z');
    await expect(field).toHaveValue('130');
    await page.keyboard.press('Control+z');
    await expect(field).toHaveValue('120');
  });

  test('New Document refuses a size no pixel layer can cover, with the reason shown', async ({ page }) => {
    await freshApp(page);
    await newDocument(page, 800, 600);
    await page.evaluate(() => (window as unknown as { __formative: { run(id: string): void } }).__formative.run('file.new'));
    const w = page.getByTestId('new-width'), h = page.getByTestId('new-height');
    await w.fill('20000');
    await w.press('Tab');
    await h.fill('20000');
    await h.press('Tab');
    await expect(page.getByTestId('new-too-large')).toBeVisible();
    await expect(page.getByTestId('create-document')).toBeDisabled();
    await h.fill('10000');
    await h.press('Tab');
    await expect(page.getByTestId('new-too-large')).toHaveCount(0);
    await page.getByTestId('create-document').click();
    const ab = await engineEval<{ width: number; height: number }>(page, '(e) => e.active().doc.artboards[0]');
    expect(ab).toMatchObject({ width: 20000, height: 10000 });
    // and a pixel layer can be made for it
    const errors: string[] = [];
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    await page.evaluate(() => (window as unknown as { __formative: { run(id: string): void } }).__formative.run('layer.newPixel'));
    expect(await engineEval<number>(page, `(e) => Object.values(e.active().doc.nodes).filter((n) => n.type === 'raster').length`)).toBe(1);
    expect(errors).toEqual([]);
  });

  test('clearing the Layers panel opacity field does not make the object invisible', async ({ page }) => {
    await freshApp(page);
    await newDocument(page, 800, 600);
    await tool(page, 'rect');
    await dragWorld(page, 100, 100, 300, 200);
    const opacity = () => engineEval<number>(page, '(e) => { const s = e.active(); return s.doc.nodes[s.selection[0]].opacity; }');
    const f = page.getByTestId('layer-opacity');
    await f.click();
    await page.keyboard.press('Control+a');
    await page.keyboard.press('Backspace');
    expect(await opacity()).toBe(1);
    await page.keyboard.type('40');
    await page.keyboard.press('Tab');
    expect(await opacity()).toBeCloseTo(0.4, 9);
    await expect(f).toHaveValue('40');
  });
});
