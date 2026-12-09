import { test, expect, type Page } from '@playwright/test';
import { freshApp, newDocument, tool, clickWorld, engineEval, sample, doc, nodesOfType, mod } from './helpers';

/**
 * Stroke arrowheads (takeover §9): Appearance ▸ stroke options ▸ start and end
 * arrowheads, swap, scale and tip placement. Checked on the drawn pixels, in
 * the document and through undo.
 */

const blue = async (page: Page, x: number, y: number) => {
  const [r, g, b] = await sample(page, x, y);
  return b > 150 && r < 90 && g < 90;
};
const white = async (page: Page, x: number, y: number) => (await sample(page, x, y)).slice(0, 3).every((v) => v > 235);
const steps = (page: Page) => engineEval<number>(page, '(e) => e.active().history.entries().past.length');

test('arrowheads: a triangle beyond the end, then at the end; a circle at the start; swap; 200 %; one undo step each', async ({ page }) => {
  test.setTimeout(120_000);
  await freshApp(page);
  await newDocument(page, 400, 300, 'Arrows');
  await tool(page, 'pen');
  await clickWorld(page, 100, 150);
  await clickWorld(page, 300, 150);
  await page.keyboard.press('Escape');
  const id = nodesOfType(await doc(page), 'path')[0].id;
  await engineEval(page, `(e) => { const s = e.active(); const n = s.doc.nodes['${id}']; s.execute('k', (d) => ({ ...d, nodes: { ...d.nodes, [n.id]: { ...n, fills: [], strokes: n.strokes.map((st) => ({ ...st, paint: { type: 'solid', color: { r: 0, g: 0, b: 200, a: 1 } } })), rev: n.rev + 1 } } })); e.select(['${id}']); }`);
  await page.getByTestId('stroke-width-0').fill('4');
  await page.getByTestId('stroke-width-0').press('Enter');
  await page.getByTestId('stroke-swatch-0').click();
  await expect(page.getByTestId('stroke-arrowheads-0')).toBeVisible();
  // no heads yet: the scale and placement fields are not shown, swap is disabled
  await expect(page.getByTestId('stroke-arrowEndScale-0')).toHaveCount(0);
  await expect(page.getByTestId('stroke-arrowSwap-0')).toBeDisabled();
  expect(await white(page, 306, 150)).toBe(true);
  expect(await white(page, 300, 156)).toBe(true);

  // End ▸ Triangle, tip extended beyond the end: tip at x 316 (4 widths), 10 px wide at its base (x 296)
  let n0 = await steps(page);
  await page.getByTestId('stroke-arrowEnd-0').selectOption('triangle');
  await expect.poll(() => blue(page, 312, 150)).toBe(true);
  expect(await blue(page, 300, 156)).toBe(true); // a wing, 6 px from a 4 px line
  expect(await white(page, 319, 150)).toBe(true);
  expect(await steps(page)).toBe(n0 + 1);
  await expect(page.getByTestId('stroke-arrowPlacement-0')).toHaveValue('extend');

  // tip at the end of the path: everything right of x 300 is empty again, the head sits on the line
  await page.getByTestId('stroke-arrowPlacement-0').selectOption('atEnd');
  await expect.poll(() => white(page, 304, 150)).toBe(true);
  expect(await blue(page, 296, 150)).toBe(true);
  expect(await blue(page, 285, 155)).toBe(true);

  // Start ▸ Circle, radius 2 widths (8 px); with the tip at the end its front is on the start point (x 100)
  await page.getByTestId('stroke-arrowStart-0').selectOption('circle');
  await expect.poll(() => blue(page, 108, 157)).toBe(true);
  expect(await blue(page, 101, 150)).toBe(true);
  expect(await white(page, 97, 150)).toBe(true);

  // swap: the triangle points out of the start, the circle sits on the end
  n0 = await steps(page);
  await page.getByTestId('stroke-arrowSwap-0').click();
  await expect(page.getByTestId('stroke-arrowStart-0')).toHaveValue('triangle');
  await expect(page.getByTestId('stroke-arrowEnd-0')).toHaveValue('circle');
  await expect.poll(() => blue(page, 292, 157)).toBe(true);
  expect(await blue(page, 110, 153)).toBe(true);
  expect(await white(page, 108, 157)).toBe(true);
  expect(await steps(page)).toBe(n0 + 1);

  // end scale 200 %: the circle's radius is 16 px, centred 16 px inside the end
  await page.getByTestId('stroke-arrowEndScale-0').fill('200');
  await page.getByTestId('stroke-arrowEndScale-0').press('Enter');
  await expect.poll(() => blue(page, 284, 165)).toBe(true);
  const st = await engineEval<unknown>(page, `(e) => { const s = e.active().doc.nodes['${id}'].strokes[0]; return [s.arrowStart, s.arrowEnd, s.arrowPlacement]; }`);
  expect(st).toEqual([{ shape: 'triangle', scale: 1 }, { shape: 'circle', scale: 2 }, 'atEnd']);

  // undo the scale and the swap: the circle is back on the start
  await page.keyboard.press(`${mod}+z`);
  await page.keyboard.press(`${mod}+z`);
  await expect.poll(() => blue(page, 108, 157)).toBe(true);
  expect(await white(page, 284, 165)).toBe(true);
  await expect(page.getByTestId('stroke-arrowStart-0')).toHaveValue('circle');
});
