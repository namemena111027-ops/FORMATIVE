import { test, expect, type Page } from '@playwright/test';
import { freshApp, newDocument, tool, clickWorld, dragWorld, doc, nodesOfType, engineEval, toScreen, mod } from './helpers';

/** Object ▸ Transform dialogs, Transform Again / Each and the Rotate / Reflect / Scale tools — through menus, keys and pointer. */

type Box = { x: number; y: number; w: number; h: number };
/** world bounds of each path (from its geometry and world matrix), in document order */
async function boxes(page: Page, digits = 2): Promise<Box[]> {
  return engineEval<Box[]>(page, `(e) => {
    const s = e.active();
    const world = (id) => { let m = [1,0,0,1,0,0]; for (let n = s.doc.nodes[id]; n; n = n.parent ? s.doc.nodes[n.parent] : null) { const t = n.transform; m = [t[0]*m[0]+t[2]*m[1], t[1]*m[0]+t[3]*m[1], t[0]*m[2]+t[2]*m[3], t[1]*m[2]+t[3]*m[3], t[0]*m[4]+t[2]*m[5]+t[4], t[1]*m[4]+t[3]*m[5]+t[5]]; } return m; };
    return Object.values(s.doc.nodes).filter((n) => n.type === 'path').map((n) => {
      const m = world(n.id);
      const pts = n.geometry.subpaths.flatMap((sp) => sp.points).map((p) => ({ x: m[0]*p.x + m[2]*p.y + m[4], y: m[1]*p.x + m[3]*p.y + m[5] }));
      const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y);
      const r = (v) => Math.round(v * 10 ** ${digits}) / 10 ** ${digits} + 0;
      return { x: r(Math.min(...xs)), y: r(Math.min(...ys)), w: r(Math.max(...xs) - Math.min(...xs)), h: r(Math.max(...ys) - Math.min(...ys)) };
    });
  }`);
}
/** boxes are compared within `tol` (pointer input lands on screen pixels, so drawn shapes are not on whole numbers) */
function expectBox(b: Box, e: Box, tol = 0.02) {
  for (const k of ['x', 'y', 'w', 'h'] as const) expect(Math.abs(b[k] - e[k]), `${k}: ${b[k]} vs ${e[k]}`).toBeLessThan(tol);
}
/** the box after a quarter turn about its own centre */
const quarter = (b: Box): Box => ({ x: b.x + b.w / 2 - b.h / 2, y: b.y + b.h / 2 - b.w / 2, w: b.h, h: b.w });
async function transformMenu(page: Page, id: string) {
  await page.getByTestId('menu-object').click();
  await page.locator('.menu-sub', { has: page.getByTestId(`cmd-${id}`) }).locator('.has-sub').hover();
  await page.getByTestId(`cmd-${id}`).click();
}
async function rect(page: Page, x1: number, y1: number, x2: number, y2: number) {
  await tool(page, 'rect');
  await dragWorld(page, x1, y1, x2, y2);
  await tool(page, 'select');
}

test.describe('Transform (takeover §7)', () => {
  test.beforeEach(async ({ page }) => {
    await freshApp(page);
    await newDocument(page, 600, 400, 'Transform');
    await engineEval(page, `(e) => e.store.set({ fill: { r: 200, g: 40, b: 40, a: 1 }, stroke: null })`);
  });

  test('Rotate dialog: Preview then Cancel leaves the object; OK rotates in one undo step; Transform Again repeats', async ({ page }) => {
    await rect(page, 100, 100, 160, 140); // about 60 × 40
    await clickWorld(page, 130, 120);
    const b0 = (await boxes(page))[0];
    await transformMenu(page, 'object.transform.rotate');
    await page.getByTestId('tf-angle').fill('90');
    await page.getByTestId('tf-angle').press('Tab');
    await page.getByTestId('tf-preview').check();
    await expect.poll(async () => Math.round((await boxes(page))[0].h)).toBe(Math.round(b0.w));
    expectBox((await boxes(page))[0], quarter(b0));
    await page.getByTestId('dialog-transform').getByRole('button', { name: /cancel|取消/i }).click();
    expectBox((await boxes(page))[0], b0);
    await transformMenu(page, 'object.transform.rotate');
    await expect(page.getByTestId('tf-angle')).toHaveValue('0'); // Cancel does not keep the values
    await page.getByTestId('tf-angle').fill('90');
    await page.getByTestId('tf-angle').press('Tab');
    await page.getByTestId('tf-ok').click();
    expectBox((await boxes(page))[0], quarter(b0));
    await transformMenu(page, 'object.transform.rotate');
    await expect(page.getByTestId('tf-angle')).toHaveValue('90'); // OK keeps them for next time
    await page.keyboard.press('Escape');
    expectBox((await boxes(page))[0], quarter(b0));
    await page.keyboard.press(`${mod}+Alt+D`); // Transform Again
    expectBox((await boxes(page))[0], b0);
    await page.keyboard.press(`${mod}+Z`);
    expectBox((await boxes(page))[0], quarter(b0));
  });

  test('Move with Copy (Ctrl/⌘+Shift+M), then Transform Again twice: an evenly spaced row', async ({ page }) => {
    await rect(page, 20, 20, 60, 60);
    await clickWorld(page, 40, 40);
    const b0 = (await boxes(page))[0];
    await page.keyboard.press(`${mod}+Shift+M`);
    await page.getByTestId('tf-dx').fill('100');
    await page.getByTestId('tf-dy').fill('0');
    await page.getByTestId('tf-dy').press('Tab');
    await page.getByTestId('tf-copy').click();
    await page.keyboard.press(`${mod}+Alt+D`);
    await page.keyboard.press(`${mod}+Alt+D`);
    const b = (await boxes(page)).sort((p, q) => p.x - q.x);
    expect(b).toHaveLength(4);
    b.forEach((r, i) => expectBox(r, { ...b0, x: b0.x + 100 * i }));
  });

  test('Alt-drag a copy with the Selection tool, then Transform Again repeats the copy', async ({ page }) => {
    await rect(page, 20, 20, 60, 60);
    await dragWorld(page, 40, 40, 110, 40, 8, { modifiers: ['Alt'] });
    await page.keyboard.press(`${mod}+Alt+D`);
    const b = (await boxes(page)).sort((p, q) => p.x - q.x);
    expect(b).toHaveLength(3);
    const step = b[1].x - b[0].x;
    expect(Math.abs(step - 70)).toBeLessThan(1); // the drag, within a screen pixel
    expectBox(b[2], { ...b[0], x: b[0].x + 2 * step }); // Transform Again repeats exactly the same move
  });

  test('Rotate tool (R): Shift-drag snaps to 90°; Alt on release rotates a copy; Reflect tool Alt-click opens the dialog about the clicked point', async ({ page }) => {
    await rect(page, 100, 100, 160, 140); // centre about (130, 120)
    await clickWorld(page, 130, 120);
    const b0 = (await boxes(page))[0];
    await page.keyboard.press('R');
    expect(await engineEval<string>(page, '(e) => e.state.tool')).toBe('rotate');
    // drag from the right of the centre to below it (a quarter turn), slightly off: Shift snaps
    const a = await toScreen(page, 190, 120);
    const b = await toScreen(page, 133, 180);
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    await page.keyboard.down('Shift');
    await page.mouse.move(b.x, b.y, { steps: 8 });
    await page.mouse.up();
    await page.keyboard.up('Shift');
    expectBox((await boxes(page))[0], quarter(b0), 0.05);
    // Alt held when releasing: the original stays, a rotated copy is added
    await page.mouse.move(b.x, b.y);
    await page.mouse.down();
    await page.keyboard.down('Shift');
    await page.mouse.move(a.x, a.y, { steps: 8 });
    await page.keyboard.down('Alt');
    await page.mouse.up();
    await page.keyboard.up('Alt');
    await page.keyboard.up('Shift');
    expect(nodesOfType(await doc(page), 'path')).toHaveLength(2);
    const sizes = (await boxes(page)).map((r) => `${Math.round(r.w)}x${Math.round(r.h)}`).sort();
    expect(sizes).toEqual([`${Math.round(b0.h)}x${Math.round(b0.w)}`, `${Math.round(b0.w)}x${Math.round(b0.h)}`].sort());
    // Reflect tool: Alt-click at x = 200 sets the origin and opens the dialog; a vertical axis there mirrors the selection across x = 200
    await tool(page, 'reflect');
    const sel = await engineEval<string[]>(page, '(e) => e.active().selection');
    expect(sel).toHaveLength(1);
    await clickWorld(page, 200, 120, { modifiers: ['Alt'] });
    await expect(page.getByTestId('dialog-transform')).toBeVisible();
    await page.getByTestId('tf-axis').selectOption('vertical');
    await page.getByTestId('tf-ok').click();
    const moved = (await boxes(page)).find((r) => r.x > 200)!;
    // the copy (about b0's place) mirrored across x ≈ 200 (the click lands on a screen pixel)
    expectBox(moved, { x: 400 - (b0.x + b0.w), y: b0.y, w: b0.w, h: b0.h }, 1);
  });

  test('Transform Each (Ctrl/⌘+Alt+Shift+D) scales each object about its own centre', async ({ page }) => {
    await rect(page, 20, 20, 60, 60);
    await rect(page, 200, 20, 220, 40);
    const b0s = (await boxes(page)).sort((p, q) => p.x - q.x);
    await page.keyboard.press(`${mod}+A`);
    await page.keyboard.press(`${mod}+Alt+Shift+D`);
    await page.getByTestId('tf-each-sx').fill('50');
    await page.getByTestId('tf-each-sy').fill('50');
    await page.getByTestId('tf-each-sy').press('Tab');
    await page.getByTestId('tf-ok').click();
    const b = (await boxes(page)).sort((p, q) => p.x - q.x);
    b0s.forEach((o, i) => expectBox(b[i], { x: o.x + o.w / 4, y: o.y + o.h / 4, w: o.w / 2, h: o.h / 2 }));
  });

  test('Transform Each Random: four squares get four different sizes between 50% and 100%, same proportions, about their centres; one undo step', async ({ page }) => {
    for (const x of [20, 140, 260, 380]) await rect(page, x, 40, x + 80, 120);
    const b0s = (await boxes(page)).sort((p, q) => p.x - q.x);
    const exact0 = (await boxes(page, 12)).sort((p, q) => p.x - q.x);
    await page.keyboard.press(`${mod}+A`);
    await page.keyboard.press(`${mod}+Alt+Shift+D`);
    await page.getByTestId('tf-each-sx').fill('50');
    await page.getByTestId('tf-each-sy').fill('50');
    await page.getByTestId('tf-each-sy').press('Tab');
    await page.getByTestId('tf-each-random').check();
    // the preview shows the random sizes; OK gives the same ones
    await page.getByTestId('tf-preview').check();
    const preview = (await boxes(page)).sort((p, q) => p.x - q.x);
    const n0 = await engineEval<number>(page, '(e) => e.active().history.entries().past.length');
    await page.getByTestId('tf-ok').click();
    const b = (await boxes(page)).sort((p, q) => p.x - q.x);
    b.forEach((x, i) => expectBox(x, preview[i]));
    expect(await engineEval<number>(page, '(e) => e.active().history.entries().past.length')).toBe(n0 + 1);
    b0s.forEach((o, i) => {
      expect(b[i].w).toBeGreaterThanOrEqual(o.w / 2 - 0.02);
      expect(b[i].w).toBeLessThanOrEqual(o.w + 0.02);
      // the same proportions (drawn squares are not exactly square: pointer positions are rounded)
      expect(Math.abs(b[i].w / b[i].h - o.w / o.h)).toBeLessThan(0.002);
      // about its own centre
      expect(Math.abs(b[i].x + b[i].w / 2 - (o.x + o.w / 2))).toBeLessThan(0.05);
    });
    // four different scale factors: compared at full precision, since two random sizes can round to the same 0.01
    const exact = (await boxes(page, 12)).sort((p, q) => p.x - q.x);
    expect(new Set(exact.map((x, i) => (x.w / exact0[i].w).toFixed(6))).size).toBe(4);
    await page.keyboard.press(`${mod}+z`);
    (await boxes(page)).sort((p, q) => p.x - q.x).forEach((x, i) => expectBox(x, b0s[i]));
  });
});
