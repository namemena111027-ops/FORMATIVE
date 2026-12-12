import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { freshApp, newDocument, tool, dragWorld, doc, nodesOfType, engineEval, sample, mod } from './helpers';

/** Swatches panel and global swatches (takeover §9.6): link, recolour everything at once, unlink, delete; saved. */

type SolidPaint = { type: string; color?: { r: number; g: number; b: number }; swatchId?: string };
const fillOf = (page: Page, id: string) => engineEval<SolidPaint>(page, `(e) => e.active().doc.nodes['${id}'].fills[0].paint`);
async function openSwatches(page: Page) {
  if (await page.getByTestId('swatches-panel').isVisible()) return;
  await page.locator('.panel-toggle', { hasText: /^(Swatches|色票)$/ }).click();
}
const near = (px: number[], c: [number, number, number]) => c.every((v, i) => Math.abs(px[i] - v) <= 2);

test('Global swatch: two shapes painted from it change colour together when it is edited; one undo step; unlink; saved', async ({ page }) => {
  await freshApp(page);
  await newDocument(page, 400, 300);
  await page.getByTestId('workspace-select').selectOption('vector');
  // Vector keeps Swatches as an icon beside the dock: open it and expand it into the dock
  await page.getByTestId('strip-swatches').click();
  await page.getByTestId('strip-expand').click();
  await tool(page, 'rect');
  await dragWorld(page, 40, 40, 160, 160);
  await dragWorld(page, 220, 40, 340, 160);
  await tool(page, 'select');
  const [a, b] = nodesOfType(await doc(page), 'path').map((n) => n.id);
  // in the Vector workspace the Swatches panel starts collapsed: open it by its title
  const panel = page.getByTestId('swatches-panel');
  await openSwatches(page);
  await expect(panel).toBeVisible();

  // a new swatch from the current fill colour, made global in the editor below the swatches
  await engineEval(page, `(e) => e.setColors({ fill: { r: 220, g: 30, b: 40, a: 1 } })`);
  await engineEval(page, `(e) => e.select([])`);
  await panel.getByTestId('swatch-add').click();
  const editor = panel.getByTestId('swatch-editor');
  await expect(editor).toBeVisible();
  await editor.getByTestId('swatch-name').fill('品牌紅 Brand');
  await editor.getByTestId('swatch-name').press('Enter');
  await editor.getByTestId('swatch-global').check();
  const swatches = await engineEval<Array<{ id: string; name: string; global?: boolean }>>(page, '(e) => e.active().doc.swatches');
  const sw = swatches.at(-1)!;
  expect(sw).toMatchObject({ name: '品牌紅 Brand', global: true });
  const k = swatches.length - 1;
  await expect(panel.getByTestId(`swatch-${k}`)).toHaveAttribute('aria-label', /品牌紅 Brand（全域）|品牌紅 Brand \(global\)/);

  // paint both shapes from it
  await engineEval(page, `(e) => e.select(['${a}', '${b}'])`);
  await panel.getByTestId(`swatch-${k}`).click();
  expect(await fillOf(page, a)).toMatchObject({ color: { r: 220, g: 30, b: 40 }, swatchId: sw.id });
  expect(await fillOf(page, b)).toMatchObject({ swatchId: sw.id });
  await expect(editor.getByTestId('swatch-users')).toContainText('2');

  // edit the swatch colour (HEX field): both shapes turn blue, on the page too; one undo step brings red back
  await engineEval(page, `(e) => e.select([])`);
  const hex = editor.getByLabel('HEX');
  await hex.fill('#1E3CE6');
  await hex.press('Enter');
  expect(await fillOf(page, a)).toMatchObject({ color: { r: 30, g: 60, b: 230 }, swatchId: sw.id });
  expect(await fillOf(page, b)).toMatchObject({ color: { r: 30, g: 60, b: 230 } });
  await expect.poll(async () => near(await sample(page, 100, 100), [30, 60, 230])).toBe(true);
  expect(near(await sample(page, 280, 100), [30, 60, 230])).toBe(true);
  await page.keyboard.press(`${mod}+z`);
  expect(await fillOf(page, a)).toMatchObject({ color: { r: 220, g: 30, b: 40 } });
  expect(await fillOf(page, b)).toMatchObject({ color: { r: 220, g: 30, b: 40 } });
  await page.keyboard.press(`${mod}+Shift+z`);

  // Select objects using it
  await editor.getByTestId('swatch-select-users').click();
  expect((await engineEval<string[]>(page, '(e) => e.active().selection')).sort()).toEqual([a, b].sort());

  const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).include('[data-testid="swatches-panel"]').analyze();
  expect(axe.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`)).toEqual([]);

  // saved and opened again: the swatch is still global and the shapes are still linked
  await page.keyboard.press(`${mod}+s`);
  await expect(page.getByTestId('save-state')).toHaveText(/Saved|已保存/);
  await page.reload();
  await page.getByTestId('project-card').first().locator('.project-thumb').click();
  await expect(page.getByTestId('home')).toBeHidden();
  await expect.poll(() => fillOf(page, a)).toMatchObject({ color: { r: 30, g: 60, b: 230 }, swatchId: sw.id });
  await openSwatches(page);

  // turning global off unlinks; deleting a swatch keeps the colours
  await page.getByTestId('swatches-panel').getByTestId(`swatch-${k}`).click({ modifiers: [] });
  await engineEval(page, `(e) => e.select([])`);
  const ed = page.getByTestId('swatch-editor');
  await ed.getByTestId('swatch-global').uncheck();
  expect(await fillOf(page, a)).toEqual({ type: 'solid', color: { r: 30, g: 60, b: 230, a: 1 } });
  await ed.getByTestId('swatch-delete').click();
  expect((await engineEval<Array<{ id: string }>>(page, '(e) => e.active().doc.swatches')).some((x) => x.id === sw.id)).toBe(false);
  expect(await fillOf(page, b)).toEqual({ type: 'solid', color: { r: 30, g: 60, b: 230, a: 1 } });
});
