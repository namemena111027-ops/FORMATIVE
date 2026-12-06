import { test, expect, type Page } from '@playwright/test';
import { freshApp, newDocument, tool, clickWorld, dragWorld, engineEval, sample, toScreen, mod } from './helpers';
import { parsePng } from '../helpers/images';

/**
 * Align panel (takeover §14): a click on a selected object makes it the key
 * object (thick outline); Align To switches to it; the others align to it and
 * are spaced from it by a typed gap while it stays; clicking it again cancels
 * it. Distribute Objects by edges. Pixels, document and undo.
 */

const GREEN = [0, 120, 0];
const rgb = async (page: Page, x: number, y: number) => (await sample(page, x, y)).slice(0, 3);
const isGreen = async (page: Page, x: number, y: number) => JSON.stringify(await rgb(page, x, y)) === JSON.stringify(GREEN);

/**
 * How many screen pixels a selection outline covers across a vertical edge at
 * one height: pixels that are neither the green fill nor the white artboard
 * (a 3 px line covers 3–4 pixels, a 1 px line 1–2, depending on where it
 * falls between pixels).
 */
async function outlineWidth(page: Page, worldX: number, worldY: number): Promise<number> {
  const p = await toScreen(page, worldX, worldY);
  const img = parsePng(await page.screenshot({ scale: 'css' }));
  const y = Math.round(p.y);
  let n = 0;
  for (let x = Math.round(p.x) - 6; x <= Math.round(p.x) + 6; x++) {
    const o = (y * img.width + x) * img.channels;
    const c = [img.data[o], img.data[o + 1], img.data[o + 2]].join();
    if (c !== GREEN.join() && c !== '255,255,255') n++;
  }
  return n;
}

test('key object: click a selected object, align to it, space from it by 10 px, cancel it; distribute top edges', async ({ page }) => {
  await freshApp(page);
  await newDocument(page, 400, 300, 'Key object');
  await engineEval(page, '(e) => e.setColors({ fill: { r: 0, g: 120, b: 0, a: 1 }, stroke: null })');
  await tool(page, 'rect');
  await dragWorld(page, 40, 20, 80, 60); // A
  await dragWorld(page, 150, 120, 210, 150); // B
  await dragWorld(page, 260, 200, 300, 280); // C
  await engineEval(page, `(e) => e.store.set((s) => ({ panels: { ...s.panels, align: { collapsed: false, visible: true } } }))`);
  await expect(page.getByTestId('align-panel')).toBeVisible();
  await tool(page, 'select');
  await page.keyboard.press(`${mod}+a`);
  await expect.poll(() => engineEval<number>(page, '(e) => e.active().selection.length')).toBe(3);
  await expect(page.getByTestId('align-to')).toHaveValue('selection');
  await expect(page.getByTestId('align-gap-auto')).toBeVisible(); // no key object: the spacing is automatic

  // a click (no drag) on B, which is selected: B becomes the key object, the selection stays
  await clickWorld(page, 180, 135);
  await expect(page.getByTestId('align-to')).toHaveValue('keyObject');
  expect(await engineEval<number>(page, '(e) => e.active().selection.length')).toBe(3);
  await page.mouse.move(5, 5);
  // its outline is thick, the other selected objects' are thin
  await expect.poll(() => outlineWidth(page, 150, 135)).toBeGreaterThanOrEqual(3);
  expect(await outlineWidth(page, 260, 240)).toBeLessThanOrEqual(2);

  // Align left: A and C move to B's left edge (x 150); B does not move
  const steps = await engineEval<number>(page, '(e) => e.active().history.entries().past.length');
  await page.getByTestId('align-left').click();
  await expect.poll(() => isGreen(page, 152, 40)).toBe(true);
  expect(await rgb(page, 147, 40)).toEqual([255, 255, 255]);
  expect(await isGreen(page, 152, 240)).toBe(true);
  expect(await isGreen(page, 152, 135)).toBe(true);
  expect(await isGreen(page, 208, 135)).toBe(true); // B is still 150–210

  // Distribute Spacing (vertical) with 10 px: B (y 120–150) stays, A ends at 110, C starts at 160
  await page.getByTestId('align-gap').fill('10');
  await page.getByTestId('align-gap').press('Enter');
  await page.getByTestId('align-spaceV').click();
  await expect.poll(() => isGreen(page, 160, 72)).toBe(true); // A: 70–110
  expect(await rgb(page, 160, 66)).toEqual([255, 255, 255]);
  expect(await isGreen(page, 160, 108)).toBe(true);
  expect(await rgb(page, 160, 114)).toEqual([255, 255, 255]);
  expect(await isGreen(page, 160, 162)).toBe(true); // C: 160–240
  expect(await rgb(page, 160, 155)).toEqual([255, 255, 255]);
  expect(await engineEval<number>(page, '(e) => e.active().history.entries().past.length')).toBe(steps + 2);

  // undo both: everything is back where it was drawn
  await page.keyboard.press(`${mod}+z`);
  await page.keyboard.press(`${mod}+z`);
  await expect.poll(() => isGreen(page, 42, 40)).toBe(true);
  expect(await isGreen(page, 262, 240)).toBe(true);

  // a second click on B cancels the key object: Align To goes back to the selection, the gap to Auto
  await clickWorld(page, 180, 135);
  await expect(page.getByTestId('align-to')).toHaveValue('selection');
  await expect(page.getByTestId('align-gap-auto')).toBeVisible();

  // Distribute Objects ▸ top edges: A (top 20) and C (top 200) stay, B's top goes to 110
  await page.getByTestId('align-distTop').click();
  await expect.poll(() => isGreen(page, 180, 112)).toBe(true);
  expect(await rgb(page, 180, 108)).toEqual([255, 255, 255]);
  expect(await isGreen(page, 42, 22)).toBe(true);
  expect(await isGreen(page, 262, 202)).toBe(true);
});
