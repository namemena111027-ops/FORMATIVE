import { test, expect, type Page } from '@playwright/test';
import { freshApp, newDocument, tool, clickWorld, engineEval, sample, command, mod } from './helpers';
import { buildTestFont, TEST_FAMILY } from '../helpers/otTestFont';

/**
 * OpenType panel and Glyphs panel (format v10; takeover §11.2): Fractions
 * with the bundled Inter file; ligatures, a stylistic set, an alternate from
 * the Glyphs panel and a glyph inserted from it with an imported font whose
 * glyphs are rectangles of known sizes (tests/helpers/otTestFont.ts).
 * Pixels, undo, saved and reopened.
 */

type Run = { text: string; style: { features?: string[]; fontFamily: string } };
const runs = (page: Page) => engineEval<Run[]>(page, '(e) => { const s = e.active(); const n = Object.values(s.doc.nodes).find((x) => x.type === "text"); return n ? n.runs : []; }');
const black = async (page: Page, x: number, y: number) => (await sample(page, x, y)).slice(0, 3).every((v) => v < 60);
const white = async (page: Page, x: number, y: number) => (await sample(page, x, y)).slice(0, 3).every((v) => v > 200);

/** dark pixels in a world rectangle (every 2 units) */
const inkCount = (page: Page, x0: number, x1: number, y0: number, y1: number) =>
  page.evaluate(([a, b, c, d]) => {
    const f = (window as unknown as { __formative: { sample(x: number, y: number): number[] } }).__formative;
    let n = 0;
    for (let y = c; y <= d; y += 2) for (let x = a; x <= b; x += 2) {
      const p = f.sample(x, y);
      if (p[0] + p[1] + p[2] < 384) n++;
    }
    return n;
  }, [x0, x1, y0, y1] as const);

/** lowest dark pixel in a world rectangle */
const inkBottom = (page: Page, x0: number, x1: number, y0: number, y1: number) =>
  page.evaluate(([a, b, c, d]) => {
    const f = (window as unknown as { __formative: { sample(x: number, y: number): number[] } }).__formative;
    let maxY = -Infinity;
    for (let y = c; y <= d; y++) for (let x = a; x <= b; x++) {
      const p = f.sample(x, y);
      if (p[0] + p[1] + p[2] < 384) maxY = Math.max(maxY, y);
    }
    return maxY;
  }, [x0, x1, y0, y1] as const);

test('Fractions with the bundled Inter: the fraction is set narrower; one undo step', async ({ page }) => {
  await freshApp(page);
  await newDocument(page, 400, 300);
  await engineEval(page, '(e) => e.setColors({ fill: { r: 0, g: 0, b: 0, a: 1 } })');
  await tool(page, 'type');
  await clickWorld(page, 40, 150); // baseline of the first line
  await page.keyboard.type('1/2');
  await page.keyboard.press('Escape');
  await expect.poll(async () => (await runs(page)).map((r) => r.text).join('')).toBe('1/2');
  // 48 px Inter: "1/2" set as three full-size characters ends near x 106; as a fraction near x 81
  await expect.poll(() => inkCount(page, 86, 110, 100, 152)).toBeGreaterThan(20);

  await command(page, 'window.panel.opentype');
  await expect(page.getByTestId('opentype-panel')).toBeVisible();
  await expect(page.getByTestId('ot-status')).toContainText('Inter');
  // Inter has fractions but no ligatures or swashes: those toggles cannot be switched on
  await expect(page.getByTestId('ot-frac')).toBeEnabled();
  await expect(page.getByTestId('ot-swsh')).toBeDisabled();
  const steps = await engineEval<number>(page, '(e) => e.active().history.entries().past.length');
  await page.getByTestId('ot-frac').click();
  await expect(page.getByTestId('ot-frac')).toHaveAttribute('aria-pressed', 'true');
  expect((await runs(page))[0].style.features).toEqual(['frac']);
  expect(await engineEval<number>(page, '(e) => e.active().history.entries().past.length')).toBe(steps + 1);
  // the fraction (numerator, fraction slash, denominator) is narrower than the three characters
  await expect.poll(() => inkCount(page, 86, 110, 100, 152)).toBe(0);
  expect(await inkCount(page, 41, 82, 100, 152)).toBeGreaterThan(20);
  await page.keyboard.press(`${mod}+z`);
  await expect.poll(() => inkCount(page, 86, 110, 100, 152)).toBeGreaterThan(20);
});

test('imported font: ligature and stylistic set from the OpenType panel, an alternate and a glyph from the Glyphs panel; saved and reopened', async ({ page }) => {
  test.setTimeout(120_000);
  await freshApp(page);
  await newDocument(page, 400, 300);
  await page.getByTestId('file-font').setInputFiles({ name: `${TEST_FAMILY}.otf`, mimeType: 'font/otf', buffer: Buffer.from(buildTestFont()) });
  await expect.poll(async () => Object.values((await engineEval<{ assets: Record<string, { kind: string; fontFamily?: string }> }>(page, '(e) => e.active().doc')).assets).some((a) => a.kind === 'font' && a.fontFamily === TEST_FAMILY)).toBe(true);
  await engineEval(page, '(e) => e.setColors({ fill: { r: 0, g: 0, b: 0, a: 1 } })');
  await tool(page, 'type');
  await clickWorld(page, 40, 200);
  await page.keyboard.type('fia');
  await page.keyboard.press(`${mod}+a`);
  await page.getByTestId('font-family').fill(TEST_FAMILY);
  await page.getByTestId('font-family').press('Enter');
  await page.getByTestId('font-size').fill('100');
  await page.getByTestId('font-size').press('Enter');
  await expect.poll(async () => (await runs(page))[0]?.style.fontFamily).toBe(TEST_FAMILY);
  await page.keyboard.press('Escape');
  // at 100 px: f is 70 px tall at x 45–65, i 50 px at 75–85, a 45 px at 95–135, all standing on the baseline B
  await expect.poll(() => inkBottom(page, 50, 60, 150, 290)).toBeGreaterThan(200);
  const B = (await inkBottom(page, 50, 60, 150, 290)) + 1;
  expect(await black(page, 55, B - 60)).toBe(true);
  expect(await white(page, 55, B - 80)).toBe(true);
  expect(await black(page, 110, B - 35)).toBe(true);

  // OpenType panel ▸ Standard Ligatures: f + i become the 90 px tall f_i
  await command(page, 'window.panel.opentype');
  await expect(page.getByTestId('ot-status')).toContainText(TEST_FAMILY);
  await expect(page.getByTestId('ot-liga')).toBeEnabled();
  await expect(page.getByTestId('ot-frac')).toBeDisabled(); // the test font has no fractions
  await page.getByTestId('ot-liga').click();
  await expect.poll(() => black(page, 55, B - 80)).toBe(true);
  expect(await black(page, 80, B - 80)).toBe(true); // one glyph across both letters
  // Stylistic Set 2: the a becomes the 25 px tall a.ss02
  await page.getByTestId('ot-ss02').check();
  await expect.poll(() => white(page, 110, B - 35)).toBe(true);
  expect(await black(page, 110, B - 10)).toBe(true);
  expect((await runs(page)).map((r) => r.style.features)).toEqual([['liga', 'ss02']]);

  // Glyphs panel ▸ Alternates for Current Selection: select the "a" in the text, use the stylistic alternate (65 px tall)
  await command(page, 'window.panel.glyphs');
  await expect(page.getByTestId('glyphs-panel')).toBeVisible();
  await tool(page, 'type');
  await clickWorld(page, 130, B - 10); // in the text, on the "a"
  await expect(page.getByTestId('text-input')).toBeFocused();
  await page.keyboard.press('End');
  await page.keyboard.press('Shift+ArrowLeft');
  // the caret is where the selection was extended to (start is the anchor)
  await expect.poll(() => engineEval<number[]>(page, '(e) => [e.active().textEdit.start, e.active().textEdit.end]')).toEqual([3, 2]);
  await page.getByTestId('glyphs-show').selectOption('alternates');
  await expect(page.getByTestId('glyph-alt-ss02')).toHaveAttribute('aria-pressed', 'true');
  await page.getByTestId('glyph-alt-salt').click();
  await expect.poll(async () => (await runs(page)).map((r) => [r.text, r.style.features])).toEqual([['fi', ['liga', 'ss02']], ['a', ['liga', 'salt']]]);
  await expect.poll(() => black(page, 110, B - 55)).toBe(true);

  // Entire Font: click the "o" to insert it at the insertion point (with a selection the glyph would replace it)
  await clickWorld(page, 138, B - 10); // back in the text, after the "a"
  await expect(page.getByTestId('text-input')).toBeFocused();
  await page.keyboard.press('End');
  await expect.poll(() => engineEval<number[]>(page, '(e) => [e.active().textEdit.start, e.active().textEdit.end]')).toEqual([3, 3]);
  await page.getByTestId('glyphs-show').selectOption('font');
  await page.getByTestId('glyphs-search').fill('o');
  await page.getByTestId('glyph-006F').click();
  await expect.poll(async () => (await runs(page)).map((r) => r.text).join('')).toBe('fiao');
  await page.keyboard.press('Escape');

  // saved and opened again: the features are kept and drawn from the embedded font
  await page.keyboard.press(`${mod}+s`);
  await expect(page.getByTestId('save-state')).toHaveText(/Saved|已保存/);
  await page.reload();
  await page.getByTestId('project-card').first().locator('.project-thumb').click();
  await expect(page.getByTestId('home')).toBeHidden();
  await expect.poll(() => engineEval<number>(page, '(e) => e.active().doc.formatVersion')).toBeGreaterThanOrEqual(10);
  // the inserted "o" took the style of the character before it
  expect((await runs(page)).map((r) => [r.text, r.style.features])).toEqual([['fi', ['liga', 'ss02']], ['ao', ['liga', 'salt']]]);
  await expect.poll(() => black(page, 55, B - 80)).toBe(true);
  expect(await black(page, 110, B - 55)).toBe(true);
});
