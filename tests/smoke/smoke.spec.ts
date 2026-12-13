import { test, expect } from '@playwright/test';

test('live site: assets load, editor works, save/export work, deep links do not 404', async ({ page, baseURL }) => {
  const failed: string[] = [];
  page.on('response', (r) => {
    if (r.status() >= 400 && r.url().startsWith(baseURL!)) failed.push(`${r.status()} ${r.url()}`);
  });
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('./');
  // the link opens straight into the workspace with a new untitled A4 document
  await expect(page.getByTestId('viewport')).toBeVisible();
  await expect(page.getByTestId('home')).toHaveCount(0);
  await expect(page.locator('.doc-tab.active')).toContainText(/未命名-1|Untitled-1/);
  // version info is available and matches the deployed commit
  await page.evaluate(() => (window as unknown as { __formative: { run(id: string): void } }).__formative.run('help.about'));
  const sha = await page.getByTestId('about-commit').textContent();
  if (process.env.EXPECTED_SHA) expect(process.env.EXPECTED_SHA.startsWith((sha ?? '').trim())).toBe(true);
  await page.keyboard.press('Escape');
  // vector object + pixel layer + save + export
  await page.evaluate(() => (window as unknown as { __formative: { run(id: string): void } }).__formative.run('layer.newPixel'));
  const vp = (await page.getByTestId('viewport').boundingBox())!;
  await page.getByTestId('tool-rect').click();
  await page.mouse.move(vp.x + vp.width / 2 - 60, vp.y + vp.height / 2 - 60);
  await page.mouse.down();
  await page.mouse.move(vp.x + vp.width / 2 + 60, vp.y + vp.height / 2 + 60, { steps: 5 });
  await page.mouse.up();
  const types = await page.evaluate(() => Object.values((window as unknown as { __formative: { engine: { active(): { doc: { nodes: Record<string, { type: string }> } } } } }).__formative.engine.active().doc.nodes).map((n) => n.type));
  expect(types).toContain('path');
  expect(types).toContain('raster');
  await page.keyboard.press('Control+s');
  await expect(page.getByTestId('save-state')).toHaveText(/Saved|已保存/);
  await page.keyboard.press('Control+Shift+e');
  const dl = page.waitForEvent('download');
  await page.getByTestId('do-export').click();
  expect((await dl).suggestedFilename()).toMatch(/\.png$/);
  // refresh and an unknown deep path both come back to the app
  await page.reload();
  await expect(page.getByTestId('viewport')).toBeVisible();
  await page.goto('./some/deep/link');
  await expect(page.getByTestId('viewport')).toBeVisible();
  // the start screen (recent projects) is one command away and lists the saved project
  await page.goto('./?start=home');
  await expect(page.getByTestId('home')).toBeVisible();
  await expect(page.getByTestId('project-card').first()).toBeVisible();
  expect(failed.filter((f) => !f.includes('/some/deep/link'))).toEqual([]);
  expect(errors).toEqual([]);
});
