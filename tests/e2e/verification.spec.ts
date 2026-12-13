import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { freshApp, newDocument, tool, command, clickWorld, dragWorld, doc, nodesOfType, sample, engineEval, toScreen, makePng } from './helpers';
import { FORMAT_VERSION } from '../../src/core/document/types';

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

test.describe('Layer merging (Photoshop Layer menu)', () => {
  /** a pixel layer with a red stripe, a blue rectangle above it (50 % opacity, Multiply) and a hidden green one on top */
  async function stack(page: Page) {
    await freshApp(page);
    await newDocument(page, 400, 300, 'Merge');
    await command(page, 'layer.newPixel');
    await tool(page, 'brush');
    await engineEval(page, `(e) => { e.setColors({ fill: { r: 220, g: 20, b: 20, a: 1 } }); e.setOptions({ brush: { ...e.state.options.brush, size: 30, hardness: 1 } }); }`);
    await dragWorld(page, 60, 80, 340, 80, 16);
    await tool(page, 'rect');
    await dragWorld(page, 150, 50, 250, 150);
    await dragWorld(page, 20, 200, 80, 260);
    const [blue, green] = nodesOfType(await doc(page), 'path').map((n) => n.id);
    await fill(page, blue, [0, 0, 255]);
    await fill(page, green, [0, 200, 0]);
    await engineEval(page, `(e) => { const s = e.active(); s.execute('p', (d) => ({ ...d, nodes: { ...d.nodes, ['${blue}']: { ...d.nodes['${blue}'], opacity: 0.5, blendMode: 'multiply', rev: d.nodes['${blue}'].rev + 1 }, ['${green}']: { ...d.nodes['${green}'], visible: false, rev: d.nodes['${green}'].rev + 1 } } })); }`);
    return { blue, green };
  }
  const probe = async (page: Page) => [await rgb(page, 100, 80), await rgb(page, 200, 80), await rgb(page, 200, 120), await rgb(page, 300, 200), await rgb(page, 50, 230)];

  test('Merge Down (Ctrl+E) keeps the picture: blend mode and opacity act as before; one undo step', async ({ page }) => {
    const { blue } = await stack(page);
    const before = await probe(page);
    expect(before[1][2]).toBeLessThan(200); // the multiply over red is not plain blue
    await select(page, [blue]);
    await page.keyboard.press('Control+e');
    await expect.poll(async () => nodesOfType(await doc(page), 'path').length).toBe(1); // only the hidden green rectangle is left
    const merged = nodesOfType(await doc(page), 'raster');
    expect(merged).toHaveLength(1);
    expect(merged[0].name).toBe('Pixel Layer');
    const after = await probe(page);
    for (let i = 0; i < before.length; i++) for (let k = 0; k < 3; k++) expect(Math.abs(after[i][k] - before[i][k]), `probe ${i}`).toBeLessThanOrEqual(2);
    await page.keyboard.press('Control+z');
    expect(nodesOfType(await doc(page), 'path')).toHaveLength(2);
  });

  test('Merge Visible keeps hidden layers; Flatten Image puts everything on the white background and discards hidden layers', async ({ page }) => {
    const { green } = await stack(page);
    const before = await probe(page);
    await command(page, 'layer.mergeVisible');
    let d = await doc(page);
    expect(nodesOfType(d, 'raster')).toHaveLength(1);
    expect(nodesOfType(d, 'path').map((n) => n.id)).toEqual([green]); // the hidden one stays
    const after = await probe(page);
    for (let i = 0; i < before.length; i++) for (let k = 0; k < 3; k++) expect(Math.abs(after[i][k] - before[i][k]), `probe ${i}`).toBeLessThanOrEqual(2);
    await page.keyboard.press('Control+z');
    await command(page, 'layer.flatten');
    d = await doc(page);
    expect(nodesOfType(d, 'path')).toHaveLength(0);
    const [bg] = nodesOfType(d, 'raster');
    expect(bg.name).toBe('Background');
    // the empty area is now opaque white pixels in the layer itself
    const alpha = await engineEval<number>(page, `(e) => { const s = e.active(); const n = s.doc.nodes['${bg.id}']; return s.res.rasters.get(n.rasterId).readRect(350, 280, 1, 1)[3]; }`);
    expect(alpha).toBe(255);
    expect(await rgb(page, 50, 230)).toEqual(WHITE); // the hidden green rectangle was discarded
  });
});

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

  test('Pathfinder panel: Trim, Merge, Crop, Outline and Minus Back render the right pixels', async ({ page }) => {
    await freshApp(page);
    await newDocument(page, 400, 300, 'Pathfinder 2');
    await tool(page, 'rect');
    await dragWorld(page, 100, 100, 200, 200);
    await dragWorld(page, 150, 150, 250, 250);
    const [a, b] = nodesOfType(await doc(page), 'path').map((n) => n.id);
    await fill(page, a, [200, 0, 0]);
    await fill(page, b, [0, 0, 200]);
    await engineEval(page, `(e) => e.store.set((s) => ({ panels: { ...s.panels, align: { collapsed: false, visible: true } } }))`);
    const RED = [200, 0, 0];
    const BLUE = [0, 0, 200];
    const at = async () => [await rgb(page, 125, 125), await rgb(page, 175, 175), await rgb(page, 225, 225)];
    const cases: Array<[string, number[][], number]> = [
      ['trim', [RED, BLUE, BLUE], 2],
      ['merge', [RED, BLUE, BLUE], 2],
      ['crop', [WHITE, RED, WHITE], 1], // only the part of A inside B survives
      ['minusBack', [WHITE, WHITE, BLUE], 1],
    ];
    for (const [op, expected, n] of cases) {
      await select(page, [a, b]);
      await page.getByTestId(`pathfinder-${op}`).click();
      expect(await at(), op).toEqual(expected);
      const paths = nodesOfType(await doc(page), 'path');
      expect(paths, op).toHaveLength(n);
      expect(paths.every((p) => op === 'minusBack' || !p.strokes?.length), op).toBe(true);
      await page.keyboard.press('Control+z');
      expect(nodesOfType(await doc(page), 'path')).toHaveLength(2);
    }
    // Outline: no fill anywhere inside, coloured edges on the face boundaries
    await select(page, [a, b]);
    await page.getByTestId('pathfinder-outline').click();
    expect(nodesOfType(await doc(page), 'path')).toHaveLength(3);
    expect(await rgb(page, 125, 125)).toEqual(WHITE);
    expect(await rgb(page, 175, 175)).toEqual(WHITE);
    expect(await rgb(page, 100, 125)).not.toEqual(WHITE);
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
    // the field opens with the default already in it (no empty first frame that typing could race with)
    await expect(page.getByTestId('prompt-input')).toHaveValue('4');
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

  test('clone stamp "Sample all layers" copies from the layers below onto an empty layer', async ({ page }) => {
    await pixelLayerWithStripe(page);
    await command(page, 'layer.newPixel');
    const top = await engineEval<string>(page, '(e) => e.active().selection[0]');
    await tool(page, 'clone');
    // current layer only (the default): the new layer is empty, so nothing is copied
    await clickWorld(page, 200, 80, { modifiers: ['Alt'] });
    await dragWorld(page, 200, 200, 230, 200, 6);
    expect(await rgb(page, 215, 200)).toEqual(WHITE);
    await page.getByTestId('opt-clone-sample-all').check();
    await clickWorld(page, 200, 80, { modifiers: ['Alt'] });
    await dragWorld(page, 200, 200, 230, 200, 6);
    const c = await rgb(page, 215, 200);
    expect(c[0]).toBeGreaterThan(180);
    expect(c[1]).toBeLessThan(80);
    // the copy is on the top layer: hiding it shows white again; the stripe layer is untouched
    await engineEval(page, `(e) => { const s = e.active(); s.execute('hide', (d) => ({ ...d, nodes: { ...d.nodes, ['${top}']: { ...d.nodes['${top}'], visible: false, rev: d.nodes['${top}'].rev + 1 } } })); }`);
    expect(await rgb(page, 215, 200)).toEqual(WHITE);
  });

  test('pixel selection: Ctrl+C then Ctrl+Shift+V pastes just those pixels in place on a new layer; Ctrl+X cuts; Ctrl+V centres', async ({ page }) => {
    await pixelLayerWithStripe(page);
    const rasters = async () => nodesOfType(await doc(page), 'raster').map((n) => n.id);
    const [orig] = await rasters();
    await tool(page, 'marqueeRect');
    await dragWorld(page, 100, 60, 160, 100);
    await page.keyboard.press('Control+c');
    await page.keyboard.press('Control+Shift+v');
    await expect.poll(async () => (await rasters()).length).toBe(2);
    expect(await selAt(page, 130, 80)).toBe(0); // pasting drops the pixel selection
    // with the original hidden only the copied block shows, at the same spot
    await engineEval(page, `(e) => { const s = e.active(); s.execute('hide', (d) => ({ ...d, nodes: { ...d.nodes, ['${orig}']: { ...d.nodes['${orig}'], visible: false, rev: d.nodes['${orig}'].rev + 1 } } })); }`);
    expect((await rgb(page, 130, 80))[1]).toBeLessThan(80);
    expect(await rgb(page, 200, 80)).toEqual(WHITE);
    expect(await rgb(page, 90, 80)).toEqual(WHITE);
    await page.keyboard.press('Control+z'); // un-hide
    await page.keyboard.press('Control+z'); // un-paste: one step, and the selection is back
    expect(await rasters()).toEqual([orig]);
    expect(await selAt(page, 130, 80)).toBe(255);
    // cut: a hole in the layer, then Paste puts the block back on a new layer
    await engineEval(page, `(e) => e.select(['${orig}'])`);
    await page.keyboard.press('Control+x');
    await expect.poll(async () => (await rgb(page, 130, 80)).join()).toBe(WHITE.join());
    expect((await rgb(page, 200, 80))[1]).toBeLessThan(80);
    await page.keyboard.press('Control+v');
    await expect.poll(async () => (await rasters()).length).toBe(2);
  });

  test('paint bucket fills the clicked stripe, magic eraser erases it, All layers fills on an empty layer above; one undo step each', async ({ page }) => {
    await pixelLayerWithStripe(page);
    await engineEval(page, `(e) => e.setColors({ fill: { r: 20, g: 40, b: 230, a: 1 } })`);
    await tool(page, 'paintBucket');
    await expect(page.getByTestId('opt-bucket-tolerance')).toBeVisible();
    await clickWorld(page, 200, 80);
    expect(await rgb(page, 200, 80)).toEqual([20, 40, 230]);
    expect(await rgb(page, 200, 150)).toEqual(WHITE); // the empty area below the stripe is not filled
    await page.keyboard.press('Control+z');
    expect((await rgb(page, 200, 80))[0]).toBeGreaterThan(180);
    await tool(page, 'magicEraser');
    await clickWorld(page, 200, 80);
    expect(await rgb(page, 200, 80)).toEqual(WHITE);
    await page.keyboard.press('Control+z');
    expect((await rgb(page, 200, 80))[0]).toBeGreaterThan(180);
    // All layers: the stripe on the layer below decides the area; the fill goes on the empty layer above
    await command(page, 'layer.newPixel');
    const top = await engineEval<string>(page, '(e) => e.active().selection[0]');
    await tool(page, 'paintBucket');
    await page.getByTestId('opt-bucket-all-layers').check();
    await clickWorld(page, 200, 80);
    expect(await rgb(page, 200, 80)).toEqual([20, 40, 230]);
    expect(await rgb(page, 200, 150)).toEqual(WHITE);
    await engineEval(page, `(e) => { const s = e.active(); s.execute('hide', (d) => ({ ...d, nodes: { ...d.nodes, ['${top}']: { ...d.nodes['${top}'], visible: false, rev: d.nodes['${top}'].rev + 1 } } })); }`);
    expect((await rgb(page, 200, 80))[0]).toBeGreaterThan(180);
  });

  test('a screenshot pasted from the system clipboard is placed into the document', async ({ page }) => {
    await freshApp(page);
    await newDocument(page, 400, 300, 'Paste');
    const png = await makePng(page, 40, 30, [0, 128, 255]);
    await page.evaluate((bytes) => {
      const dt = new DataTransfer();
      dt.items.add(new File([new Uint8Array(bytes)], 'screenshot.png', { type: 'image/png' }));
      // Firefox's ClipboardEvent constructor ignores `clipboardData`, so set it on the event itself
      const ev = new ClipboardEvent('paste', { bubbles: true, cancelable: true });
      Object.defineProperty(ev, 'clipboardData', { value: dt });
      document.body.dispatchEvent(ev);
    }, [...png]);
    await expect.poll(async () => nodesOfType(await doc(page), 'image').length).toBe(1);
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

  test('smudge drags the stripe colour into the white below; strength sets how far; one undo step', async ({ page }) => {
    await pixelLayerWithStripe(page);
    await tool(page, 'smudge');
    await expect(page.getByTestId('opt-smudge-strength')).toBeVisible();
    const pinkness = async (x: number) => {
      // how far below the stripe red reaches: sum of (255 − green) down the column
      let sum = 0;
      for (let y = 100; y <= 150; y += 5) sum += 255 - (await rgb(page, x, y))[1];
      return sum;
    };
    expect(await pinkness(120)).toBe(0);
    await engineEval(page, `(e) => e.setOptions({ smudge: { ...e.state.options.smudge, size: 24, strength: 0.4 } })`);
    await dragWorld(page, 120, 80, 120, 150, 14);
    const weak = await pinkness(120);
    await engineEval(page, `(e) => e.setOptions({ smudge: { ...e.state.options.smudge, size: 24, strength: 0.85 } })`);
    await dragWorld(page, 280, 80, 280, 150, 14);
    const strong = await pinkness(280);
    expect(weak).toBeGreaterThan(0);
    expect(strong).toBeGreaterThan(weak);
    // where the smear fades, the colour is a mix of the stripe and the white
    // (red stays, green and blue rise together: not black, not another colour).
    // Measured (Chromium): 40 % fades out about 20 px below the stripe, 85 %
    // carries the stripe colour almost to the end of the 70 px stroke.
    const column = async (x: number) => {
      const out: number[][] = [];
      for (let y = 95; y <= 165; y += 2) out.push(await rgb(page, x, y));
      return out;
    };
    for (const x of [120, 280]) {
      const mixed = (await column(x)).filter((c) => c[1] > 40 && c[1] < 230);
      expect(mixed.length).toBeGreaterThan(0);
      for (const c of mixed) {
        expect(c[0]).toBeGreaterThan(215);
        expect(Math.abs(c[1] - c[2])).toBeLessThan(6);
      }
    }
    const fadesAt = async (x: number) => (await column(x)).findIndex((c) => c[1] > 128);
    expect(await fadesAt(280)).toBeGreaterThan((await fadesAt(120)) + 10);
    // each stroke is one undo step
    await command(page, 'edit.undo');
    expect(await pinkness(280)).toBe(0);
    expect(await pinkness(120)).toBe(weak);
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
      expect(await engineEval<number>(page, `(e) => e.active().doc.formatVersion`)).toBe(FORMAT_VERSION);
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

test.describe('Filters and adjustment layers (FLT-02, FLT-03, FLT-04, MSK-05)', () => {
  /** An opaque pixel layer: white, with a hard-edged orange bar (y 60..100). */
  async function bar(page: Page) {
    await freshApp(page);
    await newDocument(page, 400, 200, 'Filters');
    await command(page, 'layer.newPixel');
    await tool(page, 'brush');
    await engineEval(page, `(e) => { e.setColors({ fill: { r: 255, g: 255, b: 255, a: 1 } }); e.setOptions({ brush: { ...e.state.options.brush, size: 260, hardness: 1 } }); }`);
    await dragWorld(page, 4, 100, 396, 100, 24); // stays on the canvas; the 260 px brush covers the whole layer
    await engineEval(page, `(e) => { e.setColors({ fill: { r: 200, g: 100, b: 40, a: 1 } }); e.setOptions({ brush: { ...e.state.options.brush, size: 40, hardness: 1 } }); }`);
    await dragWorld(page, 20, 80, 380, 80, 20);
  }
  const line = async (page: Page, xs: number[], y: number) => Promise.all(xs.map((x) => rgb(page, x, y)));
  const diff = (a: number[][], b: number[][]) => a.reduce((s, c, i) => s + Math.abs(c[0] - b[i][0]) + Math.abs(c[1] - b[i][1]) + Math.abs(c[2] - b[i][2]), 0);
  async function applyFilter(page: Page, id: string) {
    await command(page, `filter.${id}`);
    await expect(page.getByTestId('dialog-pixel-op')).toBeVisible();
    await page.getByTestId('apply-pixel-op').click();
    await expect(page.getByTestId('dialog-pixel-op')).toBeHidden();
  }

  // one test per filter, so a slow or stuck filter in one browser is identified by name
  const pts: Array<[number, number]> = [];
  for (const x of [60, 200, 340]) for (const y of [56, 60, 64, 96, 100, 104]) pts.push([x, y]);
  for (const x of [0, 4, 8, 12, 388, 392, 396, 400]) pts.push([x, 80]);
  const probe = (page: Page) => page.evaluate((ps) => ps.map(([x, y]) => (window as unknown as { __formative: { sample(x: number, y: number): number[] } }).__formative.sample(x, y).slice(0, 3)), pts);
  const flat = (page: Page) => line(page, [150, 160, 170, 180, 190, 200, 210, 220], 80);
  for (const id of ['boxBlur', 'motionBlur', 'radialBlur', 'gaussianBlur', 'sharpen', 'unsharpMask', 'highPass', 'addNoise', 'median', 'denoise']) {
    test(`filter ${id} changes the pixels it should, as one undo step`, async ({ page }) => {
      test.setTimeout(240_000);
      await bar(page);
      const before = await probe(page);
      const flat0 = await flat(page);
      await applyFilter(page, id);
      const after = await probe(page);
      const flatA = await flat(page);
      if (id === 'addNoise') expect(diff(flatA, flat0)).toBeGreaterThan(20); // a flat area is no longer flat
      else if (id === 'highPass') expect(Math.abs(flatA[3][0] - 128)).toBeLessThan(30); // flat → mid grey
      else if (id === 'median' || id === 'denoise') expect(diff(flatA, flat0)).toBeLessThan(10); // smoothing keeps a flat area flat
      else expect(diff(after, before)).toBeGreaterThan(30); // blurs and sharpening change the edges
      await page.keyboard.press('Control+z');
      expect(diff(await probe(page), before)).toBe(0);
    });
  }

  test('noise then median: the median removes most of the noise again', async ({ page }) => {
    test.setTimeout(240_000);
    await bar(page);
    const flat0 = await flat(page);
    await applyFilter(page, 'addNoise');
    const noisy = diff(await flat(page), flat0);
    expect(noisy).toBeGreaterThan(20);
    await applyFilter(page, 'median');
    expect(diff(await flat(page), flat0)).toBeLessThan(noisy / 2);
  });

  test('each of the 11 adjustment layers changes the pixels below it; deleting it restores them', async ({ page }) => {
    test.setTimeout(120_000);
    await bar(page);
    const base = await rgb(page, 200, 80);
    const sat = (c: number[]) => Math.max(...c) - Math.min(...c);
    const sum = (c: number[]) => c[0] + c[1] + c[2];
    const cases: Array<[string, () => Promise<void>, (c: number[]) => boolean]> = [
      ['brightnessContrast', () => setField(page, 'adj-brightness', '60'), (c) => sum(c) > sum(base) + 30],
      ['levels', () => setField(page, 'adj-inBlack', '80'), (c) => sum(c) < sum(base) - 30],
      ['curves', () => dragCurve(page), (c) => sum(c) > sum(base) + 30],
      ['exposure', () => setField(page, 'adj-exposure', '1'), (c) => sum(c) > sum(base) + 30],
      ['hueSaturation', () => setField(page, 'adj-saturation', '-100'), (c) => sat(c) < 6],
      ['vibrance', () => setField(page, 'adj-saturation', '-100'), (c) => sat(c) < sat(base) - 40],
      ['colorBalance', () => page.locator('.sub-group').nth(1).locator('input[type=range]').first().fill('100'), (c) => c[0] > base[0] + 10 || c[1] < base[1] - 10],
      ['blackWhite', async () => {}, (c) => sat(c) < 3],
      ['invert', async () => {}, (c) => Math.abs(c[0] - (255 - base[0])) <= 2 && Math.abs(c[2] - (255 - base[2])) <= 2],
      ['threshold', async () => {}, (c) => c.every((v) => v === 0 || v === 255)],
      ['posterize', async () => {}, (c) => c.every((v) => v % 85 <= 1 || v % 85 >= 84)],
    ];
    for (const [kind, set, ok] of cases) {
      await command(page, `layer.adjustment.${kind}`);
      await set();
      await expect.poll(async () => ok(await rgb(page, 200, 80)), { message: kind }).toBe(true);
      const adj = nodesOfType(await doc(page), 'adjustment')[0].id;
      await select(page, [adj]);
      await command(page, 'layer.delete');
      expect(nodesOfType(await doc(page), 'adjustment'), kind).toHaveLength(0);
      expect(await rgb(page, 200, 80), kind).toEqual(base);
    }
  });

  async function setField(page: Page, testId: string, v: string) {
    const f = page.getByTestId(testId);
    await f.fill(v);
    await f.press('Enter');
  }
  async function dragCurve(page: Page) {
    const box = (await page.locator('svg.curve-editor').boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height * 0.2, { steps: 6 });
    await page.mouse.up();
  }
});

test.describe('About (UI-15)', () => {
  test('Help › About shows version, commit, build date and the native format version', async ({ page }) => {
    await freshApp(page);
    await command(page, 'help.about');
    await expect(page.getByTestId('dialog-about')).toBeVisible();
    await expect(page.getByTestId('about-version')).toContainText('0.1.0');
    await expect(page.getByTestId('about-format')).toContainText(String(FORMAT_VERSION));
    await expect(page.getByTestId('about-commit')).toHaveText(/[0-9a-f]{7,40}|unknown/);
  });
});

/** Bounding box of non-white pixels in a world rectangle, sampled every `step` units (one browser call). */
const inkBox = (page: Page, x0: number, y0: number, x1: number, y1: number, step = 2) =>
  page.evaluate(([a, b, c, d, st]) => {
    const f = (window as unknown as { __formative: { sample(x: number, y: number): number[] } }).__formative;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity, ink = 0;
    for (let y = b; y <= d; y += st)
      for (let x = a; x <= c; x += st) {
        const p = f.sample(x, y);
        if (p[0] + p[1] + p[2] < 600) {
          ink++;
          minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y);
        }
      }
    return { minX, minY, maxX, maxY, w: maxX - minX, h: maxY - minY, ink };
  }, [x0, y0, x1, y1, step] as const);

test.describe('Path operations and character styles (VEC-15, VEC-16, TXT-04)', () => {
  test('offset path (+10 px) and outline stroke produce the expected filled geometry', async ({ page }) => {
    test.setTimeout(120_000); // pixel scans are slow in WebKit
    await freshApp(page);
    await newDocument(page, 400, 300, 'Offset');
    await tool(page, 'rect');
    await dragWorld(page, 100, 100, 200, 200);
    const id = nodesOfType(await doc(page), 'path')[0].id;
    await fill(page, id, [0, 90, 200]);
    await select(page, [id]);
    await command(page, 'object.offsetPath');
    await page.getByTestId('offset-distance').fill('10');
    await page.getByTestId('offset-distance').press('Tab');
    await page.getByTestId('apply-offset').click();
    expect(nodesOfType(await doc(page), 'path')).toHaveLength(2);
    const b = await inkBox(page, 60, 60, 240, 240, 1);
    expect(b.minX).toBeGreaterThanOrEqual(89);
    expect(b.minX).toBeLessThanOrEqual(91);
    expect(b.maxX).toBeGreaterThanOrEqual(209);
    expect(b.maxX).toBeLessThanOrEqual(211);
    // outline stroke: a 12 px stroke becomes a filled path that looks the same
    await page.keyboard.press('Control+z');
    await engineEval(page, `(e) => { const s = e.active(); const n = s.doc.nodes['${id}']; s.execute('st', (d) => ({ ...d, nodes: { ...d.nodes, [n.id]: { ...n, fills: [], strokes: [{ ...(n.strokes[0] ?? {}), id: 'st1', enabled: true, paint: { type: 'solid', color: { r: 0, g: 0, b: 0, a: 1 } }, width: 12, opacity: 1, align: 'center', cap: 'butt', join: 'miter', miterLimit: 10, dash: [], dashOffset: 0, widthProfile: null }], rev: n.rev + 1 } } })); e.select(['${id}']); }`);
    const before = await inkBox(page, 60, 60, 240, 240, 1);
    await command(page, 'object.outlineStroke');
    const n = nodesOfType(await doc(page), 'path')[0] as unknown as { fills: unknown[]; strokes: unknown[] };
    expect(n.fills.length).toBe(1);
    expect(n.strokes.filter((x) => (x as { enabled: boolean }).enabled)).toHaveLength(0);
    const after = await inkBox(page, 60, 60, 240, 240, 1);
    expect(after).toEqual(before);
    expect(await rgb(page, 150, 150)).toEqual(WHITE); // still a ring
  });

  test('join connects two open paths; reverse flips the anchor order', async ({ page }) => {
    await freshApp(page);
    await newDocument(page, 400, 300, 'Join');
    await tool(page, 'pen');
    await clickWorld(page, 50, 100);
    await clickWorld(page, 150, 100);
    await page.keyboard.press('Escape');
    await engineEval(page, `(e) => e.select([])`);
    await tool(page, 'pen');
    await clickWorld(page, 250, 100);
    await clickWorld(page, 350, 150);
    await page.keyboard.press('Escape');
    const ids = nodesOfType(await doc(page), 'path').map((n) => n.id);
    expect(ids).toHaveLength(2);
    await select(page, ids);
    await command(page, 'object.join');
    const joined = nodesOfType(await doc(page), 'path');
    expect(joined).toHaveLength(1);
    const pts = joined[0].geometry!.subpaths[0].points;
    expect(pts).toHaveLength(4);
    await select(page, [joined[0].id]);
    await command(page, 'object.reverse');
    const rev = nodesOfType(await doc(page), 'path')[0].geometry!.subpaths[0].points;
    expect(rev.map((p) => [Math.round(p.x), Math.round(p.y)])).toEqual(pts.map((p) => [Math.round(p.x), Math.round(p.y)]).reverse());
  });

  test('simplify removes redundant anchors without moving the line; apply transform bakes a rotation into the geometry', async ({ page }) => {
    test.setTimeout(120_000); // pixel scans are slow in WebKit
    await freshApp(page);
    await newDocument(page, 400, 300, 'Simplify');
    // a straight polyline with redundant collinear anchors, drawn with the pen
    await tool(page, 'pen');
    for (const x of [40, 90, 140, 190, 240, 290, 340]) await clickWorld(page, x, 150);
    await page.keyboard.press('Escape');
    const id = nodesOfType(await doc(page), 'path')[0].id;
    expect(await points(page, id)).toHaveLength(7);
    await engineEval(page, `(e) => { const s = e.active(); const n = s.doc.nodes['${id}']; s.execute('w', (d) => ({ ...d, nodes: { ...d.nodes, [n.id]: { ...n, strokes: n.strokes.map((st) => ({ ...st, width: 6, paint: { type: 'solid', color: { r: 0, g: 0, b: 0, a: 1 } } })), rev: n.rev + 1 } } })); e.select(['${id}']); }`);
    const before = await inkBox(page, 20, 120, 380, 180, 1);
    await command(page, 'object.simplify');
    const pts = await points(page, id);
    expect(pts.length).toBeLessThan(7);
    expect(pts.length).toBeGreaterThanOrEqual(2);
    for (const p of pts) expect(Math.abs(p.y - 150)).toBeLessThan(1.01);
    expect(await inkBox(page, 20, 120, 380, 180, 1)).toEqual(before);
    // rotate 90° about (190,150) as an object transform, then bake it
    await engineEval(page, `(e) => { const s = e.active(); const n = s.doc.nodes['${id}']; s.execute('r', (d) => ({ ...d, nodes: { ...d.nodes, [n.id]: { ...n, transform: [0, 1, -1, 0, 340, -40], rev: n.rev + 1 } } })); e.select(['${id}']); }`);
    const rotated = await inkBox(page, 20, 0, 380, 300, 1);
    expect(rotated.h).toBeGreaterThan(250); // now vertical
    await command(page, 'object.applyTransform');
    const n = (await doc(page)).nodes[id];
    expect(n.transform).toEqual([1, 0, 0, 1, 0, 0]);
    for (const p of n.geometry!.subpaths[0].points) expect(Math.abs(p.x - 190)).toBeLessThan(1.01);
    expect(await inkBox(page, 20, 0, 380, 300, 1)).toEqual(rotated);
  });

  test('Typography panel: size, tracking and weight change the rendered text', async ({ page }) => {
    test.setTimeout(120_000); // pixel scans are slow in WebKit
    await freshApp(page);
    await newDocument(page, 600, 300, 'Type');
    await tool(page, 'type');
    await clickWorld(page, 40, 100);
    await page.keyboard.type('Format 字型');
    await page.keyboard.press('Escape');
    const id = nodesOfType(await doc(page), 'text')[0].id;
    await engineEval(page, `(e) => { const s = e.active(); const n = s.doc.nodes['${id}']; s.execute('c', (d) => ({ ...d, nodes: { ...d.nodes, [n.id]: { ...n, runs: n.runs.map((r) => ({ ...r, style: { ...r.style, fontSize: 24, color: { r: 0, g: 0, b: 0, a: 1 } } })), rev: n.rev + 1 } } })); e.select(['${id}']); }`);
    await engineEval(page, `(e) => e.store.set((s) => ({ panels: { ...s.panels, typography: { collapsed: false, visible: true } } }))`);
    const area = () => inkBox(page, 20, 40, 590, 280, 2);
    const b0 = await area();
    expect(b0.ink).toBeGreaterThan(10);
    await page.getByTestId('font-size').fill('48');
    await page.getByTestId('font-size').press('Enter');
    const b1 = await area();
    expect(b1.w).toBeGreaterThan(b0.w * 1.7);
    expect(b1.h).toBeGreaterThan(b0.h * 1.5);
    await page.getByTestId('tracking').fill('400');
    await page.getByTestId('tracking').press('Enter');
    const b2 = await area();
    expect(b2.w).toBeGreaterThan(b1.w * 1.2);
    await page.getByTestId('font-weight').selectOption('900');
    const b3 = await area();
    expect(b3.ink).toBeGreaterThan(b2.ink);
    const run = nodesOfType(await doc(page), 'text')[0].runs![0] as unknown as { style: { fontSize: number; tracking: number; fontWeight: number } };
    expect(run.style).toMatchObject({ fontSize: 48, tracking: 400, fontWeight: 900 });
  });
});

test.describe('PSD import (IO-14)', () => {
  test('a PSD written by an independent library opens through File › Open with layers, groups, masks and blending', async ({ page }) => {
    const { writePsdUint8Array } = await import('ag-psd');
    const W = 64, H = 48;
    const solid = (w: number, h: number, c: [number, number, number, number]) => {
      const data = new Uint8ClampedArray(w * h * 4);
      for (let i = 0; i < w * h; i++) data.set(c, i * 4);
      return { width: w, height: h, data } as unknown as ImageData;
    };
    const maskData = (w: number, h: number) => {
      const data = new Uint8ClampedArray(w * h * 4);
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const v = x < w / 2 ? 255 : 0; data.set([v, v, v, 255], (y * w + x) * 4); }
      return { width: w, height: h, data } as unknown as ImageData;
    };
    const psd = writePsdUint8Array({
      width: W, height: H, imageData: solid(W, H, [255, 255, 255, 255]),
      children: [
        { name: 'Background 背景', top: 0, left: 0, bottom: H, right: W, imageData: solid(W, H, [255, 255, 255, 255]) },
        { name: 'Red ★', top: 4, left: 6, bottom: 24, right: 36, opacity: 0.5, blendMode: 'multiply', imageData: solid(30, 20, [255, 0, 0, 255]) },
        { name: 'Group 群組', opened: true, children: [{ name: 'Masked', top: 26, left: 10, bottom: 46, right: 50, imageData: solid(40, 20, [0, 0, 255, 255]), mask: { top: 26, left: 10, bottom: 46, right: 50, defaultColor: 0, imageData: maskData(40, 20) } }] },
      ],
    }, { generateThumbnail: false });
    await freshApp(page);
    await page.getByTestId('file-open').setInputFiles({ name: 'layers.psd', mimeType: 'image/vnd.adobe.photoshop', buffer: Buffer.from(psd) });
    await expect(page.getByTestId('home')).toBeHidden();
    await expect.poll(async () => nodesOfType(await doc(page), 'raster').length).toBe(3);
    const d = await doc(page);
    expect(nodesOfType(d, 'raster').map((n) => n.name).sort()).toEqual(['Background 背景', 'Masked', 'Red ★'].sort());
    expect(nodesOfType(d, 'group').some((g) => g.name === 'Group 群組')).toBe(true);
    const red = await rgb(page, 20, 14); // 50 % red, multiply, over white
    expect(red[0]).toBeGreaterThan(245);
    expect(red[1]).toBeGreaterThan(115);
    expect(red[1]).toBeLessThan(140);
    expect(await rgb(page, 20, 36)).toEqual([0, 0, 255]); // left half of the masked layer
    expect(await rgb(page, 40, 36)).toEqual(WHITE); // hidden by the layer mask
  });
});

test.describe('More selection, retouching, clipping and type (RAS-11, RAS-05, VEC-18, TXT-07, TXT-08, UI-06)', () => {
  async function paintLayer(page: Page, bg: [number, number, number]) {
    await freshApp(page);
    await newDocument(page, 400, 200, 'Pixels');
    await command(page, 'layer.newPixel');
    await tool(page, 'brush');
    await engineEval(page, `(e) => { e.setColors({ fill: { r: ${bg[0]}, g: ${bg[1]}, b: ${bg[2]}, a: 1 } }); e.setOptions({ brush: { ...e.state.options.brush, size: 260, hardness: 1 } }); }`);
    await dragWorld(page, 4, 100, 396, 100, 24);
  }
  const brushDot = async (page: Page, c: [number, number, number], x: number, y: number, size: number) => {
    await tool(page, 'brush');
    await engineEval(page, `(e) => { e.setColors({ fill: { r: ${c[0]}, g: ${c[1]}, b: ${c[2]}, a: 1 } }); e.setOptions({ brush: { ...e.state.options.brush, size: ${size}, hardness: 1 } }); }`);
    await dragWorld(page, x - 2, y, x + 2, y, 3);
  };
  const dist = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

  test('color range selects the pixels of the current fill colour', async ({ page }) => {
    await paintLayer(page, [240, 240, 240]);
    await brushDot(page, [200, 30, 30], 100, 100, 40);
    await brushDot(page, [200, 30, 30], 300, 100, 40);
    await command(page, 'select.colorRange');
    await page.getByTestId('prompt-input').fill('40');
    await page.getByTestId('prompt-ok').click();
    expect(await selAt(page, 100, 100)).toBe(255);
    expect(await selAt(page, 300, 100)).toBe(255); // not contiguous, still selected
    expect(await selAt(page, 200, 100)).toBe(0);
  });

  test('healing brush replaces a blemish with the surrounding tone', async ({ page }) => {
    await paintLayer(page, [150, 190, 220]);
    await brushDot(page, [40, 20, 10], 200, 100, 16); // the blemish
    const bg = await rgb(page, 100, 100);
    expect(dist(await rgb(page, 200, 100), bg)).toBeGreaterThan(150);
    await tool(page, 'heal');
    await clickWorld(page, 100, 60, { modifiers: ['Alt'] }); // clean source
    await dragWorld(page, 190, 100, 210, 100, 6);
    expect(dist(await rgb(page, 200, 100), bg)).toBeLessThan(30);
  });

  test('clipping path (Ctrl+7) hides what is outside the front shape; release (Ctrl+Alt+7) shows it again', async ({ page }) => {
    await freshApp(page);
    await newDocument(page, 400, 300, 'Clip');
    await tool(page, 'rect');
    await dragWorld(page, 50, 50, 250, 250);
    await tool(page, 'ellipse');
    await dragWorld(page, 100, 100, 200, 200);
    const [rect, ell] = nodesOfType(await doc(page), 'path').map((n) => n.id);
    await fill(page, rect, [220, 40, 40]);
    await select(page, [rect, ell]);
    await page.mouse.move(5, 5);
    await page.keyboard.press('Control+7');
    expect(await rgb(page, 150, 150)).toEqual([220, 40, 40]); // inside the clip
    expect(await rgb(page, 70, 70)).toEqual(WHITE); // inside the rectangle, outside the clip
    const clipped = Object.values((await doc(page)).nodes).find((n) => (n as unknown as { vectorMask: unknown }).vectorMask)!;
    await select(page, [clipped.id]);
    await page.keyboard.press('Control+Alt+7');
    expect(await rgb(page, 70, 70)).toEqual([220, 40, 40]);
  });

  test('vertical type (Type › Vertical) turns a line into a column; path type follows its path', async ({ page }) => {
    test.setTimeout(120_000);
    await freshApp(page);
    await newDocument(page, 500, 400, 'Type 2');
    await tool(page, 'type');
    await clickWorld(page, 60, 60);
    await page.keyboard.type('直排文字測試');
    await page.keyboard.press('Escape');
    const t = nodesOfType(await doc(page), 'text')[0].id;
    await engineEval(page, `(e) => { const s = e.active(); const n = s.doc.nodes['${t}']; s.execute('c', (d) => ({ ...d, nodes: { ...d.nodes, [n.id]: { ...n, runs: n.runs.map((r) => ({ ...r, style: { ...r.style, fontSize: 28, color: { r: 0, g: 0, b: 0, a: 1 } } })), rev: n.rev + 1 } } })); e.select(['${t}']); }`);
    const h = await inkBox(page, 20, 20, 480, 380, 3);
    expect(h.w).toBeGreaterThan(h.h * 2);
    await command(page, 'type.vertical');
    expect((await doc(page)).nodes[t] as unknown as { writingMode: string }).toMatchObject({ writingMode: 'vertical' });
    const v = await inkBox(page, 20, 20, 480, 380, 3);
    expect(v.h).toBeGreaterThan(v.w * 2);
    // path type: click a curved path with the Type on a Path tool and type
    await engineEval(page, `(e) => e.select([])`);
    await tool(page, 'pen');
    await clickWorld(page, 150, 330);
    await dragWorld(page, 300, 250, 380, 250, 4);
    await clickWorld(page, 460, 330);
    await page.keyboard.press('Escape');
    await engineEval(page, `(e) => e.setColors({ fill: { r: 0, g: 0, b: 0, a: 1 } })`); // new text uses the current fill
    await tool(page, 'typePath');
    await clickWorld(page, 150, 330);
    await page.keyboard.type('沿著路徑 along the path');
    await page.keyboard.press('Escape');
    const pt = nodesOfType(await doc(page), 'text').find((n) => (n as unknown as { mode: string }).mode === 'path');
    expect(pt).toBeTruthy();
    const ink = await inkBox(page, 120, 200, 480, 360, 3);
    expect(ink.ink).toBeGreaterThan(20);
    expect(ink.minY).toBeLessThan(300); // the text rises with the curve
    // edit the text's path with Direct Selection: the text is laid out again along the new path
    const before = (await doc(page)).nodes[pt!.id] as unknown as { path: { subpaths: Array<{ points: Array<{ x: number; y: number }> }> } };
    await engineEval(page, `(e) => e.select([])`);
    await tool(page, 'direct');
    await dragWorld(page, 150, 330, 150, 380, 6);
    const after = (await doc(page)).nodes[pt!.id] as unknown as { path: { subpaths: Array<{ points: Array<{ x: number; y: number }> }> } };
    expect(after.path.subpaths[0].points[0].y).toBeGreaterThan(before.path.subpaths[0].points[0].y + 30);
    const moved = await inkBox(page, 120, 200, 480, 395, 3);
    expect(moved.maxY).toBeGreaterThan(ink.maxY + 15);
  });

  test('single-key tool shortcuts select the matching tool (and are ignored while typing text)', async ({ page }) => {
    await freshApp(page);
    await newDocument(page, 300, 200, 'Keys');
    await page.mouse.move(5, 5);
    for (const [key, id] of [['v', 'select'], ['a', 'direct'], ['p', 'pen'], ['t', 'type'], ['l', 'lasso'], ['w', 'magicWand'], ['i', 'eyedropper'], ['g', 'gradient'], ['h', 'hand'], ['z', 'zoom'], ['k', 'livePaint'], ['c', 'crop']] as const) {
      await page.keyboard.press(key);
      expect(await engineEval<string>(page, `(e) => e.state.tool`), key).toBe(id);
    }
    await page.keyboard.press('Escape');
    await tool(page, 'type');
    await clickWorld(page, 50, 100);
    await page.keyboard.type('vpl');
    expect(await engineEval<string>(page, `(e) => e.state.tool`)).toBe('type');
    await page.keyboard.press('Escape');
    expect(nodesOfType(await doc(page), 'text')[0].runs![0].text).toBe('vpl');
    // holding Space pans with any tool, and the tool comes back afterwards
    await tool(page, 'rect');
    const pan0 = await engineEval<number>(page, `(e) => e.active().viewport.panX`);
    const a = await toScreen(page, 150, 100);
    await page.mouse.move(a.x, a.y);
    await page.keyboard.down(' ');
    await page.mouse.down();
    await page.mouse.move(a.x + 80, a.y, { steps: 8 });
    await page.mouse.up();
    await page.keyboard.up(' ');
    expect(await engineEval<number>(page, `(e) => e.active().viewport.panX`)).toBeCloseTo(pan0 + 80, 0);
    expect(await engineEval<string>(page, `(e) => e.state.tool`)).toBe('rect');
    expect(nodesOfType(await doc(page), 'path')).toHaveLength(0); // the drag did not draw a rectangle
  });
});

test.describe('Document units, strokes, boolean curves, snapping, vector masks (DOC-08, DOC-09, VEC-12, VEC-09, VEC-21, MSK-03)', () => {
  test('size presets and units: A4 at 300 ppi, unit conversion in the dialog, an 18×24 in poster at 150 ppi', async ({ page }) => {
    await freshApp(page);
    await page.getByTestId('home-new').click();
    await expect(page.getByTestId('dialog-new')).toBeVisible();
    await page.locator('.preset', { hasText: 'A4' }).first().click();
    await expect(page.getByTestId('new-width')).toHaveValue(/^210(\.0+)?$/);
    await expect(page.getByTestId('new-height')).toHaveValue(/^297(\.0+)?$/);
    const units = page.getByTestId('dialog-new').getByLabel(/單位|Units/);
    await units.selectOption('in');
    await expect(page.getByTestId('new-width')).toHaveValue(/^8\.27/);
    await units.selectOption('mm');
    await expect(page.getByTestId('new-width')).toHaveValue(/^210(\.0+)?$/);
    await page.getByTestId('create-document').click();
    let info = await engineEval<{ w: number; h: number; units: string; ppi: number }>(page, `(e) => { const d = e.active().doc; return { w: d.artboards[0].width, h: d.artboards[0].height, units: d.units, ppi: d.ppi }; }`);
    expect(info).toEqual({ w: 2480, h: 3508, units: 'mm', ppi: 300 });
    await command(page, 'file.new');
    await page.locator('.preset', { hasText: 'Poster' }).first().click();
    await page.getByTestId('create-document').click();
    info = await engineEval(page, `(e) => { const d = e.active().doc; return { w: d.artboards[0].width, h: d.artboards[0].height, units: d.units, ppi: d.ppi }; }`);
    expect(info).toEqual({ w: 2700, h: 3600, units: 'in', ppi: 150 });
  });

  test('stroke options in the Appearance panel: width, cap, join and dash change the rendering', async ({ page }) => {
    test.setTimeout(180_000);
    await freshApp(page);
    await newDocument(page, 400, 300, 'Strokes');
    await tool(page, 'pen');
    await clickWorld(page, 100, 100);
    await clickWorld(page, 300, 100);
    await clickWorld(page, 300, 220); // an open path with one corner
    await page.keyboard.press('Escape');
    const id = nodesOfType(await doc(page), 'path')[0].id;
    await engineEval(page, `(e) => { const s = e.active(); const n = s.doc.nodes['${id}']; s.execute('k', (d) => ({ ...d, nodes: { ...d.nodes, [n.id]: { ...n, fills: [], strokes: n.strokes.map((st) => ({ ...st, paint: { type: 'solid', color: { r: 0, g: 0, b: 0, a: 1 } } })), rev: n.rev + 1 } } })); e.select(['${id}']); }`);
    await page.getByTestId('stroke-width-0').fill('20');
    await page.getByTestId('stroke-width-0').press('Enter');
    const box = () => inkBox(page, 60, 60, 340, 260, 2);
    const butt = await box();
    expect(butt.h).toBeGreaterThanOrEqual(126); // 120 + half the stroke above (butt caps add nothing at the ends)
    await page.locator('.swatch-btn.stroke').first().click();
    const ed = page.locator('.stroke-editor');
    await ed.getByLabel(/端點|Cap/).selectOption('round');
    const round = await box();
    expect(round.minX).toBeLessThan(butt.minX - 6); // the round cap extends past the start point
    await ed.getByLabel(/轉角|Join/).selectOption('miter');
    const miter = await rgb(page, 308, 92); // outer corner tip
    await ed.getByLabel(/轉角|Join/).selectOption('bevel');
    const bevel = await rgb(page, 308, 92);
    expect(miter).not.toEqual(WHITE);
    expect(bevel).toEqual(WHITE); // the bevel cuts the corner tip off
    // butt caps for the dash check (round caps add half the width to both ends of every dash)
    await ed.getByLabel(/端點|Cap/).selectOption('butt');
    const dash = ed.getByLabel(/^(虛線|Dash)$/);
    await dash.fill('20 20');
    await dash.blur();
    const solidInk = butt.ink;
    const dashed = await box();
    expect(dashed.ink).toBeLessThan(solidInk * 0.8);
    expect(((await doc(page)).nodes[id] as unknown as { strokes: Array<{ cap: string; join: string; dash: number[] }> }).strokes[0]).toMatchObject({ cap: 'butt', join: 'bevel', dash: [20, 20] });
  });

  test('stroke alignment (inside / centre / outside) and a second stroke on a closed shape', async ({ page }) => {
    test.setTimeout(180_000);
    await freshApp(page);
    await newDocument(page, 400, 300, 'Stroke align');
    await tool(page, 'rect');
    await dragWorld(page, 100, 100, 200, 200);
    const id = nodesOfType(await doc(page), 'path')[0].id;
    await engineEval(page, `(e) => { const s = e.active(); const n = s.doc.nodes['${id}']; s.execute('k', (d) => ({ ...d, nodes: { ...d.nodes, [n.id]: { ...n, fills: [], strokes: n.strokes.map((st) => ({ ...st, paint: { type: 'solid', color: { r: 0, g: 0, b: 0, a: 1 } } })), rev: n.rev + 1 } } })); e.select(['${id}']); }`);
    await page.getByTestId('stroke-width-0').fill('20');
    await page.getByTestId('stroke-width-0').press('Enter');
    await page.locator('.swatch-btn.stroke').first().click();
    const align = page.locator('.stroke-editor').getByLabel(/對齊筆畫|Align stroke/);
    const box = () => inkBox(page, 60, 60, 240, 240, 1);
    await align.selectOption('center');
    const c = await box();
    await align.selectOption('inside');
    const i = await box();
    await align.selectOption('outside');
    const o = await box();
    expect(Math.round(c.minX)).toBeGreaterThanOrEqual(89);
    expect(Math.round(c.minX)).toBeLessThanOrEqual(91);
    expect(Math.round(i.minX)).toBeGreaterThanOrEqual(99);
    expect(Math.round(i.minX)).toBeLessThanOrEqual(101);
    expect(Math.round(o.minX)).toBeGreaterThanOrEqual(79);
    expect(Math.round(o.minX)).toBeLessThanOrEqual(81);
    expect(await rgb(page, 150, 150)).toEqual(WHITE); // the inside stays empty with every alignment
    // a second stroke (Appearance › +) draws as well
    await page.getByTestId('add-stroke').click();
    await page.getByTestId('stroke-width-1').fill('60');
    await page.getByTestId('stroke-width-1').press('Enter');
    expect(((await doc(page)).nodes[id] as unknown as { strokes: unknown[] }).strokes).toHaveLength(2);
    const two = await box();
    expect(two.minX).toBeLessThan(o.minX - 5);
  });

  test('Pathfinder union of two ellipses keeps real Bézier curves (not a polyline)', async ({ page }) => {
    await freshApp(page);
    await newDocument(page, 400, 300, 'Curves');
    await tool(page, 'ellipse');
    await dragWorld(page, 60, 60, 200, 200);
    await dragWorld(page, 140, 60, 280, 200);
    await command(page, 'select.allObjects');
    await command(page, 'object.pathfinder.union');
    const p = nodesOfType(await doc(page), 'path');
    expect(p).toHaveLength(1);
    const pts = p[0].geometry!.subpaths.flatMap((sp) => sp.points);
    expect(pts.length).toBeLessThan(20); // a flattened circle would need dozens of points
    const curved = pts.filter((q) => Math.hypot(q.outX - q.x, q.outY - q.y) > 5 || Math.hypot(q.inX - q.x, q.inY - q.y) > 5);
    expect(curved.length).toBeGreaterThanOrEqual(4);
  });

  test('smart snapping: a dragged object snaps its edge to a nearby object edge', async ({ page }) => {
    await freshApp(page);
    await newDocument(page, 400, 300, 'Snap');
    // the default (the owner's design) snaps to points only: turn on View ▸ Snap To ▸ Objects for this test
    await engineEval(page, `(e) => e.store.set((s) => ({ view: { ...s.view, snap: { ...s.view.snap, enabled: true, objects: true } } }))`);
    await tool(page, 'rect');
    await dragWorld(page, 50, 100, 150, 200);
    await dragWorld(page, 200, 100, 260, 160);
    const [a, b] = nodesOfType(await doc(page), 'path').map((n) => n.id);
    // A was drawn with the mouse, so its right edge is 150 to within a screen pixel: snap to where it really is
    const aRight = await engineEval<number>(page, `(e) => { const s = e.active(); const n = s.doc.nodes['${a}']; const xs = n.geometry.subpaths[0].points.map((p) => p.x * n.transform[0] + p.y * n.transform[2] + n.transform[4]); return Math.max(...xs); }`);
    expect(Math.abs(aRight - 150)).toBeLessThan(1);
    await tool(page, 'select');
    await engineEval(page, `(e) => e.select([])`);
    // drag B so its left edge lands 1.5 units right of A's right edge (inside the 6-screen-pixel snap tolerance)
    await dragWorld(page, 230, 130, 181.5, 130, 12);
    const left = await engineEval<number>(page, `(e) => { const s = e.active(); const n = s.doc.nodes['${b}']; const xs = n.geometry.subpaths[0].points.map((p) => p.x * n.transform[0] + p.y * n.transform[2] + n.transform[4]); return Math.min(...xs); }`);
    expect(left).toBeCloseTo(aRight, 3);
    // farther than the tolerance (≈ 15 units at this zoom) nothing snaps
    await page.keyboard.press('Control+z');
    await dragWorld(page, 230, 130, 195, 130, 12);
    const free = await engineEval<number>(page, `(e) => { const s = e.active(); const n = s.doc.nodes['${b}']; const xs = n.geometry.subpaths[0].points.map((p) => p.x * n.transform[0] + p.y * n.transform[2] + n.transform[4]); return Math.min(...xs); }`);
    expect(Math.abs(free - 165)).toBeLessThan(1);
  });

  test('vector mask (from Ctrl+7) can be switched off and on in Properties without changing the artwork', async ({ page }) => {
    await freshApp(page);
    await newDocument(page, 400, 300, 'Vector mask');
    await tool(page, 'rect');
    await dragWorld(page, 50, 50, 250, 250);
    await tool(page, 'ellipse');
    await dragWorld(page, 100, 100, 200, 200);
    const [rect, ell] = nodesOfType(await doc(page), 'path').map((n) => n.id);
    await fill(page, rect, [40, 120, 220]);
    await select(page, [rect, ell]);
    await page.mouse.move(5, 5);
    await page.keyboard.press('Control+7');
    const masked = Object.values((await doc(page)).nodes).find((n) => (n as unknown as { vectorMask: unknown }).vectorMask)!;
    await select(page, [masked.id]);
    expect(await rgb(page, 70, 70)).toEqual(WHITE);
    const toggle = page.getByLabel(/啟用向量遮色片|Vector mask enabled/);
    await toggle.uncheck();
    expect(await rgb(page, 70, 70)).toEqual([40, 120, 220]); // the hidden part was never deleted
    await toggle.check();
    expect(await rgb(page, 70, 70)).toEqual(WHITE);
    expect(await rgb(page, 150, 150)).toEqual([40, 120, 220]);
  });
});

test.describe('Variable-width strokes and paragraphs (VEC-13, TXT-05)', () => {
  test('width profiles taper or bulge a stroke along its length', async ({ page }) => {
    test.setTimeout(180_000);
    await freshApp(page);
    await newDocument(page, 400, 200, 'Profiles');
    await tool(page, 'pen');
    await clickWorld(page, 50, 100);
    await clickWorld(page, 350, 100);
    await page.keyboard.press('Escape');
    const id = nodesOfType(await doc(page), 'path')[0].id;
    await engineEval(page, `(e) => { const s = e.active(); const n = s.doc.nodes['${id}']; s.execute('k', (d) => ({ ...d, nodes: { ...d.nodes, [n.id]: { ...n, fills: [], strokes: n.strokes.map((st) => ({ ...st, paint: { type: 'solid', color: { r: 0, g: 0, b: 0, a: 1 } } })), rev: n.rev + 1 } } })); e.select(['${id}']); }`);
    await page.getByTestId('stroke-width-0').fill('30');
    await page.getByTestId('stroke-width-0').press('Enter');
    await page.locator('.swatch-btn.stroke').first().click();
    const profile = page.locator('.stroke-editor').getByLabel(/寬度描述檔|Width profile/);
    const thickness = (x: number) => inkBox(page, x, 40, x, 160, 1).then((b) => (b.ink ? b.h + 1 : 0));
    const uniform = [await thickness(70), await thickness(200), await thickness(330)];
    expect(Math.max(...uniform) - Math.min(...uniform)).toBeLessThanOrEqual(2);
    await profile.selectOption('taper');
    const taper = [await thickness(70), await thickness(200), await thickness(330)];
    expect(taper[1]).toBeGreaterThan(25);
    expect(taper[0]).toBeLessThan(taper[1] * 0.5);
    expect(taper[2]).toBeLessThan(taper[1] * 0.5);
    await profile.selectOption('end');
    const end = [await thickness(70), await thickness(330)];
    expect(end[0]).toBeGreaterThan(end[1] * 2);
    await profile.selectOption('bulge');
    expect(await thickness(200)).toBeGreaterThan(uniform[1] * 1.3);
  });

  test('paragraph alignment, left indent, space before and leading move the lines of an area text', async ({ page }) => {
    test.setTimeout(180_000);
    await freshApp(page);
    await newDocument(page, 500, 400, 'Paragraph');
    await tool(page, 'type');
    await clickWorld(page, 50, 50);
    await page.keyboard.type('One');
    await page.keyboard.press('Enter');
    await page.keyboard.type('Two');
    await page.keyboard.press('Escape');
    const id = nodesOfType(await doc(page), 'text')[0].id;
    // an area text 400 wide so alignment has room to act
    await engineEval(page, `(e) => { const s = e.active(); const n = s.doc.nodes['${id}']; s.execute('c', (d) => ({ ...d, nodes: { ...d.nodes, [n.id]: { ...n, mode: 'area', boxWidth: 400, boxHeight: 300, runs: n.runs.map((r) => ({ ...r, style: { ...r.style, fontSize: 32, color: { r: 0, g: 0, b: 0, a: 1 } } })), rev: n.rev + 1 } } })); e.select(['${id}']); }`);
    await engineEval(page, `(e) => e.store.set((s) => ({ panels: { ...s.panels, typography: { collapsed: false, visible: true } } }))`);
    const panel = page.getByTestId('typography-panel');
    const box = () => inkBox(page, 4, 4, 496, 396, 4); // coarse scan: WebKit is slow
    const left = await box();
    await panel.getByTitle(/^(靠右|Align right)$/).click();
    const right = await box();
    expect(right.minX).toBeGreaterThan(left.minX + 250);
    expect(right.maxX).toBeGreaterThan(440);
    await panel.getByTitle(/^(置中|Center)$/).click();
    const centre = await box();
    expect(Math.abs((centre.minX + centre.maxX) / 2 - 250)).toBeLessThan(12);
    await panel.getByTitle(/^(靠左|Align left)$/).click();
    await panel.getByLabel(/左側縮排|Left indent/).fill('60');
    await panel.getByLabel(/左側縮排|Left indent/).press('Enter');
    expect((await box()).minX).toBeGreaterThan(left.minX + 55);
    await panel.getByLabel(/段前間距|Space before/).fill('40');
    await panel.getByLabel(/段前間距|Space before/).press('Enter');
    const spaced = await box();
    // space before separates the paragraphs (it is not added above the first line of the frame)
    expect(spaced.maxY).toBeGreaterThan(left.maxY + 35);
    expect(spaced.minY).toBe(left.minY);
    await panel.getByLabel(/^(行距|Leading)/).fill('90');
    await panel.getByLabel(/^(行距|Leading)/).press('Enter');
    const led = await box();
    expect(led.h).toBeGreaterThan(spaced.h + 30);
    expect(((await doc(page)).nodes[id] as unknown as { paragraph: Record<string, unknown> }).paragraph).toMatchObject({ align: 'left', indentLeft: 60, spaceBefore: 40, leading: 90 });
  });
});

test.describe('Selection display (RAS-13)', () => {
  test('a pixel selection is outlined with moving black/white dashes on screen only (not in the document)', async ({ page }) => {
    const { parsePng } = await import('../helpers/images');
    await freshApp(page);
    await newDocument(page, 400, 300, 'Ants');
    await tool(page, 'marqueeRect');
    await dragWorld(page, 100, 80, 300, 220);
    await page.mouse.move(5, 5);
    // the selection's real top edge (WebKit sends integer mouse positions, so it may not be exactly y = 80)
    const top = await engineEval<number>(page, `(e) => { const m = e.active().rasterSelection; for (let y = 0; y < m.height; y++) for (let x = 0; x < m.width; x++) if (m.data[y * m.width + x]) return m.y + y; return -1; }`);
    expect(top).toBeGreaterThanOrEqual(78);
    expect(top).toBeLessThanOrEqual(82);
    // the edge's screen positions in one round trip: 140 separate lookups while the outline animates
    // took over the 60 s limit on a slow WebKit CI runner
    const box = (await page.getByTestId('viewport').boundingBox())!;
    const pts = await engineEval<{ x: number; y: number }[]>(page, `(e) => Array.from({ length: 141 }, (_, i) => e.active().worldToScreen({ x: 130 + i, y: ${top} }))`);
    const y = Math.round(box.y + pts[70].y);
    const xs = pts.map((p) => Math.round(box.x + p.x));
    const row = async () => {
      const img = parsePng(await page.screenshot({ scale: 'css' }));
      // darkest pixel within ±1 px of the edge, per column
      return xs.map((x) => Math.min(...[-1, 0, 1].map((dy) => { const o = ((y + dy) * img.width + x) * img.channels; return img.data[o] + img.data[o + 1] + img.data[o + 2]; })));
    };
    const a = await row();
    // the dash pattern repeats every 480 ms (8 px at 1 px per 60 ms): compare with frames taken after
    // different waits, so that one wait landing on a whole period (slow screenshots) cannot hide the movement
    const later: number[][] = [];
    for (const wait of [250, 170, 110]) {
      await page.waitForTimeout(wait);
      later.push(await row());
    }
    // the 1-px dashes are anti-aliased over two rows, so "dark" means clearly not white (channel sum < 600)
    const dark = (r: number[]) => r.filter((v) => v < 600).length;
    if (dark(a) <= xs.length * 0.25) {
      // diagnostics for a browser-specific miss: attach what was captured and where dark rows are
      const shot = await page.screenshot({ scale: 'css' });
      await test.info().attach('selection-outline', { body: shot, contentType: 'image/png' });
      const img = parsePng(shot);
      const rows: string[] = [];
      for (let dy = -12; dy <= 12; dy++) {
        let n = 0;
        for (const x of xs) { const o = ((y + dy) * img.width + x) * img.channels; if (img.data[o] + img.data[o + 1] + img.data[o + 2] < 600) n++; }
        if (n) rows.push(`${dy}:${n}`);
      }
      console.log(`outline diagnostics: img ${img.width}x${img.height}, dpr ${await page.evaluate(() => devicePixelRatio)}, y ${y}, x ${xs[0]}..${xs[xs.length - 1]}, top ${top}, dark rows ${rows.join(' ') || 'none'}`);
    }
    // dashes: part of the edge is dark, part is not
    expect(dark(a)).toBeGreaterThan(xs.length * 0.25);
    expect(dark(a)).toBeLessThan(xs.length * 0.75);
    // they move
    expect(later.some((b) => a.some((v, i) => (v < 600) !== (b[i] < 600)))).toBe(true);
    // the outline is an overlay: the document itself is untouched at the edge
    expect(await rgb(page, 200, top)).toEqual(WHITE);
  });
});

test.describe('Traditional Chinese line breaking (TXT-06)', () => {
  test('kinsoku: "。" never starts a line while the CJK rules are on; turning them off lets it', async ({ page }) => {
    test.setTimeout(180_000);
    await freshApp(page);
    await newDocument(page, 500, 300, 'Kinsoku');
    await engineEval(page, `(e) => e.setColors({ fill: { r: 0, g: 0, b: 0, a: 1 } })`);
    await tool(page, 'type');
    await clickWorld(page, 40, 80);
    await page.keyboard.type('一二三四。五六');
    await page.keyboard.press('Escape');
    const id = nodesOfType(await doc(page), 'text')[0].id;
    // an area exactly four 40-px characters wide
    await engineEval(page, `(e) => { const s = e.active(); const n = s.doc.nodes['${id}']; s.execute('c', (d) => ({ ...d, nodes: { ...d.nodes, [n.id]: { ...n, mode: 'area', boxWidth: 164, boxHeight: 200, runs: n.runs.map((r) => ({ ...r, style: { ...r.style, fontSize: 40, tracking: 0 } })), rev: n.rev + 1 } } })); e.select(['${id}']); }`);
    await engineEval(page, `(e) => e.store.set((s) => ({ panels: { ...s.panels, typography: { collapsed: false, visible: true } } }))`);
    const all = await inkBox(page, 4, 4, 496, 296, 2);
    const firstLine = () => inkBox(page, 4, all.minY, 496, all.minY + 30, 2);
    const on = await firstLine();
    const rule = page.getByTestId('typography-panel').getByLabel(/禁則|CJK line-break/);
    await expect(rule).toBeChecked();
    await rule.uncheck();
    const off = await firstLine();
    // rule on: "一二三" / "四。五六"; rule off: "一二三四" / "。五六"
    expect(on.w).toBeLessThan(off.w - 25);
    expect(off.w).toBeGreaterThan(130);
    expect(((await doc(page)).nodes[id] as unknown as { paragraph: { cjkLineBreak: boolean } }).paragraph.cjkLineBreak).toBe(false);
  });

  test('Type › full-width / half-width converts Latin letters and digits of the selected text', async ({ page }) => {
    await freshApp(page);
    await newDocument(page, 400, 200, 'Width');
    await tool(page, 'type');
    await clickWorld(page, 40, 80);
    await page.keyboard.type('ABC 123 中文');
    await page.keyboard.press('Escape');
    const id = nodesOfType(await doc(page), 'text')[0].id;
    await select(page, [id]);
    await command(page, 'type.fullWidth');
    expect(nodesOfType(await doc(page), 'text')[0].runs!.map((r) => r.text).join('')).toBe('ＡＢＣ　１２３　中文');
    await command(page, 'type.halfWidth');
    expect(nodesOfType(await doc(page), 'text')[0].runs!.map((r) => r.text).join('')).toBe('ABC 123 中文');
  });
});

test.describe('Layer styles (FX-10)', () => {
  test('stroke, colour overlay and bevel from the Effects panel: pixels, undo, save → reload, SVG export', async ({ page }) => {
    test.setTimeout(180_000);
    await freshApp(page);
    await newDocument(page, 400, 300, 'Layer styles');
    await tool(page, 'rect');
    await dragWorld(page, 100, 80, 300, 220);
    const id = nodesOfType(await doc(page), 'path')[0].id;
    await fill(page, id, [128, 128, 128]);
    await select(page, [id]);
    await engineEval(page, `(e) => e.store.set((s) => ({ panels: { ...s.panels, effects: { collapsed: false, visible: true } } }))`);
    const addFx = page.getByTestId('effects-panel').getByTestId('add-effect');
    // stroke outside, 6 px, red
    await addFx.selectOption('layerStroke');
    const strokeItem = page.getByTestId('effect-item').last();
    await strokeItem.getByTestId('fx-size').fill('6');
    await strokeItem.getByTestId('fx-size').press('Enter');
    await strokeItem.getByTestId('fx-color').fill('#ff0000');
    await expect.poll(() => rgb(page, 96, 150)).toEqual([255, 0, 0]); // 4 units outside the left edge
    expect(await rgb(page, 90, 150)).toEqual(WHITE); // 10 units outside: beyond the stroke
    // colour overlay, blue
    await addFx.selectOption('colorOverlay');
    await page.getByTestId('effect-item').last().getByTestId('fx-color').fill('#0000ff');
    await expect.poll(() => rgb(page, 200, 150)).toEqual([0, 0, 255]);
    // inner bevel: light from the upper left lights the left edge and shades the right edge
    await addFx.selectOption('bevel');
    await expect.poll(async () => { const l = await rgb(page, 103, 150), r = await rgb(page, 297, 150); return l[0] + l[1] + l[2] - (r[0] + r[1] + r[2]); }).toBeGreaterThan(60);
    expect(await rgb(page, 200, 150)).toEqual([0, 0, 255]); // flat middle unchanged
    const effects = () => engineEval<string[]>(page, `(e) => e.active().doc.nodes['${id}'].effects.map((x) => x.type)`);
    expect(await effects()).toEqual(['layerStroke', 'colorOverlay', 'bevel']);
    // the shape's own data is untouched (non-destructive)
    expect(((await doc(page)).nodes[id] as unknown as { fills: Array<{ paint: { color: { r: number } } }> }).fills[0].paint.color.r).toBe(128);
    // undo removes the bevel only
    await page.keyboard.press('Control+z');
    expect(await effects()).toEqual(['layerStroke', 'colorOverlay']);
    await page.keyboard.press('Control+Shift+z');
    // save → reload: the same styles and pixels
    const before = [await rgb(page, 96, 150), await rgb(page, 200, 150), await rgb(page, 103, 150)];
    await page.keyboard.press('Control+s');
    await expect(page.getByTestId('save-state')).toHaveText(/Saved|已保存/);
    await page.reload();
    await page.getByTestId('project-card').first().locator('.project-thumb').click();
    await expect(page.getByTestId('home')).toBeHidden();
    expect(await effects()).toEqual(['layerStroke', 'colorOverlay', 'bevel']);
    expect([await rgb(page, 96, 150), await rgb(page, 200, 150), await rgb(page, 103, 150)]).toEqual(before);
    // SVG cannot express these styles: the object is embedded as pixels and the export says so
    await page.keyboard.press('Control+Shift+e');
    await page.getByTestId('export-format').selectOption('svg');
    const dl = page.waitForEvent('download');
    await page.getByTestId('do-export').click();
    const svg = Buffer.concat(await (await (await dl).createReadStream())!.toArray()).toString('utf8');
    expect(svg).toContain('<image');
  });
});

test.describe('Photoshop blend modes (MSK-08)', () => {
  test('Linear Burn from the Layers panel renders by its formula; PDF and SVG exports say they cannot express it', async ({ page }) => {
    await freshApp(page);
    await newDocument(page, 300, 200, 'Blend modes');
    await tool(page, 'rect');
    await dragWorld(page, 20, 20, 200, 180);
    await dragWorld(page, 100, 20, 280, 180);
    const [bg, fg] = nodesOfType(await doc(page), 'path').map((n) => n.id);
    await fill(page, bg, [200, 160, 120]);
    await fill(page, fg, [180, 100, 60]);
    await select(page, [fg]);
    await page.getByTestId('layer-blend').selectOption('linear-burn');
    // Linear Burn: max(0, b + s − 255) per channel
    expect(await rgb(page, 150, 100)).toEqual([125, 5, 0]);
    expect(await rgb(page, 250, 100)).toEqual([180, 100, 60]); // over white: b + s − 255 = s
    expect(((await doc(page)).nodes[fg] as unknown as { blendMode: string }).blendMode).toBe('linear-burn');
    for (const format of ['pdf', 'svg']) {
      await page.keyboard.press('Control+Shift+e');
      await page.getByTestId('export-format').selectOption(format);
      const dl = page.waitForEvent('download');
      await page.getByTestId('do-export').click();
      await dl;
      await expect(page.getByTestId('export-report')).toContainText('linear-burn');
      await page.keyboard.press('Escape');
    }
  });
});

test.describe('Fill opacity and Pass Through (MSK-10)', () => {
  test('fill 0 % keeps the stroke style (outline look); opacity 0 hides everything; saved and reloaded', async ({ page }) => {
    await freshApp(page);
    await newDocument(page, 300, 200, 'Fill');
    await tool(page, 'rect');
    await dragWorld(page, 60, 50, 240, 150);
    const id = nodesOfType(await doc(page), 'path')[0].id;
    await fill(page, id, [40, 90, 200]);
    await engineEval(page, `(e) => { const s = e.active(); const n = s.doc.nodes['${id}']; s.execute('fx', (d) => ({ ...d, nodes: { ...d.nodes, [n.id]: { ...n, effects: [{ id: 'st', enabled: true, type: 'layerStroke', size: 5, position: 'outside', color: { r: 230, g: 0, b: 0, a: 1 }, opacity: 1 }], rev: n.rev + 1 } } })); e.select(['${id}']); }`);
    expect(await rgb(page, 150, 100)).toEqual([40, 90, 200]);
    await page.getByTestId('layer-fill').fill('0');
    await expect.poll(() => rgb(page, 150, 100)).toEqual(WHITE); // the fill is gone…
    expect(await rgb(page, 57, 100)).toEqual([230, 0, 0]); // …the stroke stays
    await page.getByTestId('layer-fill').fill('100');
    await page.getByTestId('layer-opacity').fill('0');
    await expect.poll(() => rgb(page, 57, 100)).toEqual(WHITE); // opacity hides the style too
    await page.getByTestId('layer-opacity').fill('100');
    await page.getByTestId('layer-fill').fill('25');
    await expect.poll(async () => (await rgb(page, 150, 100))[0]).toBeGreaterThan(180);
    await page.keyboard.press('Control+s');
    await expect(page.getByTestId('save-state')).toHaveText(/Saved|已保存/);
    await page.reload();
    await page.getByTestId('project-card').first().locator('.project-thumb').click();
    await expect(page.getByTestId('home')).toBeHidden();
    expect(((await doc(page)).nodes[id] as unknown as { fillOpacity: number }).fillOpacity).toBe(0.25);
    expect(await rgb(page, 57, 100)).toEqual([230, 0, 0]);
  });

  test('Pass Through lets an adjustment layer inside a group recolour what lies beneath the group', async ({ page }) => {
    await freshApp(page);
    await newDocument(page, 300, 200, 'Pass through');
    await tool(page, 'rect');
    await dragWorld(page, 10, 10, 290, 190);
    await dragWorld(page, 200, 60, 260, 140);
    const [bg, small] = nodesOfType(await doc(page), 'path').map((n) => n.id);
    await fill(page, bg, [220, 40, 40]);
    await fill(page, small, [20, 20, 200]);
    await select(page, [small]);
    await page.mouse.move(5, 5);
    await page.keyboard.press('Control+g');
    await select(page, [small]);
    await command(page, 'layer.adjustment.invert');
    const g = nodesOfType(await doc(page), 'group').find((x) => x.children?.includes(small))!.id;
    expect(nodesOfType(await doc(page), 'group').find((x) => x.id === g)!.children).toHaveLength(2); // the adjustment is inside the group
    expect(await rgb(page, 100, 100)).toEqual([220, 40, 40]); // isolated: the background is untouched
    expect(await rgb(page, 230, 100)).toEqual([235, 235, 55]); // the shape inside the group is inverted
    await select(page, [g]);
    await page.getByTestId('layer-pass-through').check();
    await expect.poll(() => rgb(page, 100, 100)).toEqual([35, 215, 215]); // now the background is inverted too
    await page.keyboard.press('Control+z');
    await expect.poll(() => rgb(page, 100, 100)).toEqual([220, 40, 40]);
  });
});
