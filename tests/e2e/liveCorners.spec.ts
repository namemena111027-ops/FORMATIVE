import { test, expect, type Page } from '@playwright/test';
import { freshApp, newDocument, tool, dragWorld, engineEval, sample, doc, nodesOfType, toScreen, mod, exactView } from './helpers';

/**
 * Live corners (takeover §6, format v15) with the real mouse and keyboard:
 * the Selection tool's corner widget dragged inward rounds all four corners,
 * Alt-click on it makes them chamfers, Properties sets one corner on its own;
 * checked on the drawn pixels, in the document, through undo and after
 * saving and reopening.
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
const shape = (page: Page, id: string) => engineEval<{ radius: number; radii: number[] | null; cornerTypes: string[] | null }>(page, `(e) => { const sh = e.active().doc.nodes['${id}'].shape; return { radius: sh.radius, radii: sh.radii ?? null, cornerTypes: sh.cornerTypes ?? null }; }`);

test('Live corners: drag a widget to round every corner, Alt-click for chamfers, one corner from Properties; one undo step each', async ({ page }) => {
  test.setTimeout(120_000);
  await freshApp(page);
  await newDocument(page, 400, 300, 'Corners');
  await exactView(page, 2);
  await tool(page, 'rect');
  await dragWorld(page, 100, 60, 300, 220);
  const id = nodesOfType(await doc(page), 'path')[0].id;
  await engineEval(page, `(e) => { const s = e.active(); s.execute('k', (d) => ({ ...d, nodes: { ...d.nodes, '${id}': { ...d.nodes['${id}'], fills: d.nodes['${id}'].fills.map((f) => ({ ...f, paint: { type: 'solid', color: { r: 220, g: 30, b: 30, a: 1 } } })), strokes: [], rev: d.nodes['${id}'].rev + 1 } } })); }`);
  await tool(page, 'select');
  await engineEval(page, `(e) => e.select(['${id}'])`);
  await expect.poll(() => red(page, 102, 62)).toBe(true);

  // the top-left widget sits a few pixels in from the corner; drag it to (140, 100): radius 40 on every corner
  const w = await engineEval<{ x: number; y: number }>(page, `(e) => { const s = e.active(); const z = s.viewport.zoom; return { x: 100 + 14 / z, y: 60 + 14 / z }; }`);
  const a = await toScreen(page, w.x, w.y);
  const b = await toScreen(page, 140, 100);
  const n0 = await steps(page);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps: 8 });
  await page.mouse.up();
  expect(await shape(page, id)).toEqual({ radius: 40, radii: null, cornerTypes: null });
  expect(await steps(page)).toBe(n0 + 1);
  // the corners are cut away; the middle of each side is still filled
  await expect.poll(() => paper(page, 104, 64)).toBe(true);
  expect(await paper(page, 296, 216)).toBe(true);
  expect(await red(page, 200, 62)).toBe(true);
  expect(await red(page, 102, 140)).toBe(true);
  // inside the round corner, just in from where a chamfer would cut
  expect(await red(page, 115, 75)).toBe(true);

  // Alt-click the bottom-right widget: inverted round (a quarter circle about the corner), then chamfers (a straight cut)
  const c = await toScreen(page, 260, 180);
  const altClick = async () => {
    await page.keyboard.down('Alt');
    await page.mouse.click(c.x, c.y);
    await page.keyboard.up('Alt');
  };
  await altClick();
  expect((await shape(page, id)).cornerTypes).toEqual(['inverted', 'inverted', 'inverted', 'inverted']);
  await expect.poll(() => paper(page, 115, 75)).toBe(true);
  expect(await red(page, 135, 95)).toBe(true);
  await altClick();
  expect((await shape(page, id)).cornerTypes).toEqual(['chamfer', 'chamfer', 'chamfer', 'chamfer']);
  // the cut runs from (140, 60) to (100, 100): (115, 75) is outside it, (125, 85) inside
  await expect.poll(() => red(page, 125, 85)).toBe(true);
  expect(await paper(page, 115, 75)).toBe(true);
  expect(await steps(page)).toBe(n0 + 3);
  await page.keyboard.press(`${mod}+z`);
  await page.keyboard.press(`${mod}+z`);
  await expect.poll(() => red(page, 115, 75)).toBe(true);
  expect((await shape(page, id)).cornerTypes).toBeNull();

  // Properties: unlink, then the bottom-left corner alone becomes square
  await expect(page.getByTestId('prop-radius-0')).toBeVisible();
  await page.getByTestId('prop-corners-link').click();
  await page.getByTestId('prop-radius-3').fill('0');
  await page.getByTestId('prop-radius-3').press('Enter');
  expect(await shape(page, id)).toEqual({ radius: 40, radii: [40, 40, 40, 0], cornerTypes: null });
  await expect.poll(() => red(page, 102, 218)).toBe(true);
  expect(await paper(page, 104, 64)).toBe(true);
  await page.getByTestId('prop-ctype-1').selectOption('inverted');
  expect((await shape(page, id)).cornerTypes).toEqual(['round', 'inverted', 'round', 'round']);
  // an inverted corner: the corner point itself is cut, a point just inside the quarter circle about it too
  await expect.poll(() => paper(page, 285, 75)).toBe(true);
  expect(await red(page, 255, 105)).toBe(true);

  // save and reopen: the corners come back as they were
  await page.keyboard.press(`${mod}+s`);
  await expect(page.getByTestId('save-state')).toHaveText(/Saved|已保存/);
  await page.reload();
  await page.getByTestId('project-card').first().locator('.project-thumb').click();
  await expect(page.getByTestId('home')).toBeHidden();
  await expect.poll(() => engineEval<number>(page, '(e) => e.active().doc.formatVersion')).toBeGreaterThanOrEqual(15);
  expect(await shape(page, id)).toEqual({ radius: 40, radii: [40, 40, 40, 0], cornerTypes: ['round', 'inverted', 'round', 'round'] });
  await expect.poll(() => red(page, 102, 218)).toBe(true);
  expect(await paper(page, 285, 75)).toBe(true);
});
