import { test, expect, type Page } from '@playwright/test';
import { freshApp, newDocument, tool, clickWorld, engineEval, sample, doc, nodesOfType, mod } from './helpers';

/**
 * Calligraphic brushes (takeover §10, format v17) through the Appearance
 * panel's stroke options: Brush ▸ Calligraphic, the nib's angle and
 * roundness; checked on the drawn pixels, by clicking the painted area, in
 * the SVG export, through undo and after saving and reopening.
 */

const blue = async (page: Page, x: number, y: number) => {
  const [r, g, b] = await sample(page, x, y);
  return b > 150 && r < 90 && g < 90;
};
const white = async (page: Page, x: number, y: number) => (await sample(page, x, y)).slice(0, 3).every((v) => v > 235);
const steps = (page: Page) => engineEval<number>(page, '(e) => e.active().history.entries().past.length');
const brush = (page: Page, id: string) => engineEval<unknown>(page, `(e) => e.active().doc.nodes['${id}'].strokes[0].brush ?? null`);

async function setField(page: Page, testId: string, v: string) {
  await page.getByTestId(testId).fill(v);
  await page.getByTestId(testId).press('Enter');
}

test('calligraphic brush: a flat nib draws a line thin, turned upright wide; angle and roundness; hit, SVG, undo, save and reopen', async ({ page }) => {
  test.setTimeout(120_000);
  await freshApp(page);
  await newDocument(page, 400, 300, 'Calligraphy');
  await tool(page, 'pen');
  await clickWorld(page, 100, 150);
  await clickWorld(page, 300, 150);
  await page.keyboard.press('Escape');
  const id = nodesOfType(await doc(page), 'path')[0].id;
  await engineEval(page, `(e) => { const s = e.active(); const n = s.doc.nodes['${id}']; s.execute('k', (d) => ({ ...d, nodes: { ...d.nodes, [n.id]: { ...n, fills: [], strokes: n.strokes.map((st) => ({ ...st, paint: { type: 'solid', color: { r: 0, g: 0, b: 200, a: 1 } } })), rev: n.rev + 1 } } })); e.select(['${id}']); }`);
  await setField(page, 'stroke-width-0', '30');
  await page.getByTestId('stroke-swatch-0').click();
  // a basic stroke: 30 px thick, butt ends; no nib fields
  await expect.poll(() => blue(page, 200, 160)).toBe(true);
  await expect(page.getByTestId('stroke-brushType-0')).toHaveValue('basic');
  await expect(page.getByTestId('stroke-brushAngle-0')).toHaveCount(0);

  // Brush ▸ Calligraphic: one undo step, the nib fields appear (45°, 30 %)
  const n0 = await steps(page);
  await page.getByTestId('stroke-brushType-0').selectOption('calligraphic');
  expect(await brush(page, id)).toEqual({ type: 'calligraphic', angle: 45, roundness: 0.3 });
  expect(await steps(page)).toBe(n0 + 1);
  await expect(page.getByTestId('stroke-brushAngle-0')).toHaveValue('45');

  // a flat nib (10 %) lying along the line: 3 px thick, the nib's 15 px half-length beyond each end
  await setField(page, 'stroke-brushAngle-0', '0');
  await setField(page, 'stroke-brushRoundness-0', '10');
  expect(await brush(page, id)).toEqual({ type: 'calligraphic', angle: 0, roundness: 0.1 });
  await expect.poll(() => white(page, 200, 156)).toBe(true);
  expect(await blue(page, 200, 150)).toBe(true);
  expect(await blue(page, 312, 150)).toBe(true);
  expect(await white(page, 318, 150)).toBe(true);

  // turned upright: the same line is 30 px thick, and the ends are only 1.5 px past the path
  await setField(page, 'stroke-brushAngle-0', '90');
  await expect.poll(() => blue(page, 200, 162)).toBe(true);
  expect(await white(page, 200, 168)).toBe(true);
  expect(await white(page, 305, 150)).toBe(true);

  // the painted area is what a click hits: 12 px off the line selects it, 20 px does not
  await tool(page, 'select');
  await engineEval(page, '(e) => e.select([])');
  await clickWorld(page, 200, 162);
  expect(await engineEval<string[]>(page, '(e) => e.active().selection')).toEqual([id]);
  await engineEval(page, '(e) => e.select([])');
  await clickWorld(page, 200, 172);
  expect(await engineEval<string[]>(page, '(e) => e.active().selection')).toEqual([]);
  await engineEval(page, `(e) => e.select(['${id}'])`);

  // SVG: a filled outline in the stroke colour, no 30 px stroke
  await page.keyboard.press(`${mod}+Shift+e`);
  await page.getByTestId('export-format').selectOption('svg');
  const dl = page.waitForEvent('download');
  await page.getByTestId('do-export').click();
  const svg = Buffer.concat(await (await (await dl).createReadStream())!.toArray()).toString('utf8');
  expect(svg).toMatch(/<path d="M[^"]+" fill="rgb\(0,0,200\)"\/>/);
  expect(svg).not.toContain('stroke-width="30"');
  await page.keyboard.press('Escape');

  // undo back to the basic stroke, then redo the brush
  const brushed = await brush(page, id);
  for (let i = 0; i < 10 && (await brush(page, id)) !== null; i++) await page.keyboard.press(`${mod}+z`);
  expect(await brush(page, id)).toBeNull();
  await expect.poll(() => blue(page, 200, 160)).toBe(true);
  expect(await white(page, 305, 150)).toBe(true);
  for (let i = 0; i < 10 && JSON.stringify(await brush(page, id)) !== JSON.stringify(brushed); i++) await page.keyboard.press(`${mod}+Shift+z`);
  expect(await brush(page, id)).toEqual(brushed);

  // save and reopen
  await page.keyboard.press(`${mod}+s`);
  await expect(page.getByTestId('save-state')).toHaveText(/Saved|已保存/);
  await page.reload();
  await page.getByTestId('project-card').first().locator('.project-thumb').click();
  await expect(page.getByTestId('home')).toBeHidden();
  await expect.poll(() => engineEval<number>(page, '(e) => e.active().doc.formatVersion')).toBeGreaterThanOrEqual(17);
  expect(await brush(page, id)).toEqual({ type: 'calligraphic', angle: 90, roundness: 0.1 });
  await expect.poll(() => blue(page, 200, 162)).toBe(true);
  expect(await white(page, 200, 168)).toBe(true);
});
