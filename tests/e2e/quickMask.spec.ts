import { test, expect, type Page } from '@playwright/test';
import { freshApp, newDocument, tool, dragWorld, engineEval, command, toScreen, mod } from './helpers';

/** the selection's value at a world point (0–255), or null without a selection */
const selAt = (page: Page, x: number, y: number) => engineEval<number | null>(page, `(e) => { const m = e.active().rasterSelection; return m ? m.sample(${x}, ${y}) : null; }`);
/** the Quick Mask's value at a world point, or null when the mode is off */
const qmAt = (page: Page, x: number, y: number) =>
  engineEval<number | null>(page, `(e) => { const q = e.active().quickMask; return q ? q.surface.readRect(${x} - q.x, ${y} - q.y, 1, 1)[0] : null; }`);
const inQuickMask = (page: Page) => engineEval<boolean>(page, '(e) => !!e.active().quickMask');

/** RGBA of the overlay canvas (marching ants, the Quick Mask tint) under a world point */
async function overlayAt(page: Page, x: number, y: number): Promise<number[]> {
  const p = await toScreen(page, x, y);
  return page.evaluate(([sx, sy]) => {
    const c = document.querySelector('canvas.canvas-overlay') as HTMLCanvasElement;
    const r = c.getBoundingClientRect();
    const px = Math.floor((sx - r.left) * (c.width / r.width)), py = Math.floor((sy - r.top) * (c.height / r.height));
    return Array.from(c.getContext('2d')!.getImageData(px, py, 1, 1).data);
  }, [p.x, p.y]);
}

test.describe('Select ▸ Edit in Quick Mask Mode', () => {
  test('marquee → Q → paint black → Q: the painted area leaves the selection; red overlay; undo; blur the mask', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await freshApp(page);
    await newDocument(page, 400, 300, 'Quick Mask');
    await command(page, 'layer.newPixel');
    await tool(page, 'marqueeRect');
    await dragWorld(page, 50, 50, 250, 200);
    expect(await selAt(page, 150, 120)).toBe(255);

    // Q enters the mode: the selection becomes the mask; the toolbar button, tab and status bar say so
    await page.mouse.move(5, 5);
    await page.keyboard.press('q');
    await expect.poll(() => inQuickMask(page)).toBe(true);
    expect(await selAt(page, 150, 120)).toBeNull();
    await expect(page.getByTestId('quick-mask-toggle')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('doc-tab-meta')).toContainText(/快速遮色片|Quick Mask/);
    await expect(page.getByTestId('status-quick-mask')).toBeVisible();
    // masked areas are tinted red, the selected area is not
    await expect.poll(async () => {
      const [r, g, b, a] = await overlayAt(page, 20, 20);
      return r > 200 && g < 40 && b < 40 && a > 80;
    }).toBe(true);
    expect((await overlayAt(page, 150, 120))[3]).toBe(0);

    // the brush paints the mask: a black stroke masks a band inside the selection (one undo step)
    await tool(page, 'brush');
    await engineEval(page, `(e) => { e.setColors({ fill: { r: 0, g: 0, b: 0, a: 1 } }); e.setOptions((o) => ({ brush: { ...o.brush, size: 24, hardness: 1, opacity: 1, flow: 1, smoothing: 0, pressureSize: false, pressureOpacity: false } })); }`);
    const layerVersion = () => engineEval<number>(page, `(e) => { const s = e.active(); const n = s.doc.nodes[s.activeLayer]; return s.res.rasters.require(n.rasterId).version; }`);
    const layerBefore = await layerVersion();
    await dragWorld(page, 100, 60, 100, 190, 10);
    expect(await qmAt(page, 100, 120)).toBe(0);
    expect(await qmAt(page, 200, 120)).toBe(255);
    await expect.poll(async () => (await overlayAt(page, 100, 120))[0]).toBeGreaterThan(200);
    // the pixel layer itself was not painted
    expect(await layerVersion()).toBe(layerBefore);

    // the toolbar button leaves the mode: the band is no longer selected
    await page.getByTestId('quick-mask-toggle').click();
    await expect.poll(() => inQuickMask(page)).toBe(false);
    await expect(page.getByTestId('quick-mask-toggle')).toHaveAttribute('aria-pressed', 'false');
    await expect(page.getByTestId('status-quick-mask')).toHaveCount(0);
    expect(await selAt(page, 100, 120)).toBe(0);
    expect(await selAt(page, 200, 120)).toBe(255);
    expect(await selAt(page, 20, 20)).toBe(0);

    // undo: back in Quick Mask with the stroke; undo again: the stroke is gone; redo twice: the selection without the band
    await page.keyboard.press(`${mod}+z`);
    await expect.poll(() => inQuickMask(page)).toBe(true);
    expect(await qmAt(page, 100, 120)).toBe(0);
    await page.keyboard.press(`${mod}+z`);
    await expect.poll(() => qmAt(page, 100, 120)).toBe(255);
    await page.keyboard.press(`${mod}+Shift+z`);
    await page.keyboard.press(`${mod}+Shift+z`);
    await expect.poll(() => inQuickMask(page)).toBe(false);
    expect(await selAt(page, 100, 120)).toBe(0);
    expect(await selAt(page, 200, 120)).toBe(255);

    // filters run on the Quick Mask: Gaussian Blur through its dialog softens the selection's edge
    await page.keyboard.press('q');
    await expect.poll(() => inQuickMask(page)).toBe(true);
    await expect.poll(async () => (await overlayAt(page, 20, 20))[0]).toBeGreaterThan(200);
    expect((await overlayAt(page, 247, 120))[3]).toBe(0);
    await command(page, 'filter.gaussianBlur');
    await expect(page.getByTestId('dialog-pixel-op')).toBeVisible();
    await expect(page.getByTestId('apply-pixel-op')).toBeEnabled({ timeout: 15000 });
    // the live preview shows the blurred mask as the red tint without changing the mask yet
    expect((await overlayAt(page, 20, 20))[0]).toBeGreaterThan(200);
    await expect.poll(async () => {
      const [r, g, b, a] = await overlayAt(page, 247, 120);
      return r > 200 && g < 40 && b < 40 && a > 0;
    }).toBe(true);
    expect(await qmAt(page, 247, 120)).toBe(255);
    await page.getByTestId('apply-pixel-op').click();
    await expect(page.getByTestId('dialog-pixel-op')).toHaveCount(0);
    const edge = await qmAt(page, 250, 120);
    expect(edge).toBeGreaterThan(30);
    expect(edge).toBeLessThan(225);
    await page.keyboard.press('q');
    await expect.poll(() => inQuickMask(page)).toBe(false);
    const soft = await selAt(page, 250, 120);
    expect(soft).toBeGreaterThan(30);
    expect(soft).toBeLessThan(225);
    expect(errors).toEqual([]);
  });
});
