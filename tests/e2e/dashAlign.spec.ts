import { test, expect, type Page } from '@playwright/test';
import { freshApp, newDocument, tool, clickWorld, engineEval, exactView, sample, doc, nodesOfType, mod } from './helpers';

/**
 * Stroke ▸ Dash alignment (takeover §9.1, format v18): "Align dashes to
 * corners and path ends, adjusting lengths to fit" against the exact
 * pattern, on a square drawn with the pen (start top left, clockwise);
 * checked on the drawn pixels, in the SVG export, through undo and after
 * saving and reopening.
 *
 * The square is 200 × 100 with a [20, 10] pattern, 8 px thick, butt caps.
 * Exact: along the right side (arc length 200–300) the dashes are at
 * 210–230, 240–260, 270–290. Aligned: 200 / 30 → 7 repeats on the long
 * sides, 100 / 30 → 3 on the short ones (dashes 22.2 long, 11.1 either side
 * of each corner), so the right side has dashes at 0–11.1, 22.2–44.4,
 * 55.6–77.8 and 88.9–100 from its top.
 */

const blue = async (page: Page, x: number, y: number) => {
  const [r, g, b] = await sample(page, x, y);
  return b > 150 && r < 90 && g < 90;
};
const white = async (page: Page, x: number, y: number) => (await sample(page, x, y)).slice(0, 3).every((v) => v > 235);
const steps = (page: Page) => engineEval<number>(page, '(e) => e.active().history.entries().past.length');
// absent means the exact pattern
const align = (page: Page, id: string) => engineEval<string>(page, `(e) => e.active().doc.nodes['${id}'].strokes[0].dashAlign ?? 'exact'`);

test('dash alignment: dashes fitted to the corners of a square; SVG, undo, save and reopen', async ({ page }) => {
  test.setTimeout(120_000);
  await freshApp(page);
  await newDocument(page, 400, 300, 'Dashes');
  // 200 % with a whole-pixel pan: the pen clicks land on whole document units, so the square is exactly
  // 200 × 100 and the exact pattern ends on the top-right corner (a side a fraction short would carry the
  // last dash round the corner and draw its join)
  await exactView(page, 2);
  await tool(page, 'pen');
  for (const [x, y] of [[60, 60], [260, 60], [260, 160], [60, 160], [60, 60]] as const) await clickWorld(page, x, y);
  await page.keyboard.press('Escape');
  const id = nodesOfType(await doc(page), 'path')[0].id;
  expect(await engineEval<boolean>(page, `(e) => e.active().doc.nodes['${id}'].geometry.subpaths[0].closed`)).toBe(true);
  await engineEval(page, `(e) => { const s = e.active(); const n = s.doc.nodes['${id}']; s.execute('k', (d) => ({ ...d, nodes: { ...d.nodes, [n.id]: { ...n, fills: [], strokes: n.strokes.map((st) => ({ ...st, cap: 'butt', join: 'miter', paint: { type: 'solid', color: { r: 0, g: 0, b: 200, a: 1 } } })), rev: n.rev + 1 } } })); e.select(['${id}']); }`);
  await page.getByTestId('stroke-width-0').fill('8');
  await page.getByTestId('stroke-width-0').press('Enter');
  await page.getByTestId('stroke-swatch-0').click();

  // no pattern: no alignment choice
  await expect(page.getByTestId('stroke-dashAlign-0')).toHaveCount(0);
  await page.getByTestId('stroke-dash-0').fill('20 10');
  await page.getByTestId('stroke-dash-0').press('Tab');
  await expect(page.getByTestId('stroke-dashAlign-0')).toHaveValue('exact');
  await expect(page.getByTestId('stroke-dashOffset-0')).toBeVisible();

  // exact: the pattern from the start, a gap at the top of the right side, a dash just below it
  await expect.poll(() => white(page, 260, 65)).toBe(true);
  expect(await white(page, 260, 95)).toBe(true);
  expect(await blue(page, 260, 110)).toBe(true);
  expect(await white(page, 263, 57)).toBe(true); // the top dash ends at the corner: no join drawn

  // aligned: one undo step; a dash centred on the corner, in one piece (the miter is drawn); the right side's dashes moved
  const n0 = await steps(page);
  await page.getByTestId('stroke-dashAlign-0').selectOption('corners');
  expect(await align(page, id)).toBe('corners');
  expect(await steps(page)).toBe(n0 + 1);
  await expect.poll(() => blue(page, 260, 65)).toBe(true);
  expect(await blue(page, 263, 57)).toBe(true);
  expect(await blue(page, 260, 95)).toBe(true);
  expect(await white(page, 260, 110)).toBe(true);
  // every corner has a dash on it
  for (const [x, y] of [[60, 60], [260, 160], [60, 160]] as const) expect(await blue(page, x, y)).toBe(true);
  // the offset does not apply to fitted dashes: its field goes
  await expect(page.getByTestId('stroke-dashOffset-0')).toHaveCount(0);

  // SVG: the dashes themselves (4 corners + 6 + 2 + 6 + 2 along the sides), no dash array
  await page.keyboard.press(`${mod}+Shift+e`);
  await page.getByTestId('export-format').selectOption('svg');
  const dl = page.waitForEvent('download');
  await page.getByTestId('do-export').click();
  const svg = Buffer.concat(await (await (await dl).createReadStream())!.toArray()).toString('utf8');
  expect(svg).not.toContain('stroke-dasharray');
  const d = svg.match(/<path d="([^"]+)" fill="none" stroke="rgb\(0,0,200\)"/)?.[1] ?? '';
  expect(d.match(/M/g)).toHaveLength(20);
  await page.keyboard.press('Escape');

  // undo back to the exact pattern, redo
  await page.keyboard.press(`${mod}+z`);
  expect(await align(page, id)).toBe('exact');
  await expect.poll(() => white(page, 260, 65)).toBe(true);
  await page.keyboard.press(`${mod}+Shift+z`);
  expect(await align(page, id)).toBe('corners');

  // save and reopen
  await page.keyboard.press(`${mod}+s`);
  await expect(page.getByTestId('save-state')).toHaveText(/Saved|已保存/);
  await page.reload();
  await page.getByTestId('project-card').first().locator('.project-thumb').click();
  await expect(page.getByTestId('home')).toBeHidden();
  await expect.poll(() => engineEval<number>(page, '(e) => e.active().doc.formatVersion')).toBeGreaterThanOrEqual(18);
  expect(await align(page, id)).toBe('corners');
  await expect.poll(() => blue(page, 260, 65)).toBe(true);
  expect(await white(page, 260, 110)).toBe(true);

  // dots: a [0, 25] pattern with round caps draws a round dot on every corner (on the right side: every 25, from the top)
  await engineEval(page, `(e) => { const s = e.active(); const n = s.doc.nodes['${id}']; s.execute('k', (d) => ({ ...d, nodes: { ...d.nodes, [n.id]: { ...n, strokes: n.strokes.map((st) => ({ ...st, cap: 'round', dash: [0, 25] })), rev: n.rev + 1 } } })); }`);
  await expect.poll(() => blue(page, 260, 60)).toBe(true);
  for (const [x, y] of [[60, 60], [260, 160], [60, 160], [260, 85], [262, 110]] as const) expect(await blue(page, x, y)).toBe(true);
  expect(await white(page, 260, 72)).toBe(true);
  expect(await white(page, 260, 98)).toBe(true);
});
