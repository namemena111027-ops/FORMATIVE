import { test, expect, type Page } from '@playwright/test';
import { freshApp, newDocument, tool, dragWorld, toScreen, engineEval, sample, mod } from './helpers';

/** The Gradient tool's on-canvas controls (takeover §9.3): start, end and colour stops, with real mouse drags. */

type Grad = { type: string; x1: number; y1: number; x2: number; y2: number; stops: Array<{ offset: number; color: { r: number; g: number; b: number } }> };
const grad = (page: Page) => engineEval<Grad>(page, '(e) => { const s = e.active(); return s.doc.nodes[s.selection[0]].fills[0].paint; }');

/** screen position of a stop: on the bar (y = 150 here, horizontal) and 14 px below it */
async function stopScreen(page: Page, x: number) {
  const p = await toScreen(page, x, 150);
  return { x: p.x, y: p.y + 14 };
}
async function dragScreen(page: Page, a: { x: number; y: number }, b: { x: number; y: number }) {
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps: 6 });
  await page.mouse.up();
}

test('gradient annotator: drag the end, add a stop on the bar, drag it, drag it off to remove it, Delete; pixels and undo', async ({ page }, info) => {
  await freshApp(page);
  await newDocument(page, 400, 300);
  await page.getByTestId('workspace-select').selectOption('vector');
  await tool(page, 'rect');
  await dragWorld(page, 50, 50, 350, 250);
  // black → white across the rectangle
  await tool(page, 'gradient');
  await engineEval(page, `(e) => e.setOptions({ gradient: { kind: 'linear', stops: [{ offset: 0, color: { r: 0, g: 0, b: 0, a: 1 } }, { offset: 1, color: { r: 255, g: 255, b: 255, a: 1 } }] } })`);
  await dragWorld(page, 50, 150, 350, 150);
  await expect.poll(async () => (await grad(page)).type).toBe('linear');
  expect((await sample(page, 345, 150))[0]).toBeGreaterThan(240);
  expect((await sample(page, 200, 150))[0]).toBeGreaterThan(100);

  // drag the end handle from x 350 to x 200: the right half is now all white
  await dragScreen(page, await toScreen(page, 350, 150), await toScreen(page, 200, 150));
  await expect.poll(async () => Math.round((await grad(page)).x2)).toBe(200);
  await expect.poll(async () => (await sample(page, 280, 150))[0]).toBeGreaterThan(250);
  await page.screenshot({ path: info.outputPath('annotator.png') });

  // a click on the bar at x 125 (halfway) adds a grey stop there
  const mid = await toScreen(page, 125, 150);
  await page.mouse.click(mid.x, mid.y);
  let g = await grad(page);
  expect(g.stops).toHaveLength(3);
  expect(g.stops[1].offset).toBeCloseTo(0.5, 1);
  expect(Math.abs(g.stops[1].color.r - 128)).toBeLessThanOrEqual(3);

  // drag that stop to x 80 (0.2)
  await dragScreen(page, await stopScreen(page, 125), await stopScreen(page, 80));
  g = await grad(page);
  expect(g.stops[1].offset).toBeCloseTo(0.2, 1);

  // drag it far below the bar: removed; one undo brings it back
  const st = await stopScreen(page, 80);
  await dragScreen(page, st, { x: st.x, y: st.y + 120 });
  expect((await grad(page)).stops).toHaveLength(2);
  await page.keyboard.press(`${mod}+z`);
  expect((await grad(page)).stops).toHaveLength(3);

  // click it to choose it, Delete removes it (the rectangle stays)
  const st2 = await stopScreen(page, 80);
  await page.mouse.click(st2.x, st2.y);
  await page.keyboard.press('Delete');
  expect((await grad(page)).stops).toHaveLength(2);
  expect(await engineEval<number>(page, '(e) => e.active().selection.length')).toBe(1);
});

test('gradient annotator midpoint: drag the diamond above the bar; pixels follow; one undo step', async ({ page }) => {
  await freshApp(page);
  await newDocument(page, 400, 300);
  await page.getByTestId('workspace-select').selectOption('vector');
  await tool(page, 'rect');
  await dragWorld(page, 50, 50, 350, 250);
  await tool(page, 'gradient');
  await engineEval(page, `(e) => e.setOptions({ gradient: { kind: 'linear', stops: [{ offset: 0, color: { r: 0, g: 0, b: 0, a: 1 } }, { offset: 1, color: { r: 255, g: 255, b: 255, a: 1 } }] } })`);
  await dragWorld(page, 50, 150, 350, 150);
  await expect.poll(async () => (await grad(page)).type).toBe('linear');
  const steps = () => engineEval<number>(page, '(e) => e.active().history.entries().past.length');
  const n0 = await steps();
  // the diamond sits half way, 9 px above the bar; drag it to a quarter (x 125)
  const from = await toScreen(page, 200, 150);
  const to = await toScreen(page, 125, 150);
  await dragScreen(page, { x: from.x, y: from.y - 9 }, { x: to.x, y: to.y - 9 });
  await expect.poll(async () => ((await grad(page)).stops[0] as { midpoint?: number }).midpoint ?? 0.5).toBeCloseTo(0.25, 1);
  expect(await steps()).toBe(n0 + 1);
  // half grey at a quarter, lighter than a straight blend at the middle
  await expect.poll(async () => Math.abs((await sample(page, 125, 150))[0] - 128)).toBeLessThanOrEqual(12);
  expect((await sample(page, 200, 150))[0]).toBeGreaterThan(170);
  await page.keyboard.press(`${mod}+z`);
  await expect.poll(async () => ((await grad(page)).stops[0] as { midpoint?: number }).midpoint).toBeUndefined();
  await expect.poll(async () => Math.abs((await sample(page, 200, 150))[0] - 128)).toBeLessThanOrEqual(6);
});
