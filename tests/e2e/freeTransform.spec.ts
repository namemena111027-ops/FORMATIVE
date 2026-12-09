import { test, expect, type Page } from '@playwright/test';
import { freshApp, newDocument, tool, dragWorld, engineEval, sample, doc, nodesOfType, toScreen, mod } from './helpers';

/**
 * Free Transform tool (takeover §7) with the real mouse and keyboard: E in
 * the Illustrator preset, a corner drag that scales, Ctrl/⌘ on a corner for
 * Free Distort, Perspective Distort from the options bar, checked on the
 * drawn pixels, in the document and through undo.
 */

const steps = (page: Page) => engineEval<number>(page, '(e) => e.active().history.entries().past.length');
const red = async (page: Page, x: number, y: number) => {
  const [r, g, b] = await sample(page, x, y);
  return r > 180 && g < 90 && b < 90;
};
const paper = async (page: Page, x: number, y: number) => {
  const [r, g, b] = await sample(page, x, y);
  return r > 235 && g > 235 && b > 235;
};
/** the rectangle's anchors in world coordinates, rounded */
const anchors = (page: Page, id: string) =>
  engineEval<number[][]>(page, `(e) => { const s = e.active(); const n = s.doc.nodes['${id}']; const m = n.transform; return n.geometry.subpaths[0].points.map((p) => [Math.round(m[0] * p.x + m[2] * p.y + m[4]), Math.round(m[1] * p.x + m[3] * p.y + m[5])]); }`);
/** a drag with small mouse steps, the keys held from before the press to after the release */
async function drag(page: Page, x1: number, y1: number, x2: number, y2: number, keys: string[] = []) {
  const a = await toScreen(page, x1, y1);
  const b = await toScreen(page, x2, y2);
  await page.mouse.move(a.x, a.y);
  for (const k of keys) await page.keyboard.down(k);
  await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps: 10 });
  await page.mouse.up();
  for (const k of keys.reverse()) await page.keyboard.up(k);
}

test('Free Transform: E (Illustrator preset), scale by a corner, Free Distort with Ctrl/⌘, Perspective Distort; one undo step each', async ({ page }) => {
  test.setTimeout(120_000);
  await freshApp(page);
  await newDocument(page, 400, 300, 'Free Transform');
  await tool(page, 'rect');
  await dragWorld(page, 100, 100, 200, 200);
  const id = nodesOfType(await doc(page), 'path')[0].id;
  await engineEval(page, `(e) => { const s = e.active(); s.execute('k', (d) => ({ ...d, nodes: { ...d.nodes, '${id}': { ...d.nodes['${id}'], fills: d.nodes['${id}'].fills.map((f) => ({ ...f, paint: { type: 'solid', color: { r: 220, g: 30, b: 30, a: 1 } } })), strokes: [], rev: d.nodes['${id}'].rev + 1 } } })); }`);
  await engineEval(page, `(e) => e.store.set({ keymap: { preset: 'illustrator', overrides: {} } })`);
  await page.mouse.move(5, 5);
  await page.keyboard.press('e');
  expect(await engineEval<string>(page, '(e) => e.state.tool')).toBe('freeTransform');
  await expect(page.getByTestId('opt-ftMode')).toBeVisible();

  // scale: the bottom-right corner to (260, 240); the top-left stays
  const n0 = await steps(page);
  await drag(page, 200, 200, 260, 240);
  expect(await steps(page)).toBe(n0 + 1);
  expect(await anchors(page, id)).toEqual([[100, 100], [260, 100], [260, 240], [100, 240]]);
  await expect.poll(() => red(page, 250, 230)).toBe(true);
  await page.keyboard.press(`${mod}+z`);
  await expect.poll(() => paper(page, 250, 230)).toBe(true);

  // Free Distort: Ctrl/⌘ on the bottom-right corner drags only that corner
  await drag(page, 200, 200, 280, 260, [mod === 'Meta' ? 'Meta' : 'Control']);
  expect(await steps(page)).toBe(n0 + 1);
  expect(await anchors(page, id)).toEqual([[100, 100], [200, 100], [280, 260], [100, 200]]);
  // inside the new triangle-ish part, outside the old square; the far side of the diagonal stays empty
  await expect.poll(() => red(page, 230, 220)).toBe(true);
  expect(await paper(page, 120, 240)).toBe(true);
  await page.keyboard.press(`${mod}+z`);
  await expect.poll(() => paper(page, 230, 220)).toBe(true);

  // Perspective Distort from the options bar: the top-left corner pulled right narrows the top edge on both ends
  await page.getByTestId('opt-ftMode').selectOption('perspective');
  await drag(page, 100, 100, 125, 101);
  expect(await anchors(page, id)).toEqual([[125, 100], [175, 100], [200, 200], [100, 200]]);
  await expect.poll(() => paper(page, 110, 110)).toBe(true);
  expect(await paper(page, 190, 110)).toBe(true);
  expect(await red(page, 150, 110)).toBe(true);
  expect(await red(page, 105, 195)).toBe(true);
  expect(await steps(page)).toBe(n0 + 1);
});
