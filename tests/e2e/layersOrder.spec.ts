import { test, expect, type Page } from '@playwright/test';
import { freshApp, newDocument, tool, dragWorld, engineEval, toScreen, sample, mod } from './helpers';
import { parsePng } from '../helpers/images';

/**
 * Layers panel order = document order = what the canvas draws (gap audit §E).
 * Reordering and regrouping by dragging rows in the Layers panel must change
 * the stacking on screen and in the composited document the same way, with
 * one undo step per drop.
 */

async function rect(page: Page, x1: number, y1: number, x2: number, y2: number, color: { r: number; g: number; b: number }) {
  await engineEval(page, `(e) => e.setColors({ fill: { r: ${color.r}, g: ${color.g}, b: ${color.b}, a: 1 } })`);
  await tool(page, 'rect');
  await dragWorld(page, x1, y1, x2, y2);
}
async function rename(page: Page, from: string, to: string) {
  await page.locator(`[data-testid="layer-row"][data-name="${from}"]`).first().dblclick();
  const input = page.locator('.layer-row input.rename');
  await input.fill(to);
  await input.press('Enter');
  await expect(page.locator(`[data-testid="layer-row"][data-name="${to}"]`)).toHaveCount(1);
}
/** row names top to bottom, as the panel shows them */
const rows = (page: Page) => page.getByTestId('layer-row').evaluateAll((els) => els.map((e) => e.getAttribute('data-name')));
/** names in document order inside the parent of `name` (the Layers panel lists front first, so it is reversed) */
const docOrder = (page: Page, parentName?: string) =>
  engineEval<string[]>(page, `(e) => { const d = e.active().doc; const p = ${parentName ? `Object.values(d.nodes).find((n) => n.name === '${parentName}').id` : 'd.rootId'}; return d.nodes[p].children.map((id) => d.nodes[id].name); }`);
/** the colour on screen at a world point (from a real screenshot) and in the composited document */
async function colourAt(page: Page, x: number, y: number) {
  await page.mouse.move(5, 5);
  const p = await toScreen(page, x, y);
  const img = parsePng(await page.screenshot({ scale: 'css' }));
  const o = (p.y * img.width + p.x) * img.channels;
  return { screen: [img.data[o], img.data[o + 1], img.data[o + 2]], doc: (await sample(page, x, y)).slice(0, 3) };
}
const isRed = (c: number[]) => c[0] > 200 && c[1] < 60 && c[2] < 60;
const isBlue = (c: number[]) => c[2] > 200 && c[0] < 60 && c[1] < 60;
async function dragRow(page: Page, from: string, to: string, where: 'above' | 'below' | 'inside') {
  const a = (await page.locator(`[data-testid="layer-row"][data-name="${from}"]`).boundingBox())!;
  const b = (await page.locator(`[data-testid="layer-row"][data-name="${to}"]`).boundingBox())!;
  const fy = where === 'above' ? 0.15 : where === 'below' ? 0.85 : 0.5;
  await page.mouse.move(a.x + a.width * 0.6, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(a.x + a.width * 0.6, (a.y + b.y) / 2 + 2, { steps: 4 });
  await page.mouse.move(b.x + b.width * 0.6, b.y + b.height * fy, { steps: 6 });
  await page.mouse.up();
}

test('Layers panel: dragging rows reorders and regroups what the canvas draws; panel, document and pixels agree; one undo step each', async ({ page }) => {
  await freshApp(page);
  await newDocument(page, 600, 500, 'Layer order');
  await rect(page, 100, 100, 300, 300, { r: 230, g: 20, b: 20 });
  await rename(page, 'Rectangle', 'Red');
  await rect(page, 200, 200, 400, 400, { r: 20, g: 20, b: 230 });
  await rename(page, 'Rectangle', 'Blue');

  // created later = in front: the panel lists it first, the document last, and the overlap is blue
  expect(await rows(page)).toEqual(['Blue', 'Red']);
  expect(await docOrder(page)).toEqual(['Red', 'Blue']);
  let c = await colourAt(page, 250, 250);
  expect(isBlue(c.screen) && isBlue(c.doc)).toBe(true);

  // drag Red above Blue: Red comes to the front everywhere
  const before = await engineEval<number>(page, '(e) => e.active().history.entries().past.length');
  await dragRow(page, 'Red', 'Blue', 'above');
  expect(await rows(page)).toEqual(['Red', 'Blue']);
  expect(await docOrder(page)).toEqual(['Blue', 'Red']);
  c = await colourAt(page, 250, 250);
  expect(isRed(c.screen) && isRed(c.doc)).toBe(true);
  expect(await engineEval<number>(page, '(e) => e.active().history.entries().past.length')).toBe(before + 1);

  // undo puts it back, on screen too
  await page.keyboard.press(`${mod}+z`);
  expect(await rows(page)).toEqual(['Blue', 'Red']);
  c = await colourAt(page, 250, 250);
  expect(isBlue(c.screen) && isBlue(c.doc)).toBe(true);

  // Object ▸ Arrange agrees with the panel: Bring to Front on Red
  await page.locator('[data-testid="layer-row"][data-name="Red"]').click();
  await page.keyboard.press(`${mod}+Shift+BracketRight`);
  expect(await rows(page)).toEqual(['Red', 'Blue']);
  c = await colourAt(page, 250, 250);
  expect(isRed(c.screen) && isRed(c.doc)).toBe(true);

  // a group, then drag Red into it below Blue: nested order follows the drop
  await page.locator('[data-testid="layer-row"][data-name="Blue"]').click();
  await page.keyboard.press(`${mod}+g`);
  const group = await engineEval<string>(page, `(e) => { const d = e.active().doc; return Object.values(d.nodes).find((n) => n.type === 'group' && n.id !== d.rootId).name; }`);
  await dragRow(page, 'Red', 'Blue', 'below');
  expect(await docOrder(page, group)).toEqual(['Red', 'Blue']);
  expect(await rows(page)).toEqual([group, 'Blue', 'Red']);
  c = await colourAt(page, 250, 250);
  expect(isBlue(c.screen) && isBlue(c.doc)).toBe(true);

  // hiding a row hides it on the canvas
  await page.locator('[data-testid="layer-row"][data-name="Blue"] [data-testid="layer-visibility"]').click();
  c = await colourAt(page, 250, 250);
  expect(isRed(c.screen) && isRed(c.doc)).toBe(true);
});

test('Layers panel: Alt+click on an eye shows only that layer; again restores the others', async ({ page }) => {
  await freshApp(page);
  await newDocument(page, 600, 500, 'Solo');
  await rect(page, 100, 100, 300, 300, { r: 230, g: 20, b: 20 });
  await rename(page, 'Rectangle', 'Red');
  await rect(page, 200, 200, 400, 400, { r: 20, g: 20, b: 230 });
  await rename(page, 'Rectangle', 'Blue');
  const eye = (name: string) => page.locator(`[data-testid="layer-row"][data-name="${name}"] [data-testid="layer-visibility"]`);
  // Alt+click Red's eye: only Red shows, also where Blue covered it
  await eye('Red').click({ modifiers: ['Alt'] });
  let c = await colourAt(page, 250, 250);
  expect(isRed(c.screen) && isRed(c.doc)).toBe(true);
  c = await colourAt(page, 350, 350);
  expect(isBlue(c.screen)).toBe(false);
  // again: Blue is back in front
  await eye('Red').click({ modifiers: ['Alt'] });
  c = await colourAt(page, 250, 250);
  expect(isBlue(c.screen) && isBlue(c.doc)).toBe(true);
});
