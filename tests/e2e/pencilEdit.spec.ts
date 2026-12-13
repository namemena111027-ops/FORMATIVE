import { test, expect, type Page } from '@playwright/test';
import { freshApp, newDocument, toScreen, engineEval, sample, doc, nodesOfType, mod } from './helpers';

/**
 * Pencil ▸ Edit selected paths and Alt straight lines (takeover §5.3), with
 * the real mouse and keyboard: extend the selected path from its end, redraw
 * a stretch of it, a straight run with Alt, the option off; checked in the
 * document, on the drawn pixels and through undo.
 */

const dark = async (page: Page, x: number, y: number) => (await sample(page, x, y)).slice(0, 3).every((v) => v < 90);
const white = async (page: Page, x: number, y: number) => (await sample(page, x, y)).slice(0, 3).every((v) => v > 235);
const steps = (page: Page) => engineEval<number>(page, '(e) => e.active().history.entries().past.length');
type Pt = { x: number; y: number; inX: number; inY: number; outX: number; outY: number };
const anchors = (page: Page, id: string) => engineEval<Pt[]>(page, `(e) => e.active().doc.nodes['${id}'].geometry.subpaths[0].points`);

/** drag the pencil through world points; `altFrom`: hold Alt from that point on */
async function draw(page: Page, pts: Array<[number, number]>, altFrom = Infinity) {
  const a = await toScreen(page, pts[0][0], pts[0][1]);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  for (let i = 1; i < pts.length; i++) {
    if (i === altFrom) await page.keyboard.down('Alt');
    const q = await toScreen(page, pts[i][0], pts[i][1]);
    await page.mouse.move(q.x, q.y);
  }
  await page.mouse.up();
  if (altFrom < pts.length) await page.keyboard.up('Alt');
}
const line = (x0: number, y0: number, x1: number, y1: number, n = 30, bump = 0): Array<[number, number]> =>
  Array.from({ length: n + 1 }, (_, i) => [x0 + ((x1 - x0) * i) / n, y0 + ((y1 - y0) * i) / n + bump * Math.sin((Math.PI * i) / n)]);

test('Pencil edits the selected path: extend from its end, redraw a stretch, Alt for a straight run; the option off draws anew', async ({ page }) => {
  test.setTimeout(120_000);
  await freshApp(page);
  await newDocument(page, 500, 400, 'Pencil edit');
  // the strokes these pixel checks were written for (new paths default to 1 pt)
  await engineEval(page, '(e) => e.store.set({ strokeWidth: 2 })');
  await page.mouse.move(5, 5);
  await page.keyboard.press('n');
  await expect(page.getByTestId('opt-pencil-edit')).toBeChecked();

  // a first stroke: a new path, selected
  await draw(page, line(50, 200, 200, 200));
  let paths = nodesOfType(await doc(page), 'path');
  expect(paths).toHaveLength(1);
  const id = paths[0].id;
  expect(await engineEval<string[]>(page, '(e) => e.active().selection')).toEqual([id]);

  // from its end: the same path goes on, one undo step
  let n0 = await steps(page);
  await draw(page, line(202, 200, 350, 120));
  paths = nodesOfType(await doc(page), 'path');
  expect(paths).toHaveLength(1);
  expect(await steps(page)).toBe(n0 + 1);
  let pts = await anchors(page, id);
  expect(Math.hypot(pts[0].x - 50, pts[0].y - 200)).toBeLessThan(1);
  expect(Math.hypot(pts[pts.length - 1].x - 350, pts[pts.length - 1].y - 120)).toBeLessThan(2);
  await expect.poll(() => dark(page, 275, 160)).toBe(true);

  // start and end on it: the stretch between is redrawn as a bump
  n0 = await steps(page);
  await draw(page, line(100, 200, 160, 200, 30, 70));
  expect(nodesOfType(await doc(page), 'path')).toHaveLength(1);
  expect(await steps(page)).toBe(n0 + 1);
  await expect.poll(() => dark(page, 130, 270)).toBe(true);
  expect(await white(page, 130, 200)).toBe(true);
  expect(await dark(page, 75, 200)).toBe(true);
  expect(await dark(page, 185, 200)).toBe(true);

  // from the other end with Alt held part-way: the last run is an exact straight line to where the mouse is released
  await draw(page, [...line(350, 120, 380, 100, 6), [420, 60], [470, 330]], 7);
  pts = await anchors(page, id);
  const last = pts[pts.length - 1];
  expect(last.x).toBeCloseTo(470, 0);
  expect(last.y).toBeCloseTo(330, 0);
  expect([last.inX, last.inY]).toEqual([last.x, last.y]);
  expect(await white(page, 420, 60)).toBe(true); // where the mouse passed with Alt held
  await expect.poll(() => dark(page, 425, 215)).toBe(true); // on the straight run from (380, 100)

  // undo the straight run and the redraw
  await page.keyboard.press(`${mod}+z`);
  await page.keyboard.press(`${mod}+z`);
  await expect.poll(() => white(page, 130, 270)).toBe(true);
  expect(await dark(page, 130, 200)).toBe(true);

  // Edit selected paths off: the same kind of stroke from the end draws a second path
  await page.getByTestId('opt-pencil-edit').uncheck();
  await draw(page, line(352, 120, 450, 120));
  expect(nodesOfType(await doc(page), 'path')).toHaveLength(2);
});
