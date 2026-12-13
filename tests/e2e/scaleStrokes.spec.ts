import { test, expect, type Page } from '@playwright/test';
import { freshApp, newDocument, tool, dragWorld, engineEval, sample, doc, nodesOfType, mod, command } from './helpers';

/**
 * "Scale Strokes & Effects" (takeover §7) through the Properties panel and
 * the Scale dialog: off, scaling a square with a 10 px stroke and a drop
 * shadow by its corner handle keeps the stroke 10 px and the shadow offset
 * on the page (the stored values are halved for a 2× scale); one undo step
 * puts everything back; the W field and the Scale dialog honour it too; on,
 * the stroke grows with the object as before. Off is the default, as in the
 * owner's design.
 */

type St = { w: number; m: number[]; dx: number };
const state = (page: Page, id: string) => engineEval<St>(page, `(e) => { const n = e.active().doc.nodes['${id}']; return { w: n.strokes[0].width, m: n.transform, dx: n.effects[0].dx }; }`);
const dark = (c: number[]) => c[0] < 80 && c[1] < 80 && c[2] < 80;

test('Scale Strokes & Effects off: handles, W field and Scale dialog keep the stroke and shadow size; undo; on as before', async ({ page }) => {
  test.setTimeout(90_000);
  await freshApp(page);
  await newDocument(page, 500, 400, 'Scale strokes');
  await tool(page, 'rect');
  await dragWorld(page, 50, 50, 150, 150);
  await tool(page, 'select');
  const id = nodesOfType(await doc(page), 'path')[0].id;
  // a 10 px black stroke, a light fill and a drop shadow 6 px to the right
  await engineEval(page, `(e) => { const s = e.active(); s.execute('k', (d) => { const n = d.nodes['${id}']; return { ...d, nodes: { ...d.nodes, [n.id]: { ...n, fills: [{ id: 'f', enabled: true, opacity: 1, paint: { type: 'solid', color: { r: 250, g: 230, b: 120, a: 1 } } }], strokes: [{ ...n.strokes[0], width: 10, enabled: true, paint: { type: 'solid', color: { r: 0, g: 0, b: 0, a: 1 } } }], effects: [{ id: 'sh', enabled: true, type: 'dropShadow', dx: 6, dy: 0, blur: 0, color: { r: 0, g: 0, b: 255, a: 1 }, opacity: 1 }], rev: n.rev + 1 } } }; }); }`);
  const before = await state(page, id);

  // off (the default, as in the design): the corner handle doubles the square, the stroke stays 10 px wide on the page
  const box = page.getByTestId('prop-scale-strokes');
  await expect(box).not.toBeChecked();
  const n0 = await engineEval<number>(page, '(e) => e.active().history.entries().past.length');
  await dragWorld(page, 150, 150, 250, 250);
  let st = await state(page, id);
  expect(st.m[0]).toBeCloseTo(2, 1);
  expect(st.w * st.m[0]).toBeCloseTo(10, 5);
  expect(st.dx * st.m[0]).toBeCloseTo(6, 5);
  expect(await engineEval<number>(page, '(e) => e.active().history.entries().past.length')).toBe(n0 + 1);
  // the left edge: its stroke band is edge ± 5 on the page, not edge ± 10
  const edge = await engineEval<number>(page, `(e) => { const n = e.active().doc.nodes['${id}']; return n.transform[0] * Math.min(...n.geometry.subpaths[0].points.map((q) => q.x)) + n.transform[4]; }`);
  expect(dark(await sample(page, Math.round(edge + 3), 200))).toBe(true);
  expect(dark(await sample(page, Math.round(edge + 8), 200))).toBe(false);

  // one undo step puts back the size, the stroke and the shadow
  await page.keyboard.press(`${mod}+z`);
  expect(await state(page, id)).toEqual(before);

  // the W field: half the width, the stroke stays 10 px on the page (the dragged square is about
  // 100 px wide: with snapping to objects off, as in the design, the drag need not land on whole pixels)
  const geomW = await engineEval<number>(page, `(e) => { const xs = e.active().doc.nodes['${id}'].geometry.subpaths[0].points.map((q) => q.x); return Math.max(...xs) - Math.min(...xs); }`);
  expect(geomW).toBeCloseTo(100, 0);
  await page.getByTestId('prop-w').fill('50');
  await page.getByTestId('prop-w').press('Enter');
  st = await state(page, id);
  expect(st.m[0] * geomW).toBeCloseTo(50, 2);
  expect(st.w * st.m[0]).toBeCloseTo(10, 3);
  await page.keyboard.press(`${mod}+z`);

  // the Scale dialog shows the same option; 200 % keeps the shadow 6 px
  await command(page, 'object.transform.scale');
  const dlg = page.getByTestId('dialog-transform');
  await expect(dlg.getByTestId('tf-scale-strokes')).not.toBeChecked();
  await dlg.getByTestId('tf-scale').fill('200');
  await dlg.getByTestId('tf-scale').press('Enter');
  await dlg.getByTestId('tf-ok').click();
  st = await state(page, id);
  expect(st.m[0]).toBeCloseTo(2, 3);
  expect(st.dx * st.m[0]).toBeCloseTo(6, 3);
  await page.keyboard.press(`${mod}+z`);

  // on: the stroke grows with the square, as before
  await box.check();
  await dragWorld(page, 150, 150, 250, 250);
  st = await state(page, id);
  expect(st.w).toBe(10);
  expect(st.w * st.m[0]).toBeCloseTo(20, 0);
});
