import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { freshApp, newDocument, tool, dragWorld, doc, nodesOfType, engineEval, sample, mod } from './helpers';

/**
 * Tints of a global swatch (takeover §9.6, format v19) in the Swatches
 * panel: two shapes painted from a global swatch show a Fill tint slider;
 * arrow keys on the slider are one undo step, the number field sets 50 %;
 * the page shows the tint; a new swatch colour keeps the tint; saved and
 * opened again, the tint is still there.
 */

type SolidPaint = { type: string; color?: { r: number; g: number; b: number }; swatchId?: string; tint?: number };
const fillOf = (page: Page, id: string) => engineEval<SolidPaint>(page, `(e) => e.active().doc.nodes['${id}'].fills[0].paint`);
const past = (page: Page) => engineEval<number>(page, '(e) => e.active().history.entries().past.length');
async function openSwatches(page: Page) {
  if (await page.getByTestId('swatches-panel').isVisible()) return;
  await page.locator('.panel-toggle', { hasText: /^(Swatches|色票)$/ }).click();
}
const near = (px: number[], c: [number, number, number]) => c.every((v, i) => Math.abs(px[i] - v) <= 2);

test('Swatch tint: a Fill tint slider for shapes painted from a global swatch; one undo step; the swatch colour keeps the tint; saved', async ({ page }) => {
  test.setTimeout(90_000);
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
  await openSwatches(page);
  const panel = page.getByTestId('swatches-panel');

  // a global swatch (0, 100, 200) painted on both shapes
  await engineEval(page, `(e) => e.setColors({ fill: { r: 0, g: 100, b: 200, a: 1 } })`);
  await engineEval(page, `(e) => e.select([])`);
  await expect(panel.getByTestId('swatch-tints')).toHaveCount(0);
  await panel.getByTestId('swatch-add').click();
  await panel.getByTestId('swatch-editor').getByTestId('swatch-global').check();
  const k = (await engineEval<unknown[]>(page, '(e) => e.active().doc.swatches')).length - 1;
  await engineEval(page, `(e) => e.select(['${a}', '${b}'])`);
  await panel.getByTestId(`swatch-${k}`).click();
  expect(await fillOf(page, a)).toMatchObject({ color: { r: 0, g: 100, b: 200 } });

  // the slider: a fill row at 100 %, no stroke row (the strokes are not linked)
  const row = panel.getByTestId('swatch-tint-fill-row');
  await expect(row).toBeVisible();
  await expect(panel.getByTestId('swatch-tint-stroke-row')).toHaveCount(0);
  await expect(panel.getByTestId('swatch-tint-fill')).toHaveValue('100');
  const n0 = await past(page);
  // arrow keys on the range: 100 → 90, one undo step
  const range = row.locator('input[type=range]');
  await range.focus();
  for (let i = 0; i < 10; i++) await range.press('ArrowLeft');
  await expect.poll(() => fillOf(page, a)).toMatchObject({ tint: 90 });
  expect(await fillOf(page, b)).toMatchObject({ tint: 90 });
  expect(await past(page)).toBe(n0 + 1);
  await page.keyboard.press(`${mod}+z`);
  expect(await fillOf(page, a)).toEqual({ type: 'solid', color: { r: 0, g: 100, b: 200, a: 1 }, swatchId: expect.any(String) });

  // the number field: 50 % — both shapes are (128, 178, 228) on the page
  await panel.getByTestId('swatch-tint-fill').fill('50');
  await panel.getByTestId('swatch-tint-fill').press('Enter');
  expect(await fillOf(page, a)).toMatchObject({ color: { r: 128, g: 178, b: 228 }, tint: 50 });
  await expect.poll(async () => near(await sample(page, 100, 100), [128, 178, 228])).toBe(true);
  expect(near(await sample(page, 280, 100), [128, 178, 228])).toBe(true);

  const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).include('[data-testid="swatches-panel"]').analyze();
  expect(axe.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`)).toEqual([]);

  // a new swatch colour (red): the shapes stay at 50 % — pink
  await engineEval(page, `(e) => e.select([])`);
  await expect(panel.getByTestId('swatch-tints')).toHaveCount(0);
  const hex = panel.getByTestId('swatch-editor').getByLabel('HEX');
  await hex.fill('#FF0000');
  await hex.press('Enter');
  expect(await fillOf(page, b)).toMatchObject({ color: { r: 255, g: 128, b: 128 }, tint: 50 });
  await expect.poll(async () => near(await sample(page, 280, 100), [255, 128, 128])).toBe(true);

  // saved and opened again: still linked at 50 %
  await page.keyboard.press(`${mod}+s`);
  await expect(page.getByTestId('save-state')).toHaveText(/Saved|已保存/);
  await page.reload();
  await page.getByTestId('project-card').first().locator('.project-thumb').click();
  await expect(page.getByTestId('home')).toBeHidden();
  await expect.poll(() => fillOf(page, a)).toMatchObject({ color: { r: 255, g: 128, b: 128 }, tint: 50 });
  await engineEval(page, `(e) => e.select(['${a}'])`);
  await openSwatches(page);
  await expect(page.getByTestId('swatch-tint-fill')).toHaveValue('50');
});
