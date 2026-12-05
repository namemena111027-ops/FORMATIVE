import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { freshApp, newDocument, tool, dragWorld, doc, nodesOfType, engineEval, sample, mod } from './helpers';

/** Effect ▸ Vector Effects (takeover §13): added from the menu, edited in the Effects panel, drawn, expanded, saved. */

type Fx = { type: string; enabled: boolean; radius?: number };
const effects = (page: Page, id: string) => engineEval<Fx[] | null>(page, `(e) => e.active().doc.nodes['${id}'].pathEffects ?? null`);
const anchors = (page: Page, id: string) => engineEval<number>(page, `(e) => e.active().doc.nodes['${id}'].geometry.subpaths.reduce((a, s) => a + s.points.length, 0)`);
const same = (a: number[], b: number[]) => a.slice(0, 3).every((v, i) => Math.abs(v - b[i]) <= 2);

test('Vector effects: Round Corners from the Effect menu, edited in the panel; Zig Zag; on / off; Expand Appearance; saved', async ({ page }) => {
  await freshApp(page);
  await newDocument(page, 400, 300);
  await tool(page, 'rect');
  await dragWorld(page, 100, 50, 300, 250);
  await tool(page, 'select');
  const id = nodesOfType(await doc(page), 'path')[0].id;
  await engineEval(page, `(e) => { e.select(['${id}']); e.active().execute('fill', (d) => ({ ...d, nodes: { ...d.nodes, '${id}': { ...d.nodes['${id}'], fills: [{ ...d.nodes['${id}'].fills[0], paint: { type: 'solid', color: { r: 30, g: 60, b: 220, a: 1 } } }] } } })); }`);
  const inside = await sample(page, 200, 150);
  expect(same(inside, [30, 60, 220])).toBe(true);
  expect(same(await sample(page, 103, 53), inside)).toBe(true); // the square corner is filled

  // Effect ▸ Vector Effects ▸ Round Corners: shows the Effects panel with the new effect
  await page.getByTestId('menu-effect').click();
  await page.locator('.menu-sub', { has: page.getByTestId('cmd-effect.vector.roundCorners') }).locator('.has-sub').hover();
  await page.getByTestId('cmd-effect.vector.roundCorners').click();
  const panel = page.getByTestId('vector-effects');
  await expect(panel).toBeVisible();
  await expect(panel.getByTestId('vector-effect-item')).toHaveCount(1);
  // radius 40 typed in the panel: one more undo step, the corner is now empty, the centre still filled
  const radius = panel.getByTestId('vfx-radius');
  await radius.fill('40');
  await radius.press('Enter');
  expect((await effects(page, id))![0]).toMatchObject({ type: 'roundCorners', radius: 40, enabled: true });
  await expect.poll(async () => same(await sample(page, 103, 53), inside)).toBe(false);
  expect(same(await sample(page, 200, 150), inside)).toBe(true);
  // on the 45° line through the corner the arc is 40·(√2 − 1) ≈ 16.6 px in from the corner: 20 px in is filled
  expect(same(await sample(page, 114, 64), inside)).toBe(true);
  // the anchors are not changed: still a live rectangle
  expect(await anchors(page, id)).toBe(4);
  expect(await engineEval(page, `(e) => e.active().doc.nodes['${id}'].shape !== null`)).toBe(true);

  // Zig Zag from the panel's list; then switch Round Corners off: the corner is filled again
  await panel.getByTestId('add-vector-effect').selectOption('zigZag');
  await expect(panel.getByTestId('vector-effect-item')).toHaveCount(2);
  await panel.getByTestId('vfx-enabled').first().uncheck();
  expect((await effects(page, id))!.map((f) => f.enabled)).toEqual([false, true]);
  await panel.getByTestId('vfx-enabled').first().check();

  // undo removes the Zig Zag again (toggle off/on were two steps)
  await page.keyboard.press(`${mod}+z`);
  await page.keyboard.press(`${mod}+z`);
  await page.keyboard.press(`${mod}+z`);
  expect((await effects(page, id))!.map((f) => f.type)).toEqual(['roundCorners']);
  await page.keyboard.press(`${mod}+Shift+z`);
  expect((await effects(page, id))!.map((f) => f.type)).toEqual(['roundCorners', 'zigZag']);
  await panel.getByTestId('vfx-delete').nth(1).click();
  expect((await effects(page, id))!.map((f) => f.type)).toEqual(['roundCorners']);

  const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).include('[data-testid="vector-effects"]').analyze();
  expect(axe.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`)).toEqual([]);

  // saved and opened again: the effect is still there and drawn
  await page.keyboard.press(`${mod}+s`);
  await expect(page.getByTestId('save-state')).toHaveText(/Saved|已保存/);
  await page.reload();
  await page.getByTestId('project-card').first().locator('.project-thumb').click();
  await expect(page.getByTestId('home')).toBeHidden();
  await expect.poll(() => effects(page, id)).toMatchObject([{ type: 'roundCorners', radius: 40 }]);
  await expect.poll(async () => same(await sample(page, 103, 53), inside)).toBe(false);

  // Expand Appearance (Object menu): the rounded outline becomes the anchors, one undo step
  await engineEval(page, `(e) => e.select(['${id}'])`);
  await page.getByTestId('menu-object').click();
  await page.getByTestId('cmd-object.expandAppearance').click();
  expect(await effects(page, id)).toBeNull();
  expect(await anchors(page, id)).toBe(8);
  expect(same(await sample(page, 103, 53), inside)).toBe(false);
  await page.keyboard.press(`${mod}+z`);
  expect(await anchors(page, id)).toBe(4);
  expect((await effects(page, id))!).toHaveLength(1);
});
