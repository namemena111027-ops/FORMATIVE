import { test, expect, type Page } from '@playwright/test';
import { freshApp, newDocument, clickWorld, engineEval, doc, nodesOfType, mod, exactView } from './helpers';

/**
 * Curvature tool: continuing the selected open path from either end
 * (takeover §5.2) with the real mouse and keyboard. A click on the last
 * anchor (no drag) continues from it: each click adds an anchor (Alt: a
 * corner), one undo step each; Escape stops; a click on the first anchor
 * continues from the start (the path keeps its direction); a click on the
 * other end closes the path.
 */

type Pt = { x: number; y: number; inX: number; inY: number; outX: number; outY: number; kind: string };
type Sub = { closed: boolean; points: Pt[] };
const sub = (page: Page, id: string) => engineEval<Sub>(page, `(e) => e.active().doc.nodes['${id}'].geometry.subpaths[0]`);
const steps = (page: Page) => engineEval<number>(page, '(e) => e.active().history.entries().past.length');
const at = (p: Pt) => [Math.round(p.x), Math.round(p.y)];

test('Curvature tool continues the selected open path from its last and first anchors, Alt corner, closes on the other end; undo', async ({ page }) => {
  test.setTimeout(90_000);
  await freshApp(page);
  await newDocument(page, 400, 300, 'Curvature continue');
  await exactView(page, 2);
  await page.getByTestId('tool-pen').click({ button: 'right' });
  await page.getByTestId('tool-curvature').click();
  for (const [x, y] of [[80, 200], [150, 80], [220, 200]]) await clickWorld(page, x, y);
  await page.keyboard.press('Escape');
  const id = nodesOfType(await doc(page), 'path')[0].id;
  const before = await sub(page, id);
  expect(before.points.map(at)).toEqual([[80, 200], [150, 80], [220, 200]]);

  // a click on the last anchor starts continuing (no change, no undo step)
  const n0 = await steps(page);
  await clickWorld(page, 220, 200);
  expect(await steps(page)).toBe(n0);
  await clickWorld(page, 290, 80);
  let sp = await sub(page, id);
  expect(sp.points.map(at)).toEqual([[80, 200], [150, 80], [220, 200], [290, 80]]);
  // the old end is now a smooth anchor between two neighbours
  expect(sp.points[2].kind).toBe('smooth');
  expect(sp.points[2].outX - sp.points[2].x).toBeCloseTo((290 - 150) / 6, 0);
  expect(await steps(page)).toBe(n0 + 1);
  // Alt: a corner with no handles
  await page.keyboard.down('Alt');
  await clickWorld(page, 340, 220);
  await page.keyboard.up('Alt');
  sp = await sub(page, id);
  expect(sp.points).toHaveLength(5);
  expect(sp.points[4]).toMatchObject({ x: 340, y: 220, inX: 340, inY: 220, kind: 'corner' });
  expect(await steps(page)).toBe(n0 + 2);
  expect(nodesOfType(await doc(page), 'path')).toHaveLength(1);

  // Escape stops; then the first anchor: continue from the start, the order is kept
  await page.keyboard.press('Escape');
  await clickWorld(page, 80, 200);
  await clickWorld(page, 40, 100);
  sp = await sub(page, id);
  expect(sp.points.map(at)).toEqual([[40, 100], [80, 200], [150, 80], [220, 200], [290, 80], [340, 220]]);
  expect(sp.closed).toBe(false);

  // a click on the other end closes the path
  await clickWorld(page, 340, 220);
  sp = await sub(page, id);
  expect(sp.closed).toBe(true);
  expect(sp.points).toHaveLength(6);
  expect(await steps(page)).toBe(n0 + 4);
  expect(nodesOfType(await doc(page), 'path')).toHaveLength(1);

  // four undo steps: back to the curve as drawn
  for (let i = 0; i < 4; i++) await page.keyboard.press(`${mod}+z`);
  expect(await sub(page, id)).toEqual(before);
});
