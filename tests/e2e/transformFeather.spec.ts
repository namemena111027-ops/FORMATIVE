import { test, expect, type Page } from '@playwright/test';
import { freshApp, newDocument, tool, dragWorld, engineEval, sample, command, mod } from './helpers';

/** Transform vector effect (copies) and the Feather effect (format v8), through the Effects panel; pixels, undo, saved. */

const near = (px: number[], c: [number, number, number], tol = 3) => c.every((v, i) => Math.abs(px[i] - v) <= tol);
const node = (page: Page) => engineEval<{ pathEffects?: Array<{ type: string; copies?: number; moveX?: number }>; effects: Array<{ type: string; radius?: number }> }>(page, '(e) => { const s = e.active(); return s.doc.nodes[s.selection[0]]; }');

async function setField(page: Page, testId: string, value: string) {
  const f = page.getByTestId('vector-effects').getByTestId(testId);
  await f.fill(value);
  await f.press('Enter');
}

test('Transform effect makes moved copies; Feather fades the edges; one undo step each edit; saved and reopened', async ({ page }) => {
  await freshApp(page);
  await newDocument(page, 400, 300);
  await page.getByTestId('workspace-select').selectOption('vector');
  // Vector keeps Appearance as an icon beside the dock: open it and expand it into the dock
  await page.getByTestId('strip-appearance').click();
  await page.getByTestId('strip-expand').click();
  await engineEval(page, '(e) => e.setColors({ fill: { r: 200, g: 40, b: 60, a: 1 } })');
  await tool(page, 'rect');
  await dragWorld(page, 20, 100, 80, 160);
  await tool(page, 'select');

  // Effect ▸ Vector Effects ▸ Transform (opens the Effects panel), then Move H 100, Copies 2
  await command(page, 'effect.vector.transform');
  await expect(page.getByTestId('vector-effect-item')).toHaveCount(1);
  await setField(page, 'vfx-move-x', '100');
  await setField(page, 'vfx-copies', '2');
  await expect.poll(async () => (await node(page)).pathEffects?.[0]).toMatchObject({ type: 'transform', moveX: 100, copies: 2 });
  for (const x of [50, 150, 250]) await expect.poll(async () => near(await sample(page, x, 130), [200, 40, 60]), `copy at ${x}`).toBe(true);
  expect(near(await sample(page, 350, 130), [255, 255, 255])).toBe(true);
  // one undo: back to one copy
  await page.keyboard.press(`${mod}+z`);
  await expect.poll(async () => near(await sample(page, 250, 130), [255, 255, 255])).toBe(true);
  expect(near(await sample(page, 150, 130), [200, 40, 60])).toBe(true);
  await page.keyboard.press(`${mod}+Shift+z`);
  await expect.poll(async () => near(await sample(page, 250, 130), [200, 40, 60])).toBe(true);

  // Feather (live effect): the centre keeps the colour, the edge turns lighter (fades into the white artboard), outside stays white
  await command(page, 'effect.feather');
  await expect.poll(async () => (await node(page)).effects.map((e) => e.type)).toEqual(['feather']);
  await expect.poll(async () => (await sample(page, 21, 130))[1]).toBeGreaterThan(150);
  expect(near(await sample(page, 50, 130), [200, 40, 60])).toBe(true);
  expect(near(await sample(page, 15, 130), [255, 255, 255])).toBe(true);

  // saved and opened again
  await page.keyboard.press(`${mod}+s`);
  await expect(page.getByTestId('save-state')).toHaveText(/Saved|已保存/);
  await page.reload();
  await page.getByTestId('project-card').first().locator('.project-thumb').click();
  await expect(page.getByTestId('home')).toBeHidden();
  await expect.poll(() => engineEval<number>(page, '(e) => e.active().doc.formatVersion')).toBeGreaterThanOrEqual(8);
  await expect.poll(async () => near(await sample(page, 250, 130), [200, 40, 60])).toBe(true);
  expect((await sample(page, 21, 130))[1]).toBeGreaterThan(150);
});
