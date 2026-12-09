import { test, expect, type Page } from '@playwright/test';
import { freshApp, newDocument, tool, dragWorld, doc, nodesOfType, engineEval, mod } from './helpers';

/**
 * Object ▸ Artboards ▸ Rearrange (takeover §4.1) through the menu bar and the
 * dialog: unavailable with one artboard; a right-to-left grid of two columns
 * moves the artwork with its artboard; one undo step; a single column with
 * "Move Artwork" off leaves the artwork; Cancel changes nothing.
 */

const steps = (page: Page) => engineEval<number>(page, '(e) => e.active().history.entries().past.length');
const boards = async (page: Page) => (await doc(page)).artboards.map((a) => [a.x, a.y]);
/** the square's translation (it is a top-level object, so this is where it sits on the page) */
const bounds = (page: Page, id: string) => engineEval<{ x: number; y: number }>(page, `(e) => { const m = e.active().doc.nodes['${id}'].transform; return { x: Math.round(m[4]), y: Math.round(m[5]) }; }`);
async function artboardsMenu(page: Page, id: string) {
  await page.getByTestId('menu-object').click();
  await page.locator('.menu-sub', { has: page.getByTestId(`cmd-${id}`) }).locator('.has-sub').hover();
  await page.getByTestId(`cmd-${id}`).click();
}

test('Rearrange Artboards: grid right to left moves the artwork along, undo; a column without the artwork; Cancel', async ({ page }) => {
  await freshApp(page);
  await newDocument(page, 400, 300, 'Arrange');
  await page.getByTestId('menu-object').click();
  await page.locator('.menu-sub', { has: page.getByTestId('cmd-object.artboard.arrange') }).locator('.has-sub').hover();
  await expect(page.getByTestId('cmd-object.artboard.arrange')).toBeDisabled();
  await page.keyboard.press('Escape');

  await tool(page, 'rect');
  await dragWorld(page, 40, 40, 140, 120);
  await tool(page, 'select');
  const rect = nodesOfType(await doc(page), 'path')[0].id;
  await artboardsMenu(page, 'object.artboard.new');
  await artboardsMenu(page, 'object.artboard.new');
  expect(await boards(page)).toEqual([[0, 0], [480, 0], [960, 0]]);
  const r0 = await bounds(page, rect);

  // grid by row, 2 columns, 20 px, right to left: the first artboard (with the square) goes to the right column
  const n0 = await steps(page);
  await artboardsMenu(page, 'object.artboard.arrange');
  const dlg = page.getByTestId('dialog-arrange-artboards');
  await expect(dlg).toBeVisible();
  await dlg.getByTestId('arrange-count').fill('2');
  await dlg.getByTestId('arrange-count').press('Enter');
  await dlg.getByTestId('arrange-spacing').fill('20');
  await dlg.getByTestId('arrange-spacing').press('Enter');
  await dlg.getByTestId('arrange-rtl').check();
  await expect(dlg.getByTestId('arrange-move')).toBeChecked();
  await dlg.getByTestId('arrange-ok').click();
  await expect(dlg).toBeHidden();
  expect(await boards(page)).toEqual([[420, 0], [0, 0], [420, 320]]);
  expect(await bounds(page, rect)).toEqual({ x: r0.x + 420, y: r0.y });
  expect(await steps(page)).toBe(n0 + 1);

  // one undo step restores the artboards and the square
  await page.keyboard.press(`${mod}+z`);
  expect(await boards(page)).toEqual([[0, 0], [480, 0], [960, 0]]);
  expect(await bounds(page, rect)).toEqual(r0);

  // a single column, 40 px, "Move Artwork" off: no column count; the square stays where it is
  await artboardsMenu(page, 'object.artboard.arrange');
  await dlg.getByTestId('arrange-layout').selectOption('column');
  await expect(dlg.getByTestId('arrange-count')).toHaveCount(0);
  await dlg.getByTestId('arrange-spacing').fill('40');
  await dlg.getByTestId('arrange-spacing').press('Enter');
  await dlg.getByTestId('arrange-move').uncheck();
  await dlg.getByTestId('arrange-ok').click();
  expect(await boards(page)).toEqual([[0, 0], [0, 340], [0, 680]]);
  expect(await bounds(page, rect)).toEqual(r0);

  // Cancel changes nothing
  const n1 = await steps(page);
  await artboardsMenu(page, 'object.artboard.arrange');
  await dlg.getByTestId('arrange-layout').selectOption('row');
  await dlg.getByRole('button', { name: /Cancel|取消/ }).click();
  await expect(dlg).toBeHidden();
  expect(await boards(page)).toEqual([[0, 0], [0, 340], [0, 680]]);
  expect(await steps(page)).toBe(n1);
});
