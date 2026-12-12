import { test, expect, type Page } from '@playwright/test';
import { freshApp, newDocument, tool, clickWorld, dragWorld, doc, nodesOfType, sample, makePng, engineEval } from './helpers';
import { parsePng, px } from '../helpers/images';

/**
 * The hybrid workflow a person does with the mouse and keyboard only: every
 * change goes through a menu, a tool, the Control bar or a panel (the engine
 * is only read, never written). Shape + placed image + text → arrange →
 * properties → save → reload → export PNG and SVG.
 */
const near = (a: number[], b: number[], tol = 4) => a.slice(0, 3).every((v, i) => Math.abs(v - b[i]) <= tol);

async function menu(page: Page, m: string, cmd: string, sub?: string) {
  await page.getByTestId(`menu-${m}`).click();
  if (sub) await page.getByTestId(`submenu-${sub}`).hover();
  await page.getByTestId(`cmd-${cmd}`).click();
}

async function exportFile(page: Page, format: 'png' | 'svg'): Promise<Buffer> {
  await menu(page, 'file', 'file.export');
  await page.getByTestId('export-format').selectOption(format);
  const dl = page.waitForEvent('download');
  await page.getByTestId('do-export').click();
  return Buffer.concat(await (await (await dl).createReadStream())!.toArray());
}

test('hybrid workflow through the interface only: shape + image + text → arrange → properties → save → reload → export', async ({ page }) => {
  test.setTimeout(120_000);
  await freshApp(page);
  await newDocument(page, 600, 400, 'Hybrid UI');
  const bar = page.getByTestId('optionsbar');

  // 1. a rectangle, filled from the Control bar's swatches
  await tool(page, 'rect');
  await dragWorld(page, 50, 50, 300, 250);
  await bar.getByTestId('ctl-fill').click();
  await page.getByTestId('ctl-fill-pop').locator('[data-testid^="ctl-fill-swatch-"]').nth(4).click();
  await page.keyboard.press('Escape');
  const rect = nodesOfType(await doc(page), 'path')[0];
  const fill = (rect as unknown as { fills: Array<{ paint: { color: { r: number; g: number; b: number } } }> }).fills[0].paint.color;
  const C1 = [fill.r, fill.g, fill.b];
  expect(near(C1, [255, 255, 255], 20)).toBe(false);

  // 2. File ▸ Place an image, then position it with the Control bar (reference point: centre)
  const chooser = page.waitForEvent('filechooser');
  await menu(page, 'file', 'file.place');
  await (await chooser).setFiles({ name: 'photo.png', mimeType: 'image/png', buffer: await makePng(page, 200, 140, [40, 130, 90]) });
  await expect.poll(async () => nodesOfType(await doc(page), 'image').length).toBe(1);
  const imgId = nodesOfType(await doc(page), 'image')[0].id;
  expect(await engineEval<string[]>(page, `(e) => e.active().selection`)).toEqual([imgId]);
  // with a drawing tool the Control bar shows that tool's options: switch to the Selection tool (V)
  await page.keyboard.press('v');
  await bar.getByTestId('ctl-x').fill('300');
  await bar.getByTestId('ctl-x').press('Enter');
  await bar.getByTestId('ctl-y').fill('200');
  await bar.getByTestId('ctl-y').press('Enter');
  // the image now covers x 200–400, y 130–270: over the rectangle's right part
  expect(near(await sample(page, 350, 200), [40, 130, 90])).toBe(true);
  expect(near(await sample(page, 250, 200), [40, 130, 90])).toBe(true);

  // 3. blend mode from the Layers panel: multiply shows the rectangle through the image
  await page.getByTestId('layer-blend').selectOption('multiply');
  const mult = C1.map((c, i) => (c * [40, 130, 90][i]) / 255);
  expect(near(await sample(page, 250, 200), mult, 6)).toBe(true);

  // 4. text with the Type tool; size from the Control bar
  await tool(page, 'type');
  await clickWorld(page, 60, 330);
  await page.keyboard.type('Hybrid 混合');
  await page.keyboard.press('Escape');
  const textId = nodesOfType(await doc(page), 'text')[0].id;
  await tool(page, 'select');
  await clickWorld(page, 70, 320);
  expect(await engineEval<string[]>(page, `(e) => e.active().selection`)).toEqual([textId]);
  await bar.getByTestId('ctl-font-size').fill('36');
  await bar.getByTestId('ctl-font-size').press('Enter');
  expect(((await doc(page)).nodes[textId].runs![0] as unknown as { style: { fontSize: number } }).style.fontSize).toBe(36);

  // 5. Object ▸ Arrange ▸ Bring to Front on the rectangle: it now covers the image
  await clickWorld(page, 100, 100);
  expect(await engineEval<string[]>(page, `(e) => e.active().selection`)).toEqual([rect.id]);
  await menu(page, 'object', 'object.front', 'menu.arrange');
  const root = (await doc(page)).rootId;
  const order = (await doc(page)).nodes[root].children!;
  expect(order[order.length - 1]).toBe(rect.id);
  expect(near(await sample(page, 250, 200), C1)).toBe(true);
  // and Edit ▸ Undo puts it back
  await menu(page, 'edit', 'edit.undo');
  expect(near(await sample(page, 250, 200), mult, 6)).toBe(true);
  await menu(page, 'edit', 'edit.redo');
  expect(near(await sample(page, 250, 200), C1)).toBe(true);

  // 6. File ▸ Save, reload the page, reopen from the home screen
  const before = await doc(page);
  await menu(page, 'file', 'file.save');
  await expect(page.getByTestId('save-state')).toHaveText(/Saved|已保存/);
  await page.reload();
  await expect(page.getByTestId('home')).toBeVisible();
  await page.getByTestId('project-card').first().locator('.project-thumb').click();
  await expect(page.getByTestId('home')).toBeHidden();
  await expect.poll(() => engineEval<boolean>(page, '(e) => !!e.active()')).toBe(true);
  const after = await doc(page);
  expect(Object.keys(after.nodes).sort()).toEqual(Object.keys(before.nodes).sort());
  for (const k of Object.keys(before.nodes)) expect(after.nodes[k], before.nodes[k].name).toEqual(before.nodes[k]);
  await expect.poll(() => sample(page, 350, 200).then((p) => near(p, [40, 130, 90]))).toBe(true);

  // 7. File ▸ Export… PNG: the pixels match what was on screen
  const png = parsePng(await exportFile(page, 'png'));
  expect([png.width, png.height]).toEqual([600, 400]);
  expect(near(px(png, 100, 100), C1)).toBe(true); // rectangle only
  expect(near(px(png, 250, 200), C1)).toBe(true); // rectangle in front of the image
  expect(near(px(png, 350, 200), [40, 130, 90])).toBe(true); // image only (multiply over white)
  expect(near(px(png, 500, 50), [255, 255, 255])).toBe(true); // empty artboard
  // the text (in the current fill colour) drew glyph pixels on its line, below the rectangle
  let ink = 0;
  for (let x = 60; x < 320; x += 2) for (let y = 290; y < 345; y += 2) if (!near(px(png, x, y), [255, 255, 255], 30)) ink++;
  expect(ink).toBeGreaterThan(20);
  // 8. … and SVG
  const svg = (await exportFile(page, 'svg')).toString('utf8');
  expect(svg).toContain('<image');
  expect(svg).toContain('mix-blend-mode:multiply');
  expect(svg).toContain('Hybrid 混合');
});
