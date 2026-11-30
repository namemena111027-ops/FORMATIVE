import { test, expect, type Page, type CDPSession } from '@playwright/test';
import { freshApp, newDocument, tool, command, toScreen, doc, nodesOfType, sample, engineEval } from './helpers';

/**
 * §59 touch and pen input, driven through the Chrome DevTools Protocol so the
 * browser produces real PointerEvents with pointerType "touch"/"pen" and a
 * pressure value. This is emulation: it verifies the app's handling of those
 * events, not the behaviour of a specific tablet, stylus or driver (still
 * listed as untested on real hardware). CDP exists only in Chromium.
 */
test.skip(({ browserName }) => browserName !== 'chromium', 'touch and pen events are emulated through the Chrome DevTools Protocol');

async function cdp(page: Page): Promise<CDPSession> {
  return page.context().newCDPSession(page);
}

const viewport = (page: Page) => engineEval<{ zoom: number; panX: number; panY: number }>(page, `(e) => e.active().viewport`);

test.describe('Touch and pen (emulated)', () => {
  test('two-finger pinch zooms around the pinch centre and does not draw', async ({ page }) => {
    await freshApp(page);
    await newDocument(page, 400, 300, 'Pinch');
    await tool(page, 'rect'); // a stray first finger must not leave a rectangle behind
    const before = await viewport(page);
    const c = await toScreen(page, 200, 150);
    const worldAtCentre = (v: { zoom: number; panX: number; panY: number }, box: { x: number; y: number }) => ({ x: (c.x - box.x - v.panX) / v.zoom, y: (c.y - box.y - v.panY) / v.zoom });
    const box = (await page.getByTestId('viewport').boundingBox())!;
    const s = await cdp(page);
    const pts = (d: number) => [{ x: c.x - d, y: c.y, id: 1 }, { x: c.x + d, y: c.y, id: 2 }];
    await s.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pts(40) });
    for (const d of [50, 60, 70, 80]) await s.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: pts(d) });
    await s.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    const after = await viewport(page);
    expect(after.zoom / before.zoom).toBeCloseTo(2, 1);
    const a = worldAtCentre(before, box), b = worldAtCentre(after, box);
    expect(Math.abs(a.x - b.x)).toBeLessThan(1.5);
    expect(Math.abs(a.y - b.y)).toBeLessThan(1.5);
    expect(nodesOfType(await doc(page), 'path')).toHaveLength(0);
  });

  test('pen pressure controls brush size; pressure 0.2 paints a thinner line than 1.0', async ({ page }) => {
    await freshApp(page);
    await newDocument(page, 300, 200, 'Pen');
    await command(page, 'layer.newPixel');
    await tool(page, 'brush');
    await engineEval(page, `(e) => e.setOptions((o) => ({ brush: { ...o.brush, size: 30, hardness: 1, pressureSize: true, color: { r: 0, g: 0, b: 0, a: 1 } } }))`);
    const s = await cdp(page);
    const stroke = async (y: number, force: number) => {
      const p0 = await toScreen(page, 40, y), p1 = await toScreen(page, 260, y);
      const ev = (type: 'mousePressed' | 'mouseMoved' | 'mouseReleased', x: number, yy: number, buttons: number) => s.send('Input.dispatchMouseEvent', { type, x, y: yy, button: 'left', buttons, clickCount: 1, pointerType: 'pen', force });
      await ev('mousePressed', p0.x, p0.y, 1);
      for (let i = 1; i <= 12; i++) await ev('mouseMoved', p0.x + ((p1.x - p0.x) * i) / 12, p0.y, 1);
      await ev('mouseReleased', p1.x, p1.y, 0);
    };
    await stroke(50, 0.2);
    await stroke(140, 1.0);
    const thickness = async (yc: number) => {
      let n = 0;
      for (let y = yc - 25; y <= yc + 25; y++) if ((await sample(page, 150, y))[0] < 128) n++;
      return n;
    };
    const thin = await thickness(50), thick = await thickness(140);
    // size 30 at pressure 1.0 ≈ 30 px; at 0.2 ≈ 6 px (radius scales with pressure)
    expect(thick).toBeGreaterThanOrEqual(26);
    expect(thick).toBeLessThanOrEqual(34);
    expect(thin).toBeGreaterThanOrEqual(3);
    expect(thin).toBeLessThanOrEqual(9);
    // each stroke is one undo step
    const labels = await engineEval<string[]>(page, `(e) => e.active().history.entries().past.map(x => x.label)`);
    expect(labels.filter((l) => l === 'history.paint')).toHaveLength(2);
  });

  test('palm rejection: touches are ignored while a pen stroke is in progress', async ({ page }) => {
    await freshApp(page);
    await newDocument(page, 300, 200, 'Palm');
    await command(page, 'layer.newPixel');
    await tool(page, 'brush');
    await engineEval(page, `(e) => e.setOptions((o) => ({ brush: { ...o.brush, size: 10, hardness: 1, color: { r: 0, g: 0, b: 0, a: 1 } } }))`);
    const s = await cdp(page);
    const p0 = await toScreen(page, 40, 40), p1 = await toScreen(page, 120, 40);
    await s.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: p0.x, y: p0.y, button: 'left', buttons: 1, clickCount: 1, pointerType: 'pen', force: 0.8 });
    // a palm touching elsewhere on the canvas during the pen stroke
    const palm = await toScreen(page, 200, 160);
    await s.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: palm.x, y: palm.y, id: 7 }] });
    await s.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: palm.x + 30, y: palm.y, id: 7 }] });
    await s.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await s.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p1.x, y: p1.y, button: 'left', buttons: 1, pointerType: 'pen', force: 0.8 });
    await s.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: p1.x, y: p1.y, button: 'left', buttons: 0, clickCount: 1, pointerType: 'pen', force: 0 });
    expect((await sample(page, 80, 40))[0]).toBeLessThan(128); // pen painted
    expect((await sample(page, 215, 160))[0]).toBeGreaterThan(200); // palm did not
  });
});
