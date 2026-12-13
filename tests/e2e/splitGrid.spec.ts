/**
 * The workflow from the reference recording, with the real mouse and menus:
 * draw a rectangle, Object ▸ Path ▸ Split Into Grid (rows, columns, gutter,
 * live preview, Add Guides), merge two cells with the Shape Builder, fill
 * the merged shape black from the Control bar. Checked on the document and
 * on the drawn pixels; undo steps one change at a time.
 */
import { test, expect, type Page } from '@playwright/test';
import { doc, dragWorld, engineEval, exactView, freshApp, newDocument, nodesOfType, sample, tool, clickWorld } from './helpers';

const paths = async (page: Page) => nodesOfType(await doc(page), 'path').length;
const steps = (page: Page) => engineEval<number>(page, '(e) => e.active().history.entries().past.length');
const isBlack = async (page: Page, x: number, y: number) => {
  const [r, g, b] = await sample(page, x, y);
  return r < 40 && g < 40 && b < 40;
};

async function setField(page: Page, id: string, v: string) {
  const f = page.getByTestId(id);
  await f.fill(v);
  await f.press('Tab');
}

test('rectangle → Split Into Grid (preview, guides) → Shape Builder merge → fill black; undo', async ({ page }) => {
  await freshApp(page);
  await newDocument(page, 400, 300, 'Grid');
  // 200 % with a whole-pixel pan: the mouse lands on whole document units, so the rectangle is 300 × 200
  await exactView(page, 2);
  await tool(page, 'rect');
  await dragWorld(page, 50, 50, 350, 250);
  await tool(page, 'select');
  expect(await paths(page)).toBe(1);

  // Object ▸ Path ▸ Split Into Grid…
  await page.getByTestId('menu-object').click();
  await page.getByTestId('menu-pop-object').getByRole('menuitem', { name: /^(Path|路徑)$/ }).hover();
  await page.getByTestId('cmd-object.splitGrid').click();
  const dlg = page.getByTestId('dialog-split-grid');
  await expect(dlg).toBeVisible();
  // the totals start as the rectangle's size; changing the number keeps the total
  await expect(page.getByTestId('split-row-total')).toHaveValue(/^200/);
  await expect(page.getByTestId('split-col-total')).toHaveValue(/^300/);
  await setField(page, 'split-row-gutter', '0');
  await setField(page, 'split-col-gutter', '0');
  await setField(page, 'split-row-count', '2');
  await setField(page, 'split-col-count', '3');
  await expect(page.getByTestId('split-row-size')).toHaveValue(/^100/);
  await expect(page.getByTestId('split-col-size')).toHaveValue(/^100/);
  // The field that takes focus shows the new size even when focus moves before the change is
  // drawn: Tab does that in Firefox under Playwright, and moving focus from a script does it in
  // every browser. It stays all selected, so typing replaces the number.
  const colSize = page.getByTestId('split-col-size');
  await page.getByTestId('split-col-count').fill('4');
  await colSize.evaluate((el: HTMLElement) => el.focus());
  await expect(colSize).toBeFocused();
  await expect(colSize).toHaveValue(/^75/);
  expect(await colSize.evaluate((el: HTMLInputElement) => [el.selectionStart, el.selectionEnd, el.value.length])).toEqual([0, 2, 2]);
  await setField(page, 'split-col-count', '3');
  await expect(colSize).toHaveValue(/^100/);

  // preview shows the cells; turning it off puts the rectangle back
  const s0 = await steps(page);
  await page.getByTestId('split-preview').check();
  await expect.poll(() => paths(page)).toBe(6);
  await page.getByTestId('split-preview').uncheck();
  await expect.poll(() => paths(page)).toBe(1);
  await page.getByTestId('split-add-guides').check();
  // an impossible size is refused before OK
  await setField(page, 'split-row-size', '-5');
  await expect(page.getByTestId('split-error')).toBeVisible();
  await expect(page.getByTestId('split-ok')).toBeDisabled();
  await setField(page, 'split-row-total', '200');
  await expect(page.getByTestId('split-error')).toHaveCount(0);
  const guides0 = await engineEval<number>(page, '(e) => e.active().doc.guides.length');
  await page.getByTestId('split-ok').click();
  await expect(dlg).toBeHidden();
  expect(await paths(page)).toBe(6);
  expect(await steps(page)).toBe(s0 + 1);
  expect(await engineEval<number>(page, '(e) => e.active().doc.guides.length')).toBe(guides0 + 4 + 3);
  expect(await engineEval<number>(page, '(e) => e.active().selection.length')).toBe(6);

  // Shape Builder: drag from the first cell into the second → one shape
  await tool(page, 'shapeBuilder');
  await dragWorld(page, 100, 100, 200, 100, 10);
  expect(await paths(page)).toBe(5);
  expect(await steps(page)).toBe(s0 + 2);

  // select the merged shape and fill it black from the Control bar
  // (a click on an object that is already part of the selection keeps the whole selection, for dragging:
  // click empty canvas first)
  await tool(page, 'select');
  await clickWorld(page, 380, 285);
  expect(await engineEval<number>(page, '(e) => e.active().selection.length')).toBe(0);
  await clickWorld(page, 150, 100);
  expect(await engineEval<number>(page, '(e) => e.active().selection.length')).toBe(1);
  await expect(page.getByTestId('ctl-selection')).toBeVisible();
  const black = await engineEval<string | null>(
    page,
    `(e) => (e.active().doc.swatches.find((w) => w.color && w.color.r === 0 && w.color.g === 0 && w.color.b === 0) || {}).id || null`,
  );
  expect(black).not.toBeNull();
  await page.getByTestId('ctl-fill').click();
  await page.getByTestId(`ctl-fill-swatch-${black}`).click();
  await page.keyboard.press('Escape');
  await expect.poll(() => isBlack(page, 150, 100)).toBe(true);
  // the merged shape covers both cells; the third cell is not black
  await expect.poll(() => isBlack(page, 120, 120)).toBe(true);
  await expect.poll(() => isBlack(page, 300, 100)).toBe(false);
  expect(await steps(page)).toBe(s0 + 3);

  // undo: fill, merge, split, one at a time
  await page.keyboard.press('Control+z');
  await expect.poll(() => isBlack(page, 150, 100)).toBe(false);
  await page.keyboard.press('Control+z');
  expect(await paths(page)).toBe(6);
  await page.keyboard.press('Control+z');
  expect(await paths(page)).toBe(1);
});
