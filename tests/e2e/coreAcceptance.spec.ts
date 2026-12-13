import { test, expect, type Page } from '@playwright/test';
import { freshApp, newDocument, doc, nodesOfType, tool, clickWorld, dragWorld, engineEval, exactView, toScreen, sample, mod } from './helpers';
import { parsePng } from '../helpers/images';

/**
 * The five core acceptance checks (long-term development brief):
 *
 * | 畫布 canvas    | zoom, pan, select and move are stable                       |
 * | 鋼筆 pen       | Bézier anchors and handles can be edited precisely          |
 * | 筆刷 brush     | painting is continuous and undoes correctly                 |
 * | 圖層 layers    | order, visibility and lock stay in sync with the canvas     |
 * | 文件 document  | after saving and reopening, the content is identical        |
 *
 * Everything goes through the real UI (mouse, keyboard, panels) and is checked
 * against the document data and the pixels on screen. Deeper checks of each
 * area live in their own specs (penAcceptance, layersOrder, workflows, features).
 */

const RED = { r: 220, g: 30, b: 30 };
const BLUE = { r: 30, g: 30, b: 220 };
type V = { x: number; y: number };

async function rect(page: Page, x1: number, y1: number, x2: number, y2: number, c: { r: number; g: number; b: number }) {
  await engineEval(page, `(e) => e.setColors({ fill: { r: ${c.r}, g: ${c.g}, b: ${c.b}, a: 1 }, stroke: null })`);
  await tool(page, 'rect');
  await dragWorld(page, x1, y1, x2, y2);
  return engineEval<string>(page, '(e) => e.active().selection[0]');
}
const view = (page: Page) => engineEval<{ zoom: number; panX: number; panY: number; rotation: number }>(page, '(e) => ({ ...e.active().viewport })');
const selection = (page: Page) => engineEval<string[]>(page, '(e) => e.active().selection.slice()');
const steps = (page: Page) => engineEval<number>(page, '(e) => e.active().history.entries().past.length');
const transformOf = (page: Page, id: string) => engineEval<number[]>(page, `(e) => e.active().doc.nodes['${id}'].transform.slice()`);
/** the document point under a page point (the live inverse view transform) */
async function worldAt(page: Page, px: number, py: number): Promise<V> {
  const box = (await page.getByTestId('viewport').boundingBox())!;
  return engineEval<V>(page, `(e) => e.active().screenToWorld({ x: ${px - box.x}, y: ${py - box.y} })`);
}
/** RGB on screen at a document point, from a real screenshot */
async function screenRGB(page: Page, x: number, y: number) {
  await page.mouse.move(2, 2);
  const p = await toScreen(page, x, y);
  const img = parsePng(await page.screenshot({ scale: 'css' }));
  const o = (p.y * img.width + p.x) * img.channels;
  return [img.data[o], img.data[o + 1], img.data[o + 2]];
}
/** type a zoom level into the status bar field, then leave the field (keys go back to the canvas) */
async function setZoom(page: Page, pct: number) {
  const f = page.getByTestId('zoom-input');
  await f.fill(`${pct}`);
  await f.press('Enter');
  await f.blur();
}
/** Snapping (smart guides, points, artboards) is on by default and deliberately pulls the
 *  pointer onto nearby geometry; the exactness checks below measure raw pointer mapping. */
const snapOff = (page: Page) => engineEval(page, '(e) => e.store.set((s) => ({ view: { ...s.view, snap: { ...s.view.snap, enabled: false } } }))');
const isRed = (c: number[]) => c[0] > 180 && c[1] < 80 && c[2] < 80;
const isBlue = (c: number[]) => c[2] > 180 && c[0] < 80 && c[1] < 80;
const isWhite = (c: number[]) => c[0] > 240 && c[1] > 240 && c[2] > 240;

test.describe('Core acceptance', () => {
  test('畫布 canvas: zoom about the cursor, pan, select and move are exact at every zoom; view changes never touch the document', async ({ page }) => {
    await freshApp(page);
    await newDocument(page, 800, 600, 'Canvas');
    // start at 100 %: after zooming in about the rectangle, the marquee corners below are still on the canvas
    await exactView(page, 1);
    const id = await rect(page, 100, 100, 300, 250, RED);
    const docBefore = await doc(page);
    const n0 = await steps(page);

    // zoom with Ctrl/⌘ + wheel: the document point under the cursor stays under the cursor
    const p = await toScreen(page, 200, 175);
    await page.mouse.move(p.x, p.y);
    const z0 = (await view(page)).zoom;
    await page.keyboard.down(mod);
    await page.mouse.wheel(0, -300);
    await page.keyboard.up(mod);
    await expect.poll(async () => (await view(page)).zoom).toBeGreaterThan(z0 * 1.5);
    const under = await worldAt(page, p.x, p.y);
    expect(Math.abs(under.x - 200)).toBeLessThan(1);
    expect(Math.abs(under.y - 175)).toBeLessThan(1);

    // pan with Space + drag: the view moves exactly with the pointer
    const v1 = await view(page);
    await page.mouse.move(400, 400);
    await page.keyboard.down('Space');
    await page.mouse.down();
    await page.mouse.move(460, 430, { steps: 5 });
    await page.mouse.up();
    await page.keyboard.up('Space');
    const v2 = await view(page);
    expect(v2.panX - v1.panX).toBeCloseTo(60, 6);
    expect(v2.panY - v1.panY).toBeCloseTo(30, 6);
    expect(v2.zoom).toBe(v1.zoom);
    // view changes are not edits: same document, no history steps
    expect(await steps(page)).toBe(n0);
    expect((await doc(page)).nodes).toEqual(docBefore.nodes);
    expect(await page.evaluate(() => (window as unknown as { __formative: { engine: { state: { tool: string } } } }).__formative.engine.state.tool)).toBe('rect');

    // select: click selects, click on empty canvas clears, a marquee selects
    await tool(page, 'select');
    await clickWorld(page, 150, 150);
    expect(await selection(page)).toEqual([id]);
    await clickWorld(page, 350, 280);
    expect(await selection(page)).toEqual([]);
    await dragWorld(page, 60, 60, 340, 290, 6);
    expect(await selection(page)).toEqual([id]);

    // move at this zoom, at 400 % and at 50 %: the object follows the pointer exactly (screen delta ÷ zoom)
    await snapOff(page);
    const nMoves = await steps(page);
    const base = docBefore.nodes[id].transform;
    const centre = async (): Promise<V> => {
      const t = await transformOf(page, id);
      return { x: 200 + t[4] - base[4], y: 175 + t[5] - base[5] };
    };
    for (const zoomPct of [null, 400, 50]) {
      if (zoomPct) {
        await setZoom(page, zoomPct);
        await expect.poll(async () => Math.round((await view(page)).zoom * 100)).toBe(zoomPct);
        // bring the rectangle to the middle of the view
        const c = await centre();
        await engineEval(page, `(e) => { const s = e.active(); const r = document.querySelector('[data-testid=viewport]').getBoundingClientRect(); const z = s.viewport.zoom; s.viewport = { ...s.viewport, panX: Math.round(r.width / 2 - ${c.x} * z), panY: Math.round(r.height / 2 - ${c.y} * z) }; s.touch(); }`);
      }
      const t0 = await transformOf(page, id);
      const z = (await view(page)).zoom;
      const c = await centre();
      const a = await toScreen(page, c.x, c.y);
      await page.mouse.move(a.x, a.y);
      await page.mouse.down();
      await page.mouse.move(a.x + 37, a.y + 23, { steps: 6 });
      await page.mouse.up();
      const t1 = await transformOf(page, id);
      expect(t1[4] - t0[4], `dx at zoom ${z}`).toBeCloseTo(37 / z, 6);
      expect(t1[5] - t0[5], `dy at zoom ${z}`).toBeCloseTo(23 / z, 6);
      expect(t1.slice(0, 4)).toEqual(t0.slice(0, 4));
    }
    // arrow keys nudge by exactly 1 and (Shift) 10 document units, whatever the zoom
    const tn = await transformOf(page, id);
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Shift+ArrowDown');
    const tk = await transformOf(page, id);
    expect(tk[4] - tn[4]).toBeCloseTo(1, 9);
    expect(tk[5] - tn[5]).toBeCloseTo(10, 9);
    // every drag is one undo step; quick successive nudges coalesce into one step
    expect(await steps(page)).toBe(nMoves + 4);
    // undoing them all restores the exact original position
    for (let i = 0; i < 4; i++) await page.keyboard.press(`${mod}+z`);
    expect(await steps(page)).toBe(nMoves);
    expect(await transformOf(page, id)).toEqual(docBefore.nodes[id].transform);
  });

  test('鋼筆 pen: anchors and handles land where the pointer puts them, to within a quarter document pixel at 400 %', async ({ page }) => {
    await freshApp(page);
    await newDocument(page, 800, 600, 'Pen precision');
    await setZoom(page, 400);
    await engineEval(page, `(e) => { const s = e.active(); const r = document.querySelector('[data-testid=viewport]').getBoundingClientRect(); s.viewport = { ...s.viewport, panX: r.width / 2 - 150 * 4, panY: r.height / 2 - 150 * 4 }; s.touch(); }`);
    await snapOff(page);
    const TOL = 0.5 / 4 + 1e-9; // pointer input is whole screen pixels: half a pixel at 400 %
    const near = (a: number, b: number, tol = TOL) => expect(Math.abs(a - b), `${a} ≈ ${b}`).toBeLessThanOrEqual(tol);

    // a corner, a smooth anchor dragged out to (165.25, 140.5), a corner
    await tool(page, 'pen');
    await clickWorld(page, 110, 150);
    await dragWorld(page, 150, 150, 165.25, 140.5, 6);
    await clickWorld(page, 190, 150);
    await page.keyboard.press('Enter');
    const pathOf = async () => nodesOfType(await doc(page), 'path')[0].geometry!.subpaths[0].points as Array<{ x: number; y: number; inX: number; inY: number; outX: number; outY: number; kind: string }>;
    let pts = await pathOf();
    expect(pts).toHaveLength(3);
    near(pts[1].x, 150);
    near(pts[1].y, 150);
    near(pts[1].outX, 165.25);
    near(pts[1].outY, 140.5);
    // mirrored exactly (G1 + equal length), not just approximately
    expect(pts[1].inX).toBeCloseTo(2 * pts[1].x - pts[1].outX, 9);
    expect(pts[1].inY).toBeCloseTo(2 * pts[1].y - pts[1].outY, 9);

    // Direct Selection: select the anchor, drag its outgoing handle to a new point; the anchor itself does not move
    await tool(page, 'direct');
    await clickWorld(page, pts[1].x, pts[1].y);
    const anchor = { x: pts[1].x, y: pts[1].y };
    await dragWorld(page, pts[1].outX, pts[1].outY, 170.75, 131.25, 6);
    pts = await pathOf();
    near(pts[1].outX, 170.75);
    near(pts[1].outY, 131.25);
    expect(pts[1].x).toBe(anchor.x);
    expect(pts[1].y).toBe(anchor.y);
    // smooth anchor: the other handle turns with it (collinear and opposite)
    const vin = { x: pts[1].inX - pts[1].x, y: pts[1].inY - pts[1].y };
    const vout = { x: pts[1].outX - pts[1].x, y: pts[1].outY - pts[1].y };
    expect(Math.abs(vin.x * vout.y - vin.y * vout.x) / (Math.hypot(vin.x, vin.y) * Math.hypot(vout.x, vout.y))).toBeLessThan(1e-9);
    const afterHandle = await pathOf();

    // zooming out and back changes nothing in the geometry
    const v400 = await view(page);
    await setZoom(page, 37);
    await setZoom(page, 400);
    await engineEval(page, `(e) => { const s = e.active(); s.viewport = { ...s.viewport, panX: ${v400.panX}, panY: ${v400.panY} }; s.touch(); }`);
    expect(await pathOf()).toEqual(afterHandle);
    // undo returns the exact previous handles; redo the exact edited ones
    await page.keyboard.press(`${mod}+z`);
    pts = await pathOf();
    near(pts[1].outX, 165.25);
    near(pts[1].outY, 140.5);
    await page.keyboard.press(`${mod}+Shift+z`);
    expect(await pathOf()).toEqual(afterHandle);
  });

  test('筆刷 brush: a fast stroke is continuous (no gaps between pointer events); each stroke is one undo step; redo restores it', async ({ page }) => {
    await freshApp(page);
    await newDocument(page, 600, 400, 'Brush');
    await page.evaluate(() => (window as unknown as { __formative: { run(id: string): void } }).__formative.run('layer.newPixel'));
    await tool(page, 'brush');
    await engineEval(page, `(e) => { e.setColors({ fill: { r: 20, g: 20, b: 20, a: 1 } }); e.setOptions((o) => ({ brush: { ...o.brush, size: 8, hardness: 1, opacity: 1, flow: 1, spacing: 0.1, smoothing: 0, pressureSize: false, pressureOpacity: false } })); }`);
    const n0 = await steps(page);

    // a curved stroke drawn with few, far-apart pointer events (about 40 screen px apart)
    const pts: V[] = [];
    for (let i = 0; i <= 12; i++) pts.push({ x: 60 + i * 40, y: 200 + Math.sin(i / 2) * 80 });
    const s0 = await toScreen(page, pts[0].x, pts[0].y);
    await page.mouse.move(s0.x, s0.y);
    await page.mouse.down();
    for (const q of pts.slice(1)) {
      const s = await toScreen(page, q.x, q.y);
      await page.mouse.move(s.x, s.y);
    }
    await page.mouse.up();
    expect(await steps(page)).toBe(n0 + 1);

    // every point along the polyline between the events is painted
    const along = await page.evaluate((ps) => {
      const f = (window as unknown as { __formative: { sample(x: number, y: number): number[] } }).__formative;
      const gaps: string[] = [];
      for (let i = 1; i < ps.length; i++) {
        const a = ps[i - 1], b = ps[i];
        const len = Math.hypot(b.x - a.x, b.y - a.y);
        for (let d = 0; d <= len; d += 2) {
          const x = a.x + ((b.x - a.x) * d) / len, y = a.y + ((b.y - a.y) * d) / len;
          const px = f.sample(x, y);
          if (px[0] > 120) gaps.push(`${x.toFixed(1)},${y.toFixed(1)}`);
        }
      }
      return gaps;
    }, pts);
    expect(along, 'unpainted points along the stroke').toEqual([]);
    // a second stroke is a second step
    await dragWorld(page, 60, 360, 540, 360, 3);
    expect(await steps(page)).toBe(n0 + 2);
    expect((await sample(page, 300, 360))[0]).toBeLessThan(120);
    // undo removes the whole second stroke and only it; again removes the first
    await page.keyboard.press(`${mod}+z`);
    expect((await sample(page, 300, 360)).slice(0, 3)).toEqual([255, 255, 255]);
    expect((await sample(page, pts[6].x, pts[6].y))[0]).toBeLessThan(120);
    await page.keyboard.press(`${mod}+z`);
    expect((await sample(page, pts[6].x, pts[6].y)).slice(0, 3)).toEqual([255, 255, 255]);
    // redo brings both back, pixel for pixel
    await page.keyboard.press(`${mod}+Shift+z`);
    await page.keyboard.press(`${mod}+Shift+z`);
    expect((await sample(page, pts[6].x, pts[6].y))[0]).toBeLessThan(120);
    expect((await sample(page, 300, 360))[0]).toBeLessThan(120);
  });

  test('圖層 layers: order, visibility and lock in the Layers panel match the canvas; selection is shared both ways', async ({ page }) => {
    await freshApp(page);
    await newDocument(page, 600, 500, 'Layers');
    const red = await rect(page, 100, 100, 300, 300, RED);
    const blue = await rect(page, 200, 200, 400, 400, BLUE);
    const row = (id: string) => page.locator(`[data-testid="layer-row"][data-id="${id}"]`);
    await expect(row(red)).toHaveCount(1);
    await expect(row(blue)).toHaveCount(1);

    // front = top of the panel = drawn last
    expect(isBlue(await screenRGB(page, 250, 250))).toBe(true);
    const names = () => page.getByTestId('layer-row').evaluateAll((els) => els.map((e) => e.getAttribute('data-id')));
    expect(await names()).toEqual([blue, red]);

    // order: Object ▸ Arrange ▸ Send to Back (Ctrl/⌘+Shift+[) — panel and canvas follow
    await tool(page, 'select');
    await clickWorld(page, 350, 350);
    expect(await selection(page)).toEqual([blue]);
    await expect(row(blue)).toHaveClass(/selected/);
    await page.keyboard.press(`${mod}+Shift+BracketLeft`);
    await expect.poll(names).toEqual([red, blue]);
    expect(isRed(await screenRGB(page, 250, 250))).toBe(true);
    await page.keyboard.press(`${mod}+z`);
    await expect.poll(names).toEqual([blue, red]);
    expect(isBlue(await screenRGB(page, 250, 250))).toBe(true);

    // selecting a row selects on the canvas
    await row(red).locator('.layer-name').click();
    expect(await selection(page)).toEqual([red]);

    // visibility: the eye hides the object on screen and in the document; undo shows it again
    await row(blue).getByTestId('layer-visibility').click();
    expect(isRed(await screenRGB(page, 250, 250))).toBe(true);
    expect(isWhite(await screenRGB(page, 350, 350))).toBe(true);
    expect(isWhite((await sample(page, 350, 350)).slice(0, 3))).toBe(true);
    await expect(row(blue)).toHaveClass(/hidden/);
    // a hidden object cannot be clicked on the canvas
    await tool(page, 'select');
    await clickWorld(page, 350, 350);
    expect(await selection(page)).toEqual([]);
    await page.keyboard.press(`${mod}+z`);
    expect(isBlue(await screenRGB(page, 350, 350))).toBe(true);

    // lock: a locked object cannot be selected or moved on the canvas; it stays visible
    await row(blue).locator('button.lock').click();
    await expect(row(blue).locator('button.lock')).toHaveClass(/on/);
    const t0 = await transformOf(page, blue);
    await clickWorld(page, 350, 350);
    expect(await selection(page)).toEqual([]);
    await dragWorld(page, 350, 350, 450, 420, 5);
    expect(await transformOf(page, blue)).toEqual(t0);
    expect(isBlue(await screenRGB(page, 350, 350))).toBe(true);
    // unlocking makes it editable again
    await row(blue).locator('button.lock').click();
    await clickWorld(page, 350, 350);
    expect(await selection(page)).toEqual([blue]);
  });

  test('文件 document: a mixed vector / text / pixel document saves, reloads and reopens with the same data and the same pixels', async ({ page }) => {
    await freshApp(page);
    await newDocument(page, 500, 400, 'Document');
    // vector shapes (one hidden, one locked, one in a group), text, and a painted pixel layer
    const r1 = await rect(page, 40, 40, 200, 160, RED);
    const r2 = await rect(page, 120, 100, 300, 260, BLUE);
    await engineEval(page, `(e) => e.setColors({ fill: { r: 20, g: 140, b: 60, a: 1 } })`);
    await tool(page, 'ellipse');
    await dragWorld(page, 320, 40, 460, 180);
    await page.keyboard.press(`${mod}+g`);
    await tool(page, 'type');
    await clickWorld(page, 60, 330);
    await page.keyboard.type('FORMATIVE 文件');
    await page.keyboard.press('Escape');
    await page.evaluate(() => (window as unknown as { __formative: { run(id: string): void } }).__formative.run('layer.newPixel'));
    await tool(page, 'brush');
    await engineEval(page, `(e) => { e.setColors({ fill: { r: 240, g: 180, b: 20, a: 1 } }); e.setOptions((o) => ({ brush: { ...o.brush, size: 14, hardness: 0.8, opacity: 1, smoothing: 0 } })); }`);
    await dragWorld(page, 300, 300, 470, 360, 10);
    await engineEval(page, `(e) => { const s = e.active(); s.execute('test', (d) => { const n = { ...d.nodes }; n['${r1}'] = { ...n['${r1}'], visible: false }; n['${r2}'] = { ...n['${r2}'], locked: true }; return { ...d, nodes: n }; }); }`);

    const grid = () =>
      page.evaluate(() => {
        const f = (window as unknown as { __formative: { sample(x: number, y: number): number[] } }).__formative;
        const out: number[] = [];
        for (let y = 5; y < 400; y += 15) for (let x = 5; x < 500; x += 15) out.push(...f.sample(x, y));
        return out;
      });
    const before = await doc(page);
    const pixelsBefore = await grid();
    expect(nodesOfType(before, 'raster')).toHaveLength(1);
    expect(nodesOfType(before, 'text')).toHaveLength(1);

    await page.keyboard.press(`${mod}+s`);
    await expect(page.getByTestId('save-state')).toHaveText(/Saved|已保存/);
    await page.reload();
    await expect(page.getByTestId('home')).toBeVisible();
    await page.getByTestId('project-card').first().locator('.project-thumb').click();
    await expect(page.getByTestId('home')).toBeHidden();
    await expect(page.getByTestId('viewport')).toBeVisible();
    // opening reads the project from IndexedDB: the editor frame can show before the document is there
    await expect.poll(() => engineEval<boolean>(page, '(e) => !!e.active()')).toBe(true);

    const after = await doc(page);
    expect(Object.keys(after.nodes).sort()).toEqual(Object.keys(before.nodes).sort());
    for (const k of Object.keys(before.nodes)) expect(after.nodes[k], before.nodes[k].name).toEqual(before.nodes[k]);
    expect(after.artboards).toEqual(before.artboards);
    expect(after.rootId).toBe(before.rootId);
    // the composited pixels (vector, text, brush stroke) are the same, sample for sample
    await expect.poll(grid, { timeout: 10_000 }).toEqual(pixelsBefore);
    // and it is still editable: the hidden / locked flags survived and work
    expect(after.nodes[r1].visible).toBe(false);
    expect(after.nodes[r2].locked).toBe(true);
  });
});
