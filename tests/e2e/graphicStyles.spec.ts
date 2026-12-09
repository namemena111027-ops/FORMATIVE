import { test, expect, type Page } from '@playwright/test';
import { freshApp, newDocument, tool, dragWorld, engineEval, sample, doc, nodesOfType, mod } from './helpers';

/**
 * Graphic Styles panel (takeover §12.5): opened from the Window menu (and
 * Shift+F5 in the Illustrator preset), New Graphic Style from a styled
 * object, click to apply to another, Redefine, Delete; checked on the drawn
 * pixels, in the document, through undo and after saving and reopening.
 */

const steps = (page: Page) => engineEval<number>(page, '(e) => e.active().history.entries().past.length');
const rgb = (page: Page, x: number, y: number) => sample(page, x, y).then(([r, g, b]) => [r, g, b]);
const near = (a: number[], b: number[], tol = 12) => a.every((v, i) => Math.abs(v - b[i]) <= tol);

test('Graphic Styles: save an appearance, apply it with a click, redefine, delete; one undo step each', async ({ page }) => {
  test.setTimeout(120_000);
  await freshApp(page);
  await newDocument(page, 400, 300, 'Styles');
  await tool(page, 'rect');
  await dragWorld(page, 40, 40, 140, 140);
  await dragWorld(page, 220, 40, 320, 140);
  const [srcId, otherId] = nodesOfType(await doc(page), 'path').map((n) => n.id);
  // the source: solid teal fill, a thick dark stroke
  await engineEval(
    page,
    `(e) => { const s = e.active(); s.execute('k', (d) => ({ ...d, nodes: { ...d.nodes, '${srcId}': { ...d.nodes['${srcId}'], fills: [{ id: 'fa', enabled: true, opacity: 1, paint: { type: 'solid', color: { r: 0, g: 150, b: 140, a: 1 } } }], strokes: [{ ...d.nodes['${srcId}'].strokes[0], width: 8, paint: { type: 'solid', color: { r: 30, g: 20, b: 80, a: 1 } } }], rev: d.nodes['${srcId}'].rev + 1 } } })); }`,
  );

  // Window ▸ Graphic Styles
  await page.getByTestId('menu-window').click();
  await page.getByTestId('cmd-window.panel.graphicStyles').click();
  const panel = page.getByTestId('gstyles-panel');
  await expect(panel).toBeVisible();

  // New Graphic Style from the selected source
  await engineEval(page, `(e) => e.select(['${srcId}'])`);
  const n0 = await steps(page);
  await panel.getByTestId('gstyle-new').click();
  await expect(panel.getByTestId('gstyle-0')).toBeVisible();
  expect(await steps(page)).toBe(n0 + 1);
  await expect(panel.getByTestId('gstyle-name')).toHaveValue('Graphic Style 1');

  // click the style with the other rectangle selected: it turns teal with the dark stroke
  await engineEval(page, `(e) => e.select(['${otherId}'])`);
  expect(near(await rgb(page, 270, 90), [255, 255, 255])).toBe(true);
  await panel.getByTestId('gstyle-0').click();
  await expect.poll(async () => near(await rgb(page, 270, 90), [0, 150, 140])).toBe(true);
  expect(near(await rgb(page, 220, 90), [30, 20, 80], 30)).toBe(true);
  expect(await steps(page)).toBe(n0 + 2);
  await page.keyboard.press(`${mod}+z`);
  await expect.poll(async () => near(await rgb(page, 270, 90), [255, 255, 255])).toBe(true);
  await page.keyboard.press(`${mod}+Shift+z`);
  await expect.poll(async () => near(await rgb(page, 270, 90), [0, 150, 140])).toBe(true);

  // the source turns orange; Redefine from it: the other rectangle (still showing the style) follows
  await engineEval(
    page,
    `(e) => { const s = e.active(); s.execute('k', (d) => ({ ...d, nodes: { ...d.nodes, '${srcId}': { ...d.nodes['${srcId}'], fills: [{ id: 'fb', enabled: true, opacity: 1, paint: { type: 'solid', color: { r: 250, g: 140, b: 0, a: 1 } } }], rev: d.nodes['${srcId}'].rev + 1 } } })); e.select(['${srcId}']); }`,
  );
  await panel.getByTestId('gstyle-redefine').click();
  await expect.poll(async () => near(await rgb(page, 270, 90), [250, 140, 0])).toBe(true);

  // rename, then save and reopen: the style and the links survive
  await panel.getByTestId('gstyle-name').fill('Warm 暖色');
  await panel.getByTestId('gstyle-name').press('Enter');
  const saved = await engineEval<{ names: string[]; links: (string | null)[] }>(page, `(e) => { const d = e.active().doc; return { names: d.graphicStyles.map((x) => x.name), links: ['${srcId}', '${otherId}'].map((id) => d.nodes[id].graphicStyle ?? null) }; }`);
  expect(saved.names).toEqual(['Warm 暖色']);
  expect(saved.links[0]).toBeTruthy();
  expect(saved.links[1]).toBe(saved.links[0]);
  await page.keyboard.press(`${mod}+s`);
  await expect(page.getByTestId('save-state')).toHaveText(/Saved|已保存/);
  await page.reload();
  await page.getByTestId('project-card').first().locator('.project-thumb').click();
  await expect(page.getByTestId('home')).toBeHidden();
  await expect.poll(() => engineEval<number>(page, '(e) => e.active().doc.formatVersion')).toBeGreaterThanOrEqual(14);
  const reopened = await engineEval<{ names: string[]; links: (string | null)[] }>(page, `(e) => { const d = e.active().doc; return { names: (d.graphicStyles ?? []).map((x) => x.name), links: ['${srcId}', '${otherId}'].map((id) => d.nodes[id].graphicStyle ?? null) }; }`);
  expect(reopened).toEqual(saved);
  await expect.poll(async () => near(await rgb(page, 270, 90), [250, 140, 0])).toBe(true);

  // Delete (the panel layout survived the reload; choose the style again): the objects keep their look
  await expect(panel.getByTestId('gstyle-0')).toBeVisible();
  await engineEval(page, '(e) => e.select([])');
  await panel.getByTestId('gstyle-0').click();
  await expect(panel.getByTestId('gstyle-name')).toHaveValue('Warm 暖色');
  await panel.getByTestId('gstyle-delete').click();
  await expect(panel.getByTestId('gstyle-0')).toHaveCount(0);
  expect(near(await rgb(page, 270, 90), [250, 140, 0])).toBe(true);
  expect(await engineEval<unknown>(page, `(e) => e.active().doc.nodes['${otherId}'].graphicStyle ?? null`)).toBeNull();
});

test('Shift+F5 shows the Graphic Styles panel in the Illustrator preset', async ({ page }) => {
  await freshApp(page);
  await newDocument(page, 200, 200, 'Keys');
  await engineEval(page, `(e) => e.store.set({ keymap: { preset: 'illustrator', overrides: {} } })`);
  await expect(page.getByTestId('gstyles-panel')).toHaveCount(0);
  await page.mouse.move(5, 5);
  await page.keyboard.press('Shift+F5');
  await expect(page.getByTestId('gstyles-panel')).toBeVisible();
});
