import { test, expect, type Page } from '@playwright/test';
import { freshApp, newDocument, tool, dragWorld, engineEval, sample, doc, nodesOfType, mod } from './helpers';

/**
 * Gradient midpoints (takeover §9.3, format v16) through the Appearance
 * panel's gradient editor: drag the diamond between two stops, type its
 * location, reverse the gradient; checked on the drawn pixels, in the
 * document, in the SVG export, through undo and after saving and reopening.
 */

const grey = async (page: Page, x: number, y: number) => (await sample(page, x, y))[0];
const stops = (page: Page, id: string) => engineEval<Array<{ offset: number; midpoint?: number }>>(page, `(e) => e.active().doc.nodes['${id}'].fills[0].paint.stops.map((s) => ({ offset: s.offset, ...(s.midpoint !== undefined ? { midpoint: s.midpoint } : {}) }))`);
const steps = (page: Page) => engineEval<number>(page, '(e) => e.active().history.entries().past.length');

test('Gradient midpoints: drag the diamond, type its location, reverse; pixels, SVG, undo, save and reopen', async ({ page }) => {
  test.setTimeout(120_000);
  await freshApp(page);
  await newDocument(page, 400, 200, 'Midpoints');
  await tool(page, 'rect');
  await dragWorld(page, 0, 0, 400, 200);
  const id = nodesOfType(await doc(page), 'path')[0].id;
  // a black-to-white linear gradient across the whole rectangle, no stroke
  await engineEval(page, `(e) => { const s = e.active(); s.execute('k', (d) => ({ ...d, nodes: { ...d.nodes, '${id}': { ...d.nodes['${id}'], fills: [{ id: 'gf', enabled: true, opacity: 1, paint: { type: 'linear', x1: 0, y1: 100, x2: 400, y2: 100, stops: [{ offset: 0, color: { r: 0, g: 0, b: 0, a: 1 } }, { offset: 1, color: { r: 255, g: 255, b: 255, a: 1 } }] } }], strokes: [], rev: d.nodes['${id}'].rev + 1 } } })); e.select(['${id}']); }`);
  await tool(page, 'select');
  // straight blend: half grey in the middle
  await expect.poll(async () => Math.abs((await grey(page, 200, 100)) - 128) < 6).toBe(true);

  // open the fill's paint editor in the Appearance panel
  await page.getByTestId('fill-swatch-0').click();
  const diamond = page.getByTestId('grad-mid-0');
  await expect(diamond).toBeVisible();

  // drag the diamond to a quarter of the way: the half-grey point moves to x = 100
  const bar = await page.getByTestId('grad-bar').boundingBox();
  const d = await diamond.boundingBox();
  const n0 = await steps(page);
  await page.mouse.move(d!.x + d!.width / 2, d!.y + d!.height / 2);
  await page.mouse.down();
  await page.mouse.move(bar!.x + bar!.width * 0.25, d!.y + d!.height / 2, { steps: 6 });
  await page.mouse.up();
  const m = (await stops(page, id))[0].midpoint!;
  expect(Math.abs(m - 0.25)).toBeLessThan(0.02);
  expect(await steps(page)).toBe(n0 + 1);
  await expect.poll(async () => Math.abs((await grey(page, 100 * (m / 0.25), 100)) - 128) < 8).toBe(true);
  // past the midpoint the blend is lighter than a straight one would be
  expect(await grey(page, 200, 100)).toBeGreaterThan(160);

  // type the location: 13 % is the least the panel allows (as in Illustrator)
  await page.getByTestId('grad-mid-location').fill('5');
  await page.getByTestId('grad-mid-location').press('Enter');
  expect((await stops(page, id))[0].midpoint).toBeCloseTo(0.13, 6);
  await page.getByTestId('grad-mid-location').fill('75');
  await page.getByTestId('grad-mid-location').press('Enter');
  expect((await stops(page, id))[0].midpoint).toBeCloseTo(0.75, 6);
  await expect.poll(async () => Math.abs((await grey(page, 300, 100)) - 128) < 8).toBe(true);

  // the SVG export carries the curve as in-between stops (the format has no midpoints)
  await page.keyboard.press(`${mod}+Shift+e`);
  await page.getByTestId('export-format').selectOption('svg');
  const dl = page.waitForEvent('download');
  await page.getByTestId('do-export').click();
  const svg = Buffer.concat(await (await (await dl).createReadStream())!.toArray()).toString('utf8');
  expect(svg).toContain('<linearGradient');
  expect((svg.match(/<stop /g) ?? []).length).toBeGreaterThan(10);

  // reverse: the half-grey point moves to x = 100 and the midpoint is mirrored
  await page.getByTestId('grad-stop-0').click();
  const n1 = await steps(page);
  await page.getByTestId('grad-reverse').click();
  expect((await stops(page, id))[0].midpoint).toBeCloseTo(0.25, 6);
  await expect.poll(async () => Math.abs((await grey(page, 100, 100)) - 128) < 8).toBe(true);
  // reversing is its own undo step, even right after typing
  expect(await steps(page)).toBe(n1 + 1);
  await page.keyboard.press(`${mod}+z`);
  await expect.poll(async () => Math.abs((await grey(page, 300, 100)) - 128) < 8).toBe(true);
  expect((await stops(page, id))[0].midpoint).toBeCloseTo(0.75, 6);

  // save and reopen
  await page.keyboard.press(`${mod}+s`);
  await expect(page.getByTestId('save-state')).toHaveText(/Saved|已保存/);
  await page.reload();
  await page.getByTestId('project-card').first().locator('.project-thumb').click();
  await expect(page.getByTestId('home')).toBeHidden();
  await expect.poll(() => engineEval<number>(page, '(e) => e.active().doc.formatVersion')).toBeGreaterThanOrEqual(16);
  expect((await stops(page, id))[0].midpoint).toBeCloseTo(0.75, 6);
  await expect.poll(async () => Math.abs((await grey(page, 300, 100)) - 128) < 8).toBe(true);
});
