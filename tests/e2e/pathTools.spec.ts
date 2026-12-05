import { test, expect, type Page } from '@playwright/test';
import { freshApp, newDocument, tool, clickWorld, dragWorld, doc, nodesOfType, engineEval, toScreen, mod } from './helpers';

/** Smooth, Path Eraser and Knife with the real mouse, chosen from the toolbar flyouts (takeover §5.7–5.9). */

async function fromFlyout(page: Page, group: string, id: string) {
  await page.getByTestId(`tool-${group}`).click({ button: 'right' });
  await page.getByTestId(`tool-${id}`).click();
  expect(await engineEval<string>(page, '(e) => e.state.tool')).toBe(id);
}
/** a zig-zag drawn with the Pen: 11 corner anchors from (50, 150) to (350, 150), ±2 (a shaky hand-drawn line) */
async function zigzag(page: Page) {
  await tool(page, 'pen');
  for (let i = 0; i <= 10; i++) await clickWorld(page, 50 + i * 30, 150 + (i % 2 ? 2 : -2));
  await page.keyboard.press('Enter');
  await tool(page, 'select');
  const id = nodesOfType(await doc(page), 'path')[0].id;
  await engineEval(page, `(e) => e.select(['${id}'])`);
  return id;
}
const anchors = (page: Page, id: string) => engineEval<number>(page, `(e) => e.active().doc.nodes['${id}'].geometry.subpaths.reduce((a, s) => a + s.points.length, 0)`);
/** drag through world points with small mouse steps */
async function stroke(page: Page, pts: Array<[number, number]>, alt = false) {
  const a = await toScreen(page, pts[0][0], pts[0][1]);
  if (alt) await page.keyboard.down('Alt');
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  for (const [x, y] of pts.slice(1)) {
    const p = await toScreen(page, x, y);
    await page.mouse.move(p.x, p.y, { steps: 12 });
  }
  await page.mouse.up();
  if (alt) await page.keyboard.up('Alt');
}

test.describe('Smooth, Path Eraser, Knife', () => {
  test.beforeEach(async ({ page }) => {
    await freshApp(page);
    await newDocument(page, 400, 300);
    await page.getByTestId('workspace-select').selectOption('vector');
  });

  test('Smooth: brushing along a zig-zag removes anchors in one undo step', async ({ page }) => {
    const id = await zigzag(page);
    expect(await anchors(page, id)).toBe(11);
    await fromFlyout(page, 'pencil', 'smooth');
    await stroke(page, [[40, 150], [360, 150]]);
    const after = await anchors(page, id);
    expect(after).toBeLessThan(8);
    expect(after).toBeGreaterThanOrEqual(2);
    await page.keyboard.press(`${mod}+z`);
    expect(await anchors(page, id)).toBe(11);
  });

  test('Path Eraser: nothing selected → a message; across the middle → two objects; undo', async ({ page }) => {
    const id = await zigzag(page);
    await engineEval(page, '(e) => e.select([])');
    await fromFlyout(page, 'pencil', 'pathEraser');
    await stroke(page, [[200, 100], [200, 200]]);
    await expect(page.locator('[data-testid^="toast-"]').filter({ hasText: /Select a path first|請先選取路徑/ })).toBeVisible();
    expect(nodesOfType(await doc(page), 'path')).toHaveLength(1);
    await engineEval(page, `(e) => e.select(['${id}'])`);
    await stroke(page, [[200, 100], [200, 200]]);
    const paths = nodesOfType(await doc(page), 'path');
    expect(paths).toHaveLength(2);
    // the gap is where the eraser went: no anchor of either piece is near x = 200
    const xs = await engineEval<number[]>(page, `(e) => { const s = e.active(); return s.selection.flatMap((id) => s.doc.nodes[id].geometry.subpaths.flatMap((sp) => sp.points.map((p) => p.x))); }`);
    expect(xs.every((x) => Math.abs(x - 200) > 2)).toBe(true);
    await page.keyboard.press(`${mod}+z`);
    expect(nodesOfType(await doc(page), 'path')).toHaveLength(1);
  });

  test('Knife: a freehand cut across a rectangle makes two filled pieces; Alt cuts straight; a miss says so', async ({ page }) => {
    await tool(page, 'rect');
    await dragWorld(page, 60, 60, 260, 160);
    await tool(page, 'select');
    await page.keyboard.press(`${mod}+Shift+a`);
    await fromFlyout(page, 'scissors', 'knife');
    // a curved cut from the top to the bottom
    await stroke(page, [[150, 40], [140, 80], [165, 120], [150, 180]]);
    let paths = nodesOfType(await doc(page), 'path');
    expect(paths).toHaveLength(2);
    // both pieces are closed and keep the rectangle's fill
    const info = await engineEval<Array<{ closed: boolean; fill: unknown }>>(page, `(e) => { const s = e.active(); return Object.values(s.doc.nodes).filter((n) => n.type === 'path').map((n) => ({ closed: n.geometry.subpaths.every((sp) => sp.closed), fill: n.fills[0]?.paint })); }`);
    expect(info.every((p) => p.closed)).toBe(true);
    expect(info[0].fill).toEqual(info[1].fill);
    // Alt: straight cut across both pieces → four
    await page.keyboard.press(`${mod}+Shift+a`);
    await stroke(page, [[40, 110], [120, 105], [280, 110]], true);
    paths = nodesOfType(await doc(page), 'path');
    expect(paths).toHaveLength(4);
    // a cut that does not cross anything
    await stroke(page, [[300, 200], [380, 260]]);
    await expect(page.locator('[data-testid^="toast-"]').filter({ hasText: /did not cut|沒有切開/ })).toBeVisible();
    expect(nodesOfType(await doc(page), 'path')).toHaveLength(4);
  });
});
