import { test, expect, type Page } from '@playwright/test';
import { freshApp, newDocument, engineEval, sample, doc, toScreen, mod } from './helpers';

/**
 * Rectangular Grid and Polar Grid tools (takeover §6) with the real mouse and
 * keyboard: chosen from the shape tools' flyout, dragged out, the arrow keys
 * pressed during the drag, checked on the drawn pixels and in the document.
 */

async function fromFlyout(page: Page, id: string) {
  await page.getByTestId('tool-rect').click({ button: 'right' });
  await page.getByTestId(`tool-${id}`).click();
  expect(await engineEval<string>(page, '(e) => e.state.tool')).toBe(id);
}
const steps = (page: Page) => engineEval<number>(page, '(e) => e.active().history.entries().past.length');
const ink = async (page: Page, x: number, y: number) => {
  const [r, g, b] = await sample(page, x, y);
  return r + g + b < 300;
};
const paper = async (page: Page, x: number, y: number) => {
  const [r, g, b] = await sample(page, x, y);
  return r > 235 && g > 235 && b > 235;
};
/** the top-level groups' names and their children's names */
const grids = async (page: Page) => {
  const d = await doc(page);
  const root = d.nodes[d.rootId] as { children: string[] };
  return root.children.map((id) => {
    const g = d.nodes[id] as { name: string; type: string; children?: string[] };
    return { name: g.name, type: g.type, kids: (g.children ?? []).map((k) => (d.nodes[k] as { name: string }).name) };
  });
};

test('Rectangular Grid: drag it out, add and remove dividers with the arrow keys during the drag, one undo step', async ({ page }) => {
  await freshApp(page);
  await newDocument(page, 400, 300, 'Grid');
  await engineEval(page, `(e) => e.setColors({ stroke: { r: 0, g: 0, b: 0, a: 1 }, strokeWidth: 3, fill: { r: 255, g: 255, b: 255, a: 1 } })`);
  await fromFlyout(page, 'rectGrid');
  await expect(page.getByTestId('opt-hDividers')).toBeVisible();
  const n0 = await steps(page);

  const a = await toScreen(page, 50, 50);
  const b = await toScreen(page, 250, 200);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps: 8 });
  // 5 × 5 → 7 horizontal, 4 vertical
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowLeft');
  await page.mouse.up();

  expect(await steps(page)).toBe(n0 + 1);
  const g = await grids(page);
  expect(g).toHaveLength(1);
  expect(g[0].name).toBe('Rectangular Grid');
  expect(g[0].kids).toEqual(['Grid Frame', ...Array(7 + 4).fill('Grid Line')]);
  // the options follow the keys
  await expect(page.getByTestId('opt-hDividers')).toHaveValue('7');
  await expect(page.getByTestId('opt-vDividers')).toHaveValue('4');

  // on the canvas: vertical lines at x 90, 130, 170, 210; horizontal every 18.75 from 50; the frame
  await expect.poll(() => ink(page, 130, 60)).toBe(true);
  expect(await ink(page, 50, 120)).toBe(true);
  expect(await ink(page, 150, 50 + 18.75 * 4)).toBe(true);
  expect(await paper(page, 110, 59)).toBe(true);
  expect(await paper(page, 300, 120)).toBe(true);

  await page.keyboard.press(`${mod}+z`);
  await expect.poll(async () => (await grids(page)).length).toBe(0);
});

test('Polar Grid: Shift draws a circle; ellipses and radial lines on the canvas', async ({ page }) => {
  await freshApp(page);
  await newDocument(page, 400, 300, 'Polar');
  await engineEval(page, `(e) => e.setColors({ stroke: { r: 0, g: 0, b: 0, a: 1 }, strokeWidth: 3 })`);
  await fromFlyout(page, 'polarGrid');
  await expect(page.getByTestId('opt-concentric')).toBeVisible();

  const a = await toScreen(page, 100, 100);
  const b = await toScreen(page, 200, 180);
  await page.keyboard.down('Shift');
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps: 8 });
  await page.mouse.up();
  await page.keyboard.up('Shift');

  const g = await grids(page);
  expect(g).toHaveLength(1);
  expect(g[0].name).toBe('Polar Grid');
  expect(g[0].kids).toEqual([...Array(6).fill('Grid Ellipse'), ...Array(5).fill('Radial Line')]);
  // a 100 × 100 circle at (150, 150): its edge, the top radial line, the space between rings and lines
  const box = await engineEval<{ x: number; y: number; w: number; h: number }>(
    page,
    `(e) => { const s = e.active(); const g = s.doc.nodes[s.selection[0]]; const o = s.doc.nodes[g.children[0]]; const xs = o.geometry.subpaths[0].points.map((p) => p.x); const ys = o.geometry.subpaths[0].points.map((p) => p.y); return { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) }; }`,
  );
  expect(Math.abs(box.w - 100)).toBeLessThan(1.5);
  expect(Math.abs(box.h - box.w)).toBeLessThan(0.001);
  const cx = box.x + 50, cy = box.y + 50;
  await expect.poll(() => ink(page, cx + 50, cy)).toBe(true);
  expect(await ink(page, cx, cy - 46)).toBe(true);
  expect(await paper(page, cx + 37.5 * Math.cos(-0.3 * Math.PI), cy + 37.5 * Math.sin(-0.3 * Math.PI))).toBe(true);
  expect(await paper(page, cx + 70, cy)).toBe(true);
});
