import { test, expect, type Page } from '@playwright/test';
import { freshApp, newDocument, tool, dragWorld, engineEval, sample, command, mod } from './helpers';

/**
 * Effect ▸ Warp (format v9) through the Effects panel, and the Transform
 * effect's reference point; pixels, one undo step per edit, saved and reopened.
 * Expected positions come from the warp formulas (tests/unit/warp.test.ts)
 * for the 200 × 100 rectangle at (100, 100).
 */

const RED: [number, number, number] = [200, 40, 60];
const near = (px: number[], c: [number, number, number], tol = 3) => c.every((v, i) => Math.abs(px[i] - v) <= tol);
const red = async (page: Page, x: number, y: number) => near(await sample(page, x, y), RED);
const effects = (page: Page) => engineEval<Array<Record<string, unknown>>>(page, '(e) => { const s = e.active(); return s.doc.nodes[s.selection[0]].pathEffects ?? []; }');
const steps = (page: Page) => engineEval<number>(page, '(e) => e.active().history.entries().past.length');

async function setField(page: Page, testId: string, value: string) {
  const f = page.getByTestId('vector-effects').getByTestId(testId);
  await f.fill(value);
  await f.press('Enter');
}

test('Warp: Arc by default, Bulge and Vertical from the panel, bend typed, undo, saved; Transform scales about the chosen reference point', async ({ page }) => {
  await freshApp(page);
  await newDocument(page, 400, 300);
  await page.getByTestId('workspace-select').selectOption('vector');
  // Vector keeps Appearance as an icon beside the dock: open it and expand it into the dock
  await page.getByTestId('strip-appearance').click();
  await page.getByTestId('strip-expand').click();
  await engineEval(page, '(e) => e.setColors({ fill: { r: 200, g: 40, b: 60, a: 1 } })');
  await tool(page, 'rect');
  await dragWorld(page, 100, 100, 300, 200);
  await tool(page, 'select');
  expect(await red(page, 104, 104)).toBe(true);

  // Effect ▸ Warp: Arc, bend 50 %. The middle of the top stays; the top-left corner drops to about (75, 152)
  await command(page, 'effect.vector.warp');
  await expect(page.getByTestId('vector-effect-item')).toHaveCount(1);
  await expect.poll(async () => (await effects(page))[0]).toMatchObject({ type: 'warp', style: 'arc', bend: 50, vertical: false, distortH: 0, distortV: 0 });
  await expect.poll(() => red(page, 104, 104)).toBe(false);
  expect(await red(page, 200, 104)).toBe(true);
  expect(await red(page, 90, 152)).toBe(true); // outside the original box: the dropped corner
  expect(await red(page, 200, 215)).toBe(false); // the middle of the bottom stays at 200

  // Style ▸ Bulge from the panel: the corners stay, the middle of the top rises to 75
  await page.getByTestId('vfx-warp-style').selectOption('bulge');
  await expect.poll(() => red(page, 200, 85)).toBe(true);
  expect(await red(page, 104, 104)).toBe(true);
  expect(await red(page, 90, 152)).toBe(false);
  await page.getByTestId('vfx-warp-style').blur();

  // Bend −50 % typed: the top sinks to 125; one undo step, and undo returns to +50 %
  const before = await steps(page);
  await setField(page, 'vfx-bend', '-50');
  await expect.poll(() => red(page, 200, 112)).toBe(false);
  expect(await red(page, 200, 85)).toBe(false);
  expect(await red(page, 104, 104)).toBe(true);
  expect(await steps(page)).toBe(before + 1);
  await page.keyboard.press(`${mod}+z`);
  await expect.poll(() => red(page, 200, 85)).toBe(true);
  expect((await effects(page))[0]).toMatchObject({ style: 'bulge', bend: 50 });

  // Orientation ▸ Vertical: the sides bulge instead (the middle of the left side moves out to 50)
  await page.getByTestId('vfx-warp-orientation').selectOption('v');
  await expect.poll(() => red(page, 60, 150)).toBe(true);
  expect(await red(page, 200, 85)).toBe(false);
  await page.getByTestId('vfx-warp-orientation').blur();

  // A second rectangle: Transform at 50 % shrinks it about its centre; the top-left reference point keeps that corner
  await tool(page, 'rect');
  await dragWorld(page, 20, 220, 80, 280);
  await tool(page, 'select');
  await command(page, 'effect.vector.transform');
  await setField(page, 'vfx-scale-x', '50');
  await setField(page, 'vfx-scale-y', '50');
  await expect.poll(() => red(page, 24, 224)).toBe(false);
  expect(await red(page, 50, 250)).toBe(true);
  await page.getByTestId('vfx-origin-0-0').click();
  await expect.poll(() => red(page, 24, 224)).toBe(true);
  expect(await red(page, 60, 260)).toBe(false);
  await expect(page.getByTestId('vfx-origin-0-0')).toHaveAttribute('aria-pressed', 'true');
  expect((await effects(page))[0]).toMatchObject({ type: 'transform', originX: 0, originY: 0 });
  await page.keyboard.press(`${mod}+z`);
  await expect.poll(() => red(page, 24, 224)).toBe(false);
  await page.keyboard.press(`${mod}+Shift+z`);
  await expect.poll(() => red(page, 24, 224)).toBe(true);

  // saved and opened again
  await page.keyboard.press(`${mod}+s`);
  await expect(page.getByTestId('save-state')).toHaveText(/Saved|已保存/);
  await page.reload();
  await page.getByTestId('project-card').first().locator('.project-thumb').click();
  await expect(page.getByTestId('home')).toBeHidden();
  await expect.poll(() => engineEval<number>(page, '(e) => e.active().doc.formatVersion')).toBeGreaterThanOrEqual(9);
  await expect.poll(() => red(page, 60, 150)).toBe(true);
  expect(await red(page, 24, 224)).toBe(true);
  expect(await red(page, 60, 260)).toBe(false);
});
