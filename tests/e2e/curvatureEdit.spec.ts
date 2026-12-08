import { test, expect, type Page } from '@playwright/test';
import { freshApp, newDocument, clickWorld, dragWorld, toScreen, engineEval, doc, nodesOfType, mod } from './helpers';

/**
 * Curvature tool editing the selected path (takeover §5.2) with the real
 * mouse and keyboard: drag an anchor (it and its smooth neighbours re-curve,
 * the ends stay), click the path to add a point (the shape stays), double-
 * click it to make a corner, Delete removes it; each gesture one undo step;
 * a click away from the path still starts a new curve.
 */

type Pt = { x: number; y: number; inX: number; inY: number; outX: number; outY: number; kind: string };
const anchors = (page: Page, id: string) => engineEval<Pt[]>(page, `(e) => e.active().doc.nodes['${id}'].geometry.subpaths[0].points`);
const steps = (page: Page) => engineEval<number>(page, '(e) => e.active().history.entries().past.length');

test('Curvature tool edits the selected path: drag an anchor, add a point, make it a corner, delete it; undo; a new curve elsewhere', async ({ page }) => {
  test.setTimeout(120_000);
  await freshApp(page);
  await newDocument(page, 400, 300, 'Curvature edit');
  await page.getByTestId('tool-pen').click({ button: 'right' });
  await page.getByTestId('tool-curvature').click();
  for (const [x, y] of [[50, 200], [150, 80], [250, 200], [350, 80]]) await clickWorld(page, x, y);
  await page.keyboard.press('Escape');
  const id = nodesOfType(await doc(page), 'path')[0].id;
  expect(await engineEval<string[]>(page, '(e) => e.active().selection')).toEqual([id]);
  const before = await anchors(page, id);

  // drag the third anchor down: one undo step; it and its neighbours re-curve, the ends stay
  let n0 = await steps(page);
  await dragWorld(page, 250, 200, 250, 260);
  let pts = await anchors(page, id);
  expect(pts).toHaveLength(4);
  expect(pts[2].x).toBeCloseTo(250, 0);
  expect(pts[2].y).toBeCloseTo(260, 0);
  expect(await steps(page)).toBe(n0 + 1);
  // the second anchor's out handle is a sixth of the chord from (50, 200) to (250, 260)
  expect(pts[1].outX).toBeCloseTo(150 + 200 / 6, 0);
  expect(pts[1].outY).toBeCloseTo(80 + 60 / 6, 0);
  expect(pts[0]).toEqual(before[0]);
  expect(pts[3]).toEqual(before[3]);

  // click on the first segment: a smooth point is added there, the shape does not change
  const onCurve = await engineEval<{ x: number; y: number }>(page, `(e) => { const p = e.active().doc.nodes['${id}'].geometry.subpaths[0].points; const a = p[0], b = p[1], t = 0.5, u = 1 - t; return { x: u*u*u*a.x + 3*u*u*t*a.outX + 3*u*t*t*b.inX + t*t*t*b.x, y: u*u*u*a.y + 3*u*u*t*a.outY + 3*u*t*t*b.inY + t*t*t*b.y }; }`);
  n0 = await steps(page);
  await clickWorld(page, onCurve.x, onCurve.y);
  pts = await anchors(page, id);
  expect(pts).toHaveLength(5);
  expect(Math.hypot(pts[1].x - onCurve.x, pts[1].y - onCurve.y)).toBeLessThan(1.5);
  expect(pts[1].kind).toBe('smooth');
  expect(await steps(page)).toBe(n0 + 1);

  // double-click it: a corner with no handles, one more step
  n0 = await steps(page);
  const q = await toScreen(page, pts[1].x, pts[1].y);
  await page.mouse.dblclick(q.x, q.y);
  pts = await anchors(page, id);
  expect(pts).toHaveLength(5);
  expect(pts[1].kind).toBe('corner');
  expect([pts[1].inX, pts[1].outX]).toEqual([pts[1].x, pts[1].x]);
  expect(await steps(page)).toBe(n0 + 1);

  // Delete removes the selected point
  await page.keyboard.press('Delete');
  pts = await anchors(page, id);
  expect(pts).toHaveLength(4);
  expect(nodesOfType(await doc(page), 'path')).toHaveLength(1);

  // undo the delete, the corner, the added point and the drag
  for (let i = 0; i < 4; i++) await page.keyboard.press(`${mod}+z`);
  expect(await anchors(page, id)).toEqual(before);

  // a click away from the path starts a new curve
  await page.keyboard.press('Escape');
  await clickWorld(page, 60, 40);
  await clickWorld(page, 160, 30);
  await page.keyboard.press('Escape');
  expect(nodesOfType(await doc(page), 'path')).toHaveLength(2);
});
