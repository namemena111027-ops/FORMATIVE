import { test, expect, type Page } from '@playwright/test';
import { freshApp, newDocument, tool, clickWorld, engineEval, mod } from './helpers';

/**
 * Character panel options and the type keys (takeover §11.2, shortcut table §7):
 * Ctrl/⌘+Shift+> while typing, Subscript from the Typography panel, Alt+→
 * kerning at the caret, All Caps from the Type menu; pixels, undo, saved.
 */

type Run = { text: string; style: { fontSize: number; kerning: number; caps?: string; position?: string } };
const runs = (page: Page) => engineEval<Run[]>(page, '(e) => { const s = e.active(); return s.doc.nodes[s.textEdit ? s.textEdit.nodeId : s.selection[0]].runs; }');
const steps = (page: Page) => engineEval<number>(page, '(e) => e.active().history.entries().past.length');

/** bounding box of dark pixels in a world rectangle, sampled every `step` units */
const inkBox = (page: Page, x0: number, y0: number, x1: number, y1: number, step = 1) =>
  page.evaluate(([a, b, c, d, st]) => {
    const f = (window as unknown as { __formative: { sample(x: number, y: number): number[] } }).__formative;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (let y = b; y <= d; y += st)
      for (let x = a; x <= c; x += st) {
        const p = f.sample(x, y);
        if (p[0] + p[1] + p[2] < 384) {
          minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y);
        }
      }
    return { minX, minY, maxX, maxY };
  }, [x0, y0, x1, y1, step] as const);

test('type keys while typing, Subscript button, kerning at the caret, All Caps from the menu; pixels, undo, saved', async ({ page }, info) => {
  test.setTimeout(180_000); // pixel scans are slow in WebKit
  await freshApp(page);
  await newDocument(page, 400, 300);
  await engineEval(page, '(e) => e.setColors({ fill: { r: 0, g: 0, b: 0, a: 1 } })');
  await engineEval(page, `(e) => e.store.set((s) => ({ panels: { ...s.panels, typography: { collapsed: false, visible: true } } }))`);
  await tool(page, 'type');
  await clickWorld(page, 40, 150); // the baseline of the first line
  await page.keyboard.type('H2O ace');
  await expect.poll(async () => (await runs(page)).map((r) => r.text).join('')).toBe('H2O ace');

  // select all in the text box; Ctrl/⌘+Shift+> twice: 48 → 52, one undo step
  await page.keyboard.press(`${mod}+a`);
  const before = await steps(page);
  await page.keyboard.press(`${mod}+Shift+Period`);
  await page.keyboard.press(`${mod}+Shift+Period`);
  await expect.poll(async () => (await runs(page)).map((r) => r.style.fontSize)).toEqual([52]);
  expect(await steps(page)).toBe(before + 1);
  expect((await runs(page)).map((r) => r.text).join('')).toBe('H2O ace'); // the keys typed nothing

  // nothing below the baseline yet (no descenders)
  const plain = await inkBox(page, 30, 100, 160, 185);
  expect(plain.maxY).toBeLessThan(155);

  // select the "2" and press the Subscript button of the Typography panel
  await page.keyboard.press('ArrowLeft'); // caret at the start
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Shift+ArrowRight');
  await page.getByTestId('typo-subscript').click();
  // the button did not take the keyboard (checked once, right away: focus coming back later would be a race with the next key)
  expect(await page.evaluate(() => document.activeElement?.getAttribute('data-testid'))).toBe('text-input');
  await expect.poll(async () => (await runs(page)).map((r) => [r.text, r.style.position ?? ''])).toEqual([['H', ''], ['2', 'subscript'], ['O ace', '']]);
  await expect(page.getByTestId('typo-subscript')).toHaveAttribute('aria-pressed', 'true');
  // the 2 is drawn 33.3 % of 52 ≈ 17 px lower: ink now reaches well below the baseline
  await expect.poll(async () => (await inkBox(page, 30, 100, 160, 185)).maxY).toBeGreaterThan(162);

  // caret after the 2 (the keyboard stayed with the text while the button was clicked); Alt+→ three times kerns the pair "2O" by +60/1000 em
  await page.keyboard.press('ArrowRight');
  for (let i = 0; i < 3; i++) await page.keyboard.press('Alt+ArrowRight');
  await expect.poll(async () => (await runs(page)).find((r) => r.text === '2')?.style.kerning).toBe(60);

  // leave editing; Type ▸ All Caps: the lower-case "ace" grows to capitals (the text stays "ace")
  await page.keyboard.press('Escape');
  const lower = await inkBox(page, 150, 90, 390, 160);
  await page.getByTestId('menu-type').click();
  await page.getByTestId('cmd-type.allCaps').click();
  await expect.poll(async () => (await runs(page)).every((r) => r.style.caps === 'allCaps')).toBe(true);
  expect((await runs(page)).map((r) => r.text).join('')).toBe('H2O ace');
  await expect.poll(async () => (await inkBox(page, 150, 90, 390, 160)).minY).toBeLessThan(lower.minY - 4);
  await page.screenshot({ path: info.outputPath('all-caps-subscript.png') });
  // one undo: lower case again
  await page.keyboard.press(`${mod}+z`);
  await expect.poll(async () => (await runs(page)).some((r) => r.style.caps)).toBe(false);
  await page.keyboard.press(`${mod}+Shift+z`);

  // saved and opened again: options kept and drawn
  await page.keyboard.press(`${mod}+s`);
  await expect(page.getByTestId('save-state')).toHaveText(/Saved|已保存/);
  await page.reload();
  await page.getByTestId('project-card').first().locator('.project-thumb').click();
  await expect(page.getByTestId('home')).toBeHidden();
  await engineEval(page, '(e) => { const s = e.active(); e.select(Object.values(s.doc.nodes).filter((n) => n.type === "text").map((n) => n.id)); }');
  expect((await runs(page)).map((r) => [r.text, r.style.position ?? '', r.style.caps ?? ''])).toEqual([['H', '', 'allCaps'], ['2', 'subscript', 'allCaps'], ['O ace', '', 'allCaps']]);
  await expect.poll(async () => (await inkBox(page, 30, 100, 160, 185)).maxY).toBeGreaterThan(162);
});

test('new text in the default workspace is visible: black, not the white shape fill (bug found 2026-12-12)', async ({ page }) => {
  await freshApp(page, { defaults: true });
  await newDocument(page, 400, 300, 'Visible type');
  await tool(page, 'type');
  await clickWorld(page, 60, 150);
  await page.keyboard.type('Hello');
  await page.keyboard.press('Escape');
  const color = await engineEval<{ r: number; g: number; b: number }>(page, '(e) => { const s = e.active(); return Object.values(s.doc.nodes).find((n) => n.type === "text").runs[0].style.color; }');
  expect([color.r, color.g, color.b]).toEqual([0, 0, 0]);
  await expect.poll(async () => (await inkBox(page, 40, 90, 260, 170)).maxY).toBeGreaterThan(0);
});
