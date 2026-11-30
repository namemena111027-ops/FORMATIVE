import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { freshApp, newDocument, tool, command, clickWorld, dragWorld, doc, nodesOfType, sample, engineEval, toScreen } from './helpers';

/**
 * End-to-end verification of features that previously had only unit tests
 * (feature matrix TESTED → VERIFIED): each test drives the real tool or
 * command in the production build and checks document data and pixels.
 */
const rgb = async (page: Page, x: number, y: number) => (await sample(page, x, y)).slice(0, 3);
const WHITE = [255, 255, 255];
const fill = (page: Page, id: string, c: [number, number, number]) =>
  engineEval(page, `(e) => { const s = e.active(); const n = s.doc.nodes['${id}']; s.execute('c', (d) => ({ ...d, nodes: { ...d.nodes, [n.id]: { ...n, fills: [{ ...n.fills[0], paint: { type: 'solid', color: { r: ${c[0]}, g: ${c[1]}, b: ${c[2]}, a: 1 } } }], strokes: [], rev: n.rev + 1 } } })); }`);
const select = (page: Page, ids: string[]) => engineEval(page, `(e) => e.select(${JSON.stringify(ids)})`);
/** value of the pixel selection at a world point (0 = not selected, 255 = selected) */
const selAt = (page: Page, x: number, y: number) =>
  engineEval<number>(page, `(e) => { const m = e.active().rasterSelection; if (!m) return 0; const ix = Math.floor(${x} - m.x), iy = Math.floor(${y} - m.y); return ix < 0 || iy < 0 || ix >= m.width || iy >= m.height ? 0 : m.data[iy * m.width + ix]; }`);
const points = async (page: Page, id: string) => (await doc(page)).nodes[id].geometry!.subpaths[0].points;

test.describe('Vector tools and commands (VEC-04, VEC-08, VEC-17, VEC-19)', () => {
  test('add / delete / convert anchor tools edit the path where clicked', async ({ page }) => {
    await freshApp(page);
    await newDocument(page, 400, 300, 'Anchors');
    await tool(page, 'rect');
    await dragWorld(page, 100, 100, 300, 200);
    const id = nodesOfType(await doc(page), 'path')[0].id;
    expect(await points(page, id)).toHaveLength(4);
    await tool(page, 'addAnchor');
    await clickWorld(page, 200, 100); // middle of the top edge
    let pts = await points(page, id);
    expect(pts).toHaveLength(5);
    expect(pts.some((p) => Math.abs(p.x - 200) < 1 && Math.abs(p.y - 100) < 1)).toBe(true);
    await tool(page, 'deleteAnchor');
    await clickWorld(page, 100, 100); // top-left corner
    pts = await points(page, id);
    expect(pts).toHaveLength(4);
    expect(pts.some((p) => Math.abs(p.x - 100) < 1 && Math.abs(p.y - 100) < 1)).toBe(false);
    // convert: dragging from a corner pulls out symmetric handles
    await tool(page, 'convertAnchor');
    await dragWorld(page, 300, 200, 340, 240, 6);
    const c = (await points(page, id)).find((p) => Math.abs(p.x - 300) < 1 && Math.abs(p.y - 200) < 1)!;
    expect(Math.hypot(c.outX - c.x, c.outY - c.y)).toBeGreaterThan(20);
    expect(c.inX - c.x).toBeCloseTo(-(c.outX - c.x), 3);
    // each edit is one undo step
    await page.keyboard.press('Control+z');
    await page.keyboard.press('Control+z');
    await page.keyboard.press('Control+z');
    expect(await points(page, id)).toHaveLength(4);
    expect((await points(page, id)).some((p) => Math.abs(p.x - 100) < 1 && Math.abs(p.y - 100) < 1)).toBe(true);
  });

  test('Pathfinder subtract, intersect, exclude and divide give the right areas', async ({ page }) => {
    await freshApp(page);
    await newDocument(page, 400, 300, 'Pathfinder');
    await tool(page, 'rect');
    await dragWorld(page, 100, 100, 200, 200);
    await dragWorld(page, 150, 150, 250, 250);
    const [a, b] = nodesOfType(await doc(page), 'path').map((n) => n.id);
    await fill(page, a, [200, 0, 0]);
    await fill(page, b, [200, 0, 0]);
    const probe = async () => [await rgb(page, 125, 125), await rgb(page, 175, 175), await rgb(page, 225, 225)].map((c) => (c.join() === WHITE.join() ? 0 : 1));
    for (const [op, expected, paths] of [
      ['subtract', [1, 0, 0], 1], // back minus front
      ['intersect', [0, 1, 0], 1],
      ['exclude', [1, 0, 1], 1],
      ['divide', [1, 1, 1], 3],
    ] as const) {
      await select(page, [a, b]);
      await command(page, `object.pathfinder.${op}`);
      expect(await probe(), op).toEqual(expected);
      expect(nodesOfType(await doc(page), 'path'), op).toHaveLength(paths);
      await page.keyboard.press('Control+z');
      expect(nodesOfType(await doc(page), 'path')).toHaveLength(2);
    }
  });

  test('compound path (Ctrl+8) makes a hole with even-odd; release (Ctrl+Alt+Shift+8) splits it again', async ({ page }) => {
    await freshApp(page);
    await newDocument(page, 400, 300, 'Compound');
    await tool(page, 'rect');
    await dragWorld(page, 50, 50, 250, 250);
    await dragWorld(page, 100, 100, 200, 200);
    const [a, b] = nodesOfType(await doc(page), 'path').map((n) => n.id);
    await fill(page, a, [0, 0, 180]);
    await fill(page, b, [0, 0, 180]);
    await select(page, [a, b]);
    await page.mouse.move(5, 5);
    await page.keyboard.press('Control+8');
    const d = await doc(page);
    expect(nodesOfType(d, 'path')).toHaveLength(1);
    expect(nodesOfType(d, 'path')[0].geometry!.subpaths).toHaveLength(2);
    expect(await rgb(page, 75, 75)).toEqual([0, 0, 180]);
    expect(await rgb(page, 150, 150)).toEqual(WHITE); // the hole
    await page.keyboard.press('Control+Alt+Shift+8');
    expect(nodesOfType(await doc(page), 'path')).toHaveLength(2);
  });

  test('Align panel: left and vertical-centre alignment of three objects', async ({ page }) => {
    await freshApp(page);
    await newDocument(page, 400, 300, 'Align');
    await tool(page, 'rect');
    await dragWorld(page, 40, 20, 80, 60);
    await dragWorld(page, 150, 120, 210, 150);
    await dragWorld(page, 260, 200, 300, 280);
    const ids = nodesOfType(await doc(page), 'path').map((n) => n.id);
    for (const id of ids) await fill(page, id, [0, 120, 0]);
    await engineEval(page, `(e) => e.store.set((s) => ({ panels: { ...s.panels, align: { collapsed: false, visible: true } } }))`);
    await select(page, ids);
    await page.getByTestId('align-left').click();
    for (const y of [40, 135, 240]) {
      expect(await rgb(page, 42, y)).toEqual([0, 120, 0]); // every object now starts at x = 40
      expect(await rgb(page, 37, y)).toEqual(WHITE);
    }
    await page.getByTestId('align-vcenter').click();
    // all three share the centre of the selection's bounds (y = 150)
    for (const x of [45, 60, 75]) expect(await rgb(page, x, 150)).toEqual([0, 120, 0]);
    expect(await rgb(page, 45, 40)).toEqual(WHITE);
  });
});

test.describe('Raster selection and retouching tools (RAS-04, RAS-06, RAS-09, RAS-10, RAS-12)', () => {
  async function pixelLayerWithStripe(page: Page) {
    await freshApp(page);
    await newDocument(page, 400, 300, 'Pixels');
    await command(page, 'layer.newPixel');
    await tool(page, 'brush');
    await engineEval(page, `(e) => { e.setColors({ fill: { r: 220, g: 20, b: 20, a: 1 } }); e.setOptions({ brush: { ...e.state.options.brush, size: 30, hardness: 1 } }); }`);
    await dragWorld(page, 60, 80, 340, 80, 16);
  }

  test('lasso and polygonal lasso select the enclosed area', async ({ page }) => {
    await freshApp(page);
    await newDocument(page, 400, 300, 'Lasso');
    await tool(page, 'lasso');
    const a = await toScreen(page, 50, 50);
    const pts = [[150, 50], [150, 150], [50, 150], [50, 50]].map(([x, y]) => toScreen(page, x, y));
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    for (const p of await Promise.all(pts)) await page.mouse.move(p.x, p.y, { steps: 6 });
    await page.mouse.up();
    expect(await selAt(page, 100, 100)).toBe(255);
    expect(await selAt(page, 200, 100)).toBe(0);
    // polygonal lasso: click four corners, Enter closes (replaces the selection)
    await tool(page, 'polyLasso');
    for (const [x, y] of [[220, 60], [350, 60], [350, 200], [220, 200]]) await clickWorld(page, x, y);
    await page.keyboard.press('Enter');
    expect(await selAt(page, 300, 150)).toBe(255);
    expect(await selAt(page, 100, 100)).toBe(0);
  });

  test('magic wand selects the clicked colour region only', async ({ page }) => {
    await pixelLayerWithStripe(page);
    await tool(page, 'magicWand');
    await clickWorld(page, 200, 80);
    expect(await selAt(page, 200, 80)).toBe(255);
    expect(await selAt(page, 100, 80)).toBe(255); // same stripe, contiguous
    expect(await selAt(page, 200, 140)).toBe(0); // background
  });

  test('selection commands: invert, expand and feather change the mask as specified', async ({ page }) => {
    await freshApp(page);
    await newDocument(page, 400, 300, 'Selection ops');
    await tool(page, 'marqueeRect');
    await dragWorld(page, 100, 100, 200, 200);
    expect(await selAt(page, 150, 150)).toBe(255);
    await command(page, 'select.invert');
    expect(await selAt(page, 150, 150)).toBe(0);
    expect(await selAt(page, 50, 50)).toBe(255);
    await command(page, 'select.invert');
    // expand by 10 px
    await command(page, 'select.expand');
    await page.getByTestId('prompt-input').fill('10');
    await page.getByTestId('prompt-ok').click();
    expect(await selAt(page, 205, 150)).toBe(255);
    expect(await selAt(page, 215, 150)).toBe(0);
    // feather by 8 px: partial values around the edge
    await command(page, 'select.feather');
    await page.getByTestId('prompt-input').fill('8');
    await page.getByTestId('prompt-ok').click();
    const edge = await selAt(page, 210, 150);
    expect(edge).toBeGreaterThan(20);
    expect(edge).toBeLessThan(235);
    expect(await selAt(page, 150, 150)).toBe(255);
  });

  test('clone stamp copies pixels from the Alt-clicked source', async ({ page }) => {
    await pixelLayerWithStripe(page);
    await tool(page, 'clone');
    await clickWorld(page, 200, 80, { modifiers: ['Alt'] }); // source on the stripe
    await dragWorld(page, 200, 200, 230, 200, 6); // paint 120 px below
    const c = await rgb(page, 215, 200);
    expect(c[0]).toBeGreaterThan(180);
    expect(c[1]).toBeLessThan(80);
    expect(await rgb(page, 215, 250)).toEqual(WHITE);
  });

  test('dodge lightens, burn darkens and sponge desaturates painted pixels', async ({ page }) => {
    await pixelLayerWithStripe(page);
    const before = await rgb(page, 100, 80);
    await tool(page, 'dodge');
    await dragWorld(page, 80, 80, 120, 80, 8);
    const dodged = await rgb(page, 100, 80);
    expect(dodged[1] + dodged[2]).toBeGreaterThan(before[1] + before[2]);
    await tool(page, 'burn');
    await dragWorld(page, 180, 80, 220, 80, 8);
    const burnt = await rgb(page, 200, 80);
    expect(burnt[0]).toBeLessThan(before[0]);
    await tool(page, 'sponge');
    await dragWorld(page, 280, 80, 320, 80, 8);
    const sp = await rgb(page, 300, 80);
    const sat = (c: number[]) => Math.max(...c) - Math.min(...c);
    expect(sat(sp)).toBeLessThan(sat(before));
  });
});

test.describe('Files and preferences (IO-02, UI-09)', () => {
  test('older .formative files (v1, v2) open through File › Open, are upgraded and keep their content', async ({ page }) => {
    await freshApp(page);
    for (const [name, paths, text] of [['vector-basic', 3, null], ['typography-cjk', 0, '直排文字']] as const) {
      await page.getByTestId('file-open').setInputFiles({ name: `${name}.formative`, mimeType: 'application/octet-stream', buffer: readFileSync(`tests/fixtures/${name}.formative`) });
      await expect(page.getByTestId('home')).toBeHidden();
      await expect(page.locator('.toasts')).toContainText(/已從舊版格式升級|Upgraded from an older format/);
      const d = await doc(page);
      expect(await engineEval<number>(page, `(e) => e.active().doc.formatVersion`)).toBe(3);
      expect(nodesOfType(d, 'path')).toHaveLength(paths);
      if (text) expect(nodesOfType(d, 'text').map((t) => t.runs![0].text)).toContain(text);
    }
    await page.getByTestId('file-open').setInputFiles({ name: 'symbols-v2.formative', mimeType: 'application/octet-stream', buffer: readFileSync('tests/fixtures/symbols-v2.formative') });
    await expect.poll(async () => nodesOfType(await doc(page), 'symbol').length).toBe(3);
    expect(await engineEval<number>(page, `(e) => Object.keys(e.active().doc.symbols).length`)).toBe(1);
  });

  test('theme and language switch the whole interface and are remembered after reload', async ({ page }) => {
    await freshApp(page);
    const theme0 = await page.evaluate(() => document.documentElement.dataset.theme);
    await command(page, 'view.theme');
    const theme1 = await page.evaluate(() => document.documentElement.dataset.theme);
    expect(theme1).not.toBe(theme0);
    const bg = (await page.evaluate(() => getComputedStyle(document.body).backgroundColor)) as string;
    const home = page.getByTestId('home-new');
    const label0 = await home.textContent();
    await command(page, 'window.language');
    await expect(home).not.toHaveText(label0!);
    const label1 = await home.textContent();
    await page.reload();
    await expect(page.getByTestId('home')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe(theme1);
    expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe(bg);
    await expect(home).toHaveText(label1!);
  });
});
