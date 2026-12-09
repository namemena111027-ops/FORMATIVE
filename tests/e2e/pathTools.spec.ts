import { test, expect, type Page } from '@playwright/test';
import { freshApp, newDocument, tool, clickWorld, dragWorld, doc, nodesOfType, engineEval, toScreen, sample, mod } from './helpers';

/** Smooth, Path Eraser, Join and Knife with the real mouse, chosen from the toolbar flyouts (takeover §5.7–5.9). */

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

test.describe('Smooth, Path Eraser, Join, Knife', () => {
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

  test('Join: scrub over overhangs → one path cornered at the crossing; across a gap → joined at the corner; a miss says so; undo', async ({ page }) => {
    const pen = async (pts: Array<[number, number]>) => {
      await tool(page, 'pen');
      for (const [x, y] of pts) await clickWorld(page, x, y);
      await page.keyboard.press('Enter');
    };
    /** every path's anchors in world coordinates, rounded */
    const world = () =>
      engineEval<number[][][]>(
        page,
        `(e) => { const d = e.active().doc; return Object.values(d.nodes).filter((n) => n.type === 'path').map((n) => n.geometry.subpaths[0].points.map((p) => [Math.round(p.x), Math.round(p.y)])); }`,
      );
    const thick = () => engineEval(page, `(e) => { const s = e.active(); s.execute('w', (d) => ({ ...d, nodes: Object.fromEntries(Object.entries(d.nodes).map(([k, n]) => [k, n.type === 'path' ? { ...n, fills: [], strokes: [{ ...n.strokes[0], width: 6, paint: { type: 'solid', color: { r: 0, g: 0, b: 0, a: 1 } } }], rev: n.rev + 1 } : n])) })); }`);
    const dark = async (x: number, y: number) => (await sample(page, x, y))[0] < 90;
    const steps = () => engineEval<number>(page, '(e) => e.active().history.entries().past.length');

    // a cross: a horizontal and a vertical line
    await pen([[50, 150], [250, 150]]);
    await pen([[150, 50], [150, 250]]);
    await thick();
    await tool(page, 'select');
    await page.keyboard.press(`${mod}+Shift+a`);
    expect(await world()).toEqual([[[50, 150], [250, 150]], [[150, 50], [150, 250]]]);
    await fromFlyout(page, 'pencil', 'join');
    const n0 = await steps();
    // over the right end of one and the bottom end of the other
    await stroke(page, [[230, 140], [185, 185], [140, 230]]);
    expect(await world()).toEqual([[[50, 150], [150, 150], [150, 50]]]);
    expect(await steps()).toBe(n0 + 1);
    await expect.poll(() => dark(100, 150)).toBe(true);
    expect(await dark(150, 100)).toBe(true);
    expect(await dark(200, 150)).toBe(false);
    expect(await dark(150, 200)).toBe(false);
    await page.keyboard.press(`${mod}+z`);
    expect(await world()).toHaveLength(2);

    // a corner drawn short: the ends 10 apart, scrubbed across
    await page.keyboard.press(`${mod}+a`);
    await page.keyboard.press('Delete');
    await pen([[50, 100], [140, 100]]);
    await pen([[150, 110], [150, 250]]);
    await thick();
    await page.keyboard.press(`${mod}+Shift+a`);
    // the Pencil group's button now shows the Join tool
    await tool(page, 'join');
    expect(await engineEval<string>(page, '(e) => e.state.tool')).toBe('join');
    await stroke(page, [[133, 117], [157, 93]]);
    expect(await world()).toEqual([[[50, 100], [150, 100], [150, 250]]]);
    await expect.poll(() => dark(148, 100)).toBe(true);

    // a scrub over nothing
    await stroke(page, [[300, 200], [380, 260]]);
    await expect(page.locator('[data-testid^="toast-"]').filter({ hasText: /nothing to join|沒有可連接/ })).toBeVisible();
  });
});
