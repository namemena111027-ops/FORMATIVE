import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { freshApp, newDocument, doc, engineEval, mod } from './helpers';

/** Window ▸ Artboards: list, active artboard, rename, show, reorder, new, delete (takeover §artboards). */

const names = async (page: Page) => (await doc(page)).artboards.map((a) => a.name);
const active = (page: Page) => engineEval<string | null>(page, '(e) => e.active().artboardId');

test('Artboards panel: new, rename, reorder, show, delete; each change is one undo step; accessible', async ({ page }) => {
  await freshApp(page);
  await newDocument(page, 400, 300);
  await page.getByTestId('menu-window').click();
  await page.getByTestId('cmd-window.panel.artboards').click();
  const panel = page.getByTestId('artboards-panel');
  await expect(panel).toBeVisible();
  await expect(panel.getByTestId('artboard-item')).toHaveCount(1);
  const first = (await names(page))[0];
  await expect(panel.getByTestId('artboard-delete')).toBeDisabled();

  // New: same size, to the right, becomes the active artboard
  await panel.getByTestId('artboard-new').click();
  await expect(panel.getByTestId('artboard-item')).toHaveCount(2);
  const d = await doc(page);
  expect(d.artboards[1]).toMatchObject({ x: 480, y: 0, width: 400, height: 300 });
  expect(await active(page)).toBe(d.artboards[1].id);
  await expect(panel.getByTestId('artboard-name-1')).toHaveAttribute('aria-current', 'true');

  // rename by double-click; Escape keeps the old name
  await panel.getByTestId('artboard-name-0').dblclick();
  await panel.getByTestId('artboard-rename').fill('封面 Cover');
  await panel.getByTestId('artboard-rename').press('Enter');
  expect((await names(page))[0]).toBe('封面 Cover');
  await panel.getByTestId('artboard-name-0').dblclick();
  await panel.getByTestId('artboard-rename').fill('nope');
  await panel.getByTestId('artboard-rename').press('Escape');
  expect((await names(page))[0]).toBe('封面 Cover');

  // renaming clicked the first artboard, so it is the active one: Move Up is off until the second is chosen
  await expect(panel.getByTestId('artboard-name-0')).toHaveAttribute('aria-current', 'true');
  await expect(panel.getByTestId('artboard-move-up')).toBeDisabled();
  await panel.getByTestId('artboard-name-1').click();
  expect(await active(page)).toBe(d.artboards[1].id);
  // the second artboard moves up: it is number 1 now
  const second = d.artboards[1].name;
  await panel.getByTestId('artboard-move-up').click();
  expect(await names(page)).toEqual([second, '封面 Cover']);
  await expect(panel.getByTestId('artboard-move-up')).toBeDisabled();
  await page.keyboard.press(`${mod}+z`);
  expect(await names(page)).toEqual(['封面 Cover', second]);

  // show: makes it active and fits it in the window
  await engineEval(page, '(e) => { e.setZoom(0.3); }');
  await panel.getByTestId('artboard-show-0').click();
  expect(await active(page)).toBe(d.artboards[0].id);
  // fitted: zoomed in again, the artboard's centre in the middle of the view (down the room between the
  // fit margins: 20 px under the tabs, 7.9 px over the status bar, as in the owner's design)
  const fit = await engineEval<{ zoom: number; cx: number; cy: number; w: number; h: number }>(page, `(e) => {
    const s = e.active(); const a = s.doc.artboards[0];
    const c = s.worldToScreen({ x: a.x + a.width / 2, y: a.y + a.height / 2 });
    return { zoom: s.viewport.zoom, cx: c.x, cy: c.y, w: e.ui.viewportSize.width, h: e.ui.viewportSize.height };
  }`);
  expect(fit.zoom).toBeGreaterThan(0.3);
  expect(Math.abs(fit.cx - fit.w / 2)).toBeLessThan(2);
  expect(Math.abs(fit.cy - (20 + (fit.h - 20 - 7.9) / 2))).toBeLessThan(2);
  await expect(panel.getByTestId('artboard-name-0')).toHaveAttribute('aria-current', 'true');

  const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).include('[data-testid="artboards-panel"]').analyze();
  expect(axe.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`)).toEqual([]);

  // delete the active one; undo brings it back
  await panel.getByTestId('artboard-delete').click();
  expect(await names(page)).toEqual([second]);
  await expect(panel.getByTestId('artboard-delete')).toBeDisabled();
  await page.keyboard.press(`${mod}+z`);
  expect(await names(page)).toEqual(['封面 Cover', second]);
  void first;
});
