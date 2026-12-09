import { test, expect, type Page } from '@playwright/test';
import { freshApp, newDocument, engineEval, mod } from './helpers';

/**
 * View ▸ New Guides… (takeover §14): one vertical guide at 150 px; a layout
 * of three columns with a 10 px gutter inside 20 px side margins on the
 * artboard, clearing the old guides first; an impossible layout is refused
 * with a reason (OK disabled); one undo step brings the old guides back.
 */

type G = { axis: string; position?: number };
const guides = (page: Page) => engineEval<G[]>(page, '(e) => e.active().doc.guides.map((g) => ({ axis: g.axis, position: g.position }))');
async function open(page: Page) {
  await page.getByTestId('menu-view').click();
  await page.getByTestId('cmd-view.newGuides').click();
  await expect(page.getByTestId('dialog-new-guides')).toBeVisible();
}

test('New Guides: one guide, then a column layout on the artboard replacing it; impossible layout refused; undo', async ({ page }) => {
  await freshApp(page);
  await newDocument(page, 400, 300, 'Guides');
  const dlg = page.getByTestId('dialog-new-guides');

  // one vertical guide at x = 150
  await open(page);
  await dlg.getByTestId('guides-axis').selectOption('x');
  await dlg.getByTestId('guides-position').fill('150');
  await dlg.getByTestId('guides-position').press('Tab');
  await dlg.getByTestId('guides-ok').click();
  await expect(dlg).toBeHidden();
  expect(await guides(page)).toEqual([{ axis: 'x', position: 150 }]);

  // a layout: 3 columns, 10 px gutters, 20 px left and right margins; clear the old guide first
  await open(page);
  await dlg.getByTestId('guides-kind').selectOption('layout');
  for (const [id, v] of [['guides-columns', '3'], ['guides-column-gutter', '10'], ['guides-rows', '0'], ['guides-margin-left', '20'], ['guides-margin-right', '20']]) {
    await dlg.getByTestId(id).fill(v);
    await dlg.getByTestId(id).press('Tab');
  }
  await expect(dlg.getByTestId('guides-summary')).toContainText('6');
  // too many columns for the gutters: refused with a reason, OK disabled
  await dlg.getByTestId('guides-columns').fill('40');
  await dlg.getByTestId('guides-columns').press('Tab');
  await expect(dlg.getByTestId('guides-error')).toBeVisible();
  await expect(dlg.getByTestId('guides-ok')).toBeDisabled();
  await dlg.getByTestId('guides-columns').fill('3');
  await dlg.getByTestId('guides-columns').press('Tab');
  await expect(dlg.getByTestId('guides-error')).toHaveCount(0);
  await dlg.getByTestId('guides-clear').check();
  const n0 = await engineEval<number>(page, '(e) => e.active().history.entries().past.length');
  await dlg.getByTestId('guides-ok').click();
  const xs = (await guides(page)).map((g) => +g.position!.toFixed(3));
  expect(xs).toEqual([20, 133.333, 143.333, 256.667, 266.667, 380]);
  expect((await guides(page)).every((g) => g.axis === 'x')).toBe(true);
  expect(await engineEval<number>(page, '(e) => e.active().history.entries().past.length')).toBe(n0 + 1);

  // one undo: the single guide is back
  await page.keyboard.press(`${mod}+z`);
  expect(await guides(page)).toEqual([{ axis: 'x', position: 150 }]);
});
