import { test, expect, type Page } from '@playwright/test';
import { freshApp, newDocument, tool, dragWorld, engineEval, sample, doc, nodesOfType, mod } from './helpers';

/**
 * Opacity masks (takeover §12.4): the topmost object's luminance masks the
 * one below — Object ▸ Opacity Mask ▸ Make, the Clip and Invert options in
 * the Properties panel, Release. Checked on the drawn pixels, in the
 * document and through undo.
 */

async function objectMenu(page: Page, id: string) {
  await page.getByTestId('menu-object').click();
  await page.locator('.menu-sub', { has: page.getByTestId(`cmd-${id}`) }).locator('.has-sub').hover();
  await page.getByTestId(`cmd-${id}`).click();
}
const steps = (page: Page) => engineEval<number>(page, '(e) => e.active().history.entries().past.length');
/** red art showing at this point (more or less: `min` of its alpha) */
const red = async (page: Page, x: number, y: number) => {
  const [r, g, b] = await sample(page, x, y);
  return r > 180 && g < 90 && b < 90;
};
const paper = async (page: Page, x: number, y: number) => {
  const [r, g, b] = await sample(page, x, y);
  return r > 240 && g > 240 && b > 240;
};

test('opacity mask: make from the topmost object, Clip, Invert, undo, release', async ({ page }) => {
  test.setTimeout(120_000);
  await freshApp(page);
  await newDocument(page, 400, 300, 'Opacity');
  // the art: a red rectangle 50…250 × 50…150
  await tool(page, 'rect');
  await dragWorld(page, 50, 50, 250, 150);
  // the mask: a rectangle 50…150 × 50…150 with a white → black gradient from left to right
  await dragWorld(page, 50, 50, 150, 150);
  const [art, mask] = nodesOfType(await doc(page), 'path').map((n) => n.id);
  await engineEval(
    page,
    `(e) => { const s = e.active();
      const solid = (n) => ({ ...n, fills: n.fills.map((f) => ({ ...f, paint: { type: 'solid', color: { r: 220, g: 30, b: 30, a: 1 } } })), strokes: [], rev: n.rev + 1 });
      const grad = (n) => { const xs = n.geometry.subpaths[0].points.map((p) => p.x); return { ...n, fills: n.fills.map((f) => ({ ...f, paint: { type: 'linear', x1: Math.min(...xs), y1: 0, x2: Math.max(...xs), y2: 0, stops: [{ offset: 0, color: { r: 255, g: 255, b: 255, a: 1 } }, { offset: 1, color: { r: 0, g: 0, b: 0, a: 1 } }] } })), strokes: [], rev: n.rev + 1 }; };
      s.execute('k', (d) => ({ ...d, nodes: { ...d.nodes, '${art}': solid(d.nodes['${art}']), '${mask}': grad(d.nodes['${mask}']) } })); }`,
  );
  await tool(page, 'select');
  await page.keyboard.press(`${mod}+a`);

  // Object ▸ Opacity Mask ▸ Make: one undo step; the mask object is gone from the artwork
  const n0 = await steps(page);
  await objectMenu(page, 'object.opacityMask.make');
  await expect.poll(async () => nodesOfType(await doc(page), 'path').length).toBe(1);
  expect(await steps(page)).toBe(n0 + 1);
  expect(await engineEval<string[]>(page, '(e) => e.active().selection')).toEqual([art]);
  // white part of the mask shows the art, black hides it, grey half; outside the mask (Clip) hidden
  await expect.poll(() => red(page, 55, 100)).toBe(true);
  expect(await paper(page, 147, 100)).toBe(true);
  const [, gMid] = await sample(page, 100, 100);
  expect(gMid).toBeGreaterThan(90); // half transparent red over white: pink
  expect(gMid).toBeLessThan(200);
  expect(await paper(page, 200, 100)).toBe(true);

  // Clip off: outside the mask artwork the art shows
  const props = page.getByTestId('properties-panel');
  await props.getByTestId('opmask-clip').uncheck();
  await expect.poll(() => red(page, 200, 100)).toBe(true);
  expect(await paper(page, 147, 100)).toBe(true);
  await page.keyboard.press(`${mod}+z`);
  await expect.poll(() => paper(page, 200, 100)).toBe(true);

  // Invert: dark shows, light hides (with Clip, outside the artwork now shows)
  await props.getByTestId('opmask-invert').check();
  await expect.poll(() => red(page, 147, 100)).toBe(true);
  expect(await paper(page, 55, 100)).toBe(true);
  expect(await red(page, 200, 100)).toBe(true);
  // off: no mask at all
  await props.getByTestId('opmask-enabled').uncheck();
  await expect.poll(() => red(page, 55, 100)).toBe(true);
  expect(await red(page, 147, 100)).toBe(true);
  await props.getByTestId('opmask-enabled').check();

  // Release: the mask is an object again, above the art, at the same place
  await props.getByTestId('opmask-release').click();
  await expect.poll(async () => nodesOfType(await doc(page), 'path').length).toBe(2);
  const back = await engineEval<{ x: number; width: number }>(page, `(e) => { const s = e.active(); const id = s.selection[1]; const ps = s.doc.nodes[id].geometry.subpaths[0].points; const xs = ps.map((p) => p.x); return { x: Math.min(...xs), width: Math.max(...xs) - Math.min(...xs) }; }`);
  expect(Math.abs(back.x - 50)).toBeLessThanOrEqual(1.5);
  expect(Math.abs(back.width - 100)).toBeLessThanOrEqual(1.5);
  // the art is fully red again where the released gradient does not cover it
  await expect.poll(() => red(page, 200, 100)).toBe(true);
  const [r2, g2] = await sample(page, 147, 100);
  expect(r2 + g2).toBeLessThan(60); // the black end of the released gradient is on top
});
