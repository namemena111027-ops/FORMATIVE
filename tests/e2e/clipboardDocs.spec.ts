import { test, expect, type Page } from '@playwright/test';
import { freshApp, newDocument, tool, clickWorld, dragWorld, engineEval, mod } from './helpers';
import { buildTestFont, TEST_FAMILY } from '../helpers/otTestFont';

/**
 * Copy in one document, paste in another (gap audit, bug found 2026-12-10):
 * text set in a font imported into the first document keeps that font (the
 * font file comes along and is embedded), and an object linked to a global
 * swatch stays linked (the swatch comes along). One undo step removes it all.
 */

type Info = { fonts: string[]; swatches: Array<{ id: string; name: string; global?: boolean }>; links: string[]; texts: number };
const info = (page: Page) =>
  engineEval<Info>(page, `(e) => { const d = e.active().doc; return {
    fonts: Object.values(d.assets).filter((a) => a.kind === 'font').map((a) => a.fontFamily),
    swatches: d.swatches.map((s) => ({ id: s.id, name: s.name, global: s.global })),
    links: Object.values(d.nodes).filter((n) => n.type === 'path').map((n) => n.fills[0]?.paint.swatchId ?? '-'),
    texts: Object.values(d.nodes).filter((n) => n.type === 'text').length }; }`);
/** dark pixels of the composited document in a world rectangle (every 2 units) */
const ink = (page: Page, x0: number, x1: number, y0: number, y1: number) =>
  page.evaluate(([a, b, c, d]) => {
    const f = (window as unknown as { __formative: { sample(x: number, y: number): number[] } }).__formative;
    let n = 0;
    for (let y = c; y <= d; y += 2) for (let x = a; x <= b; x += 2) {
      const p = f.sample(x, y);
      if (p[0] + p[1] + p[2] < 384) n++;
    }
    return n;
  }, [x0, x1, y0, y1] as const);

test('paste into another document keeps an imported font and a global swatch link; one undo step', async ({ page }) => {
  test.setTimeout(90_000);
  await freshApp(page);
  await newDocument(page, 400, 300, 'Source');
  await page.getByTestId('file-font').setInputFiles({ name: `${TEST_FAMILY}.otf`, mimeType: 'font/otf', buffer: Buffer.from(buildTestFont()) });
  await expect.poll(async () => (await info(page)).fonts).toContain(TEST_FAMILY);
  await engineEval(page, '(e) => e.setColors({ fill: { r: 0, g: 0, b: 0, a: 1 } })');
  await tool(page, 'type');
  await clickWorld(page, 40, 200);
  await page.keyboard.type('fia');
  await page.keyboard.press(`${mod}+a`);
  await page.getByTestId('font-family').fill(TEST_FAMILY);
  await page.getByTestId('font-family').press('Enter');
  await page.getByTestId('font-size').fill('100');
  await page.getByTestId('font-size').press('Enter');
  await page.keyboard.press('Escape');
  // the test font's glyphs are solid rectangles: this much ink is the imported font, a fallback font draws far less
  await expect.poll(() => ink(page, 30, 160, 100, 240)).toBeGreaterThan(400);
  const sourceInk = await ink(page, 30, 160, 100, 240);

  // a rectangle linked to a global swatch made in the Swatches panel
  await engineEval(page, '(e) => e.setColors({ fill: { r: 200, g: 0, b: 0, a: 1 } })');
  await tool(page, 'rect');
  await dragWorld(page, 220, 40, 320, 140);
  const rectId = await engineEval<string>(page, '(e) => e.active().selection[0]');
  const panel = page.getByTestId('swatches-panel');
  if (!(await panel.isVisible())) await page.locator('.panel-toggle', { hasText: /^(Swatches|色票)$/ }).click();
  await engineEval(page, '(e) => e.select([])');
  await panel.getByTestId('swatch-add').click();
  const editor = panel.getByTestId('swatch-editor');
  await editor.getByTestId('swatch-name').fill('Brand');
  await editor.getByTestId('swatch-name').press('Enter');
  await editor.getByTestId('swatch-global').check();
  const k = (await engineEval<number>(page, '(e) => e.active().doc.swatches.length')) - 1;
  await engineEval(page, `(e) => e.select(['${rectId}'])`);
  await panel.getByTestId(`swatch-${k}`).click();
  const src = await info(page);
  const brand = src.swatches.find((s) => s.name === 'Brand')!;
  expect(brand.global).toBe(true);
  expect(src.links).toEqual([brand.id]);

  await tool(page, 'select');
  await page.keyboard.press(`${mod}+a`);
  await page.keyboard.press(`${mod}+c`);
  await newDocument(page, 400, 300, 'Target');
  const n0 = await engineEval<number>(page, '(e) => e.active().history.entries().past.length');
  const before = await info(page);
  expect(before.fonts).toEqual([]);
  await page.keyboard.press(`${mod}+Shift+v`);

  const after = await info(page);
  expect(after.texts).toBe(1);
  expect(after.fonts).toEqual([TEST_FAMILY]);
  expect(after.swatches.filter((s) => s.name === 'Brand')).toEqual([brand]);
  expect(after.links).toEqual([brand.id]);
  // the pasted text is drawn with the imported font, at the same place (Paste in Place)
  await expect.poll(() => ink(page, 30, 160, 100, 240)).toBe(sourceInk);
  expect(await engineEval<number>(page, '(e) => e.active().history.entries().past.length')).toBe(n0 + 1);

  // one undo removes the objects, the font and the swatch it brought
  await page.keyboard.press(`${mod}+z`);
  expect(await info(page)).toEqual(before);
});
