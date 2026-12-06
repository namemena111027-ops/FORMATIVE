import { test, expect, type Page } from '@playwright/test';
import { freshApp, newDocument, tool, clickWorld, dragWorld, engineEval, sample, doc, nodesOfType, mod } from './helpers';

/**
 * Width tool (takeover §7.4, Shift+W): drag away from a stroke to make it
 * wider there, drag the point along the path, Delete removes it. Checked on
 * the drawn pixels, in the document and through undo.
 */

const ink = async (page: Page, x: number, y: number) => {
  const [r, g, b] = await sample(page, x, y);
  return r + g + b < 300;
};
const steps = (page: Page) => engineEval<number>(page, '(e) => e.active().history.entries().past.length');

test('width tool: drag out a width point, move it along the path, delete it; one undo step each', async ({ page }) => {
  test.setTimeout(120_000);
  await freshApp(page);
  await newDocument(page, 400, 300, 'Width');
  await tool(page, 'pen');
  await clickWorld(page, 100, 150);
  await clickWorld(page, 300, 150);
  await page.keyboard.press('Escape');
  const id = nodesOfType(await doc(page), 'path')[0].id;
  await engineEval(page, `(e) => { const s = e.active(); const n = s.doc.nodes['${id}']; s.execute('k', (d) => ({ ...d, nodes: { ...d.nodes, [n.id]: { ...n, fills: [], strokes: n.strokes.map((st) => ({ ...st, width: 4, paint: { type: 'solid', color: { r: 0, g: 0, b: 0, a: 1 } } })), rev: n.rev + 1 } } })); e.select([]); }`);
  expect(await ink(page, 150, 150)).toBe(true);
  expect(await ink(page, 150, 158)).toBe(false);

  // Shift+W picks the Width tool (both shortcut presets)
  await page.keyboard.press('Shift+W');
  await expect.poll(() => engineEval<string>(page, '(e) => e.state.tool')).toBe('width');

  // drag from the stroke at x 150 straight down by 12: 24 px wide there, tapering to 4 px at both ends
  const n0 = await steps(page);
  await dragWorld(page, 150, 151, 150, 163);
  await expect.poll(() => ink(page, 150, 160)).toBe(true);
  expect(await ink(page, 150, 140)).toBe(true); // both sides alike
  expect(await ink(page, 150, 165)).toBe(false);
  expect(await ink(page, 290, 156)).toBe(false); // near the end it is thin again
  expect(await steps(page)).toBe(n0 + 1);
  const prof = () => engineEval<Array<{ t: number; w: number }> | null>(page, `(e) => e.active().doc.nodes['${id}'].strokes[0].widthProfile`);
  // mouse input lands on whole screen pixels: at this zoom the drag is 12 ± ~1.5 document units (exact values: unit tests)
  const p1 = (await prof())!;
  expect(p1.length).toBe(3);
  expect([p1[0], p1[2]]).toEqual([{ t: 0, w: 1 }, { t: 1, w: 1 }]);
  expect(p1[1].t).toBeCloseTo(0.25, 2);
  expect(Math.abs(p1[1].w - 6)).toBeLessThan(0.8);
  expect(await engineEval<string[]>(page, '(e) => e.active().selection')).toEqual([]);

  // drag the point (on the path) to x 250: the widest place follows
  await dragWorld(page, 150, 150, 250, 150);
  await expect.poll(() => ink(page, 250, 160)).toBe(true);
  expect(await ink(page, 150, 160)).toBe(false);
  expect(await steps(page)).toBe(n0 + 2);

  // the point is chosen: Delete removes it and the stroke is plain again
  await page.keyboard.press('Delete');
  await expect.poll(() => prof()).toBeNull();
  expect(await ink(page, 250, 160)).toBe(false);
  expect(await ink(page, 250, 150)).toBe(true);

  // undo the removal and the move: the wide place is back at x 150
  await page.keyboard.press(`${mod}+z`);
  await page.keyboard.press(`${mod}+z`);
  await expect.poll(() => ink(page, 150, 160)).toBe(true);
  expect(await ink(page, 250, 160)).toBe(false);

  // the Appearance panel calls a hand-made profile Custom
  await tool(page, 'select');
  await clickWorld(page, 150, 150);
  await page.getByTestId('stroke-swatch-0').click();
  await expect(page.locator('.stroke-editor').getByLabel(/寬度描述檔|Width profile/)).toHaveValue('custom');
});
