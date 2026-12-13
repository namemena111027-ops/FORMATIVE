import { test, expect, type Page } from '@playwright/test';
import { freshApp, newDocument, tool, clickWorld, dragWorld, doc, command, toScreen, exactView } from './helpers';

/** Artboard options (size presets, orientation, name, position, Fit to Artwork Bounds / Selected Art) and document bleed — through the panel, menus and the canvas. */

/** Properties edits the active artboard while the Artboard tool is chosen */
const props = (page: Page) => page.getByTestId('properties-panel');
async function artboardProps(page: Page) {
  await tool(page, 'artboard');
  return props(page);
}
const size = async (page: Page, i = 0) => {
  const a = (await doc(page)).artboards[i];
  return [a.x, a.y, a.width, a.height];
};
async function artboardsMenu(page: Page, id: string) {
  await page.getByTestId('menu-object').click();
  await page.locator('.menu-sub', { has: page.getByTestId(`cmd-${id}`) }).locator('.has-sub').hover();
  await page.getByTestId(`cmd-${id}`).click();
}
/** is a red bleed line drawn on the overlay within ±4 device pixels of this world point (horizontally)? */
async function bleedLineAt(page: Page, wx: number, wy: number): Promise<boolean> {
  const p = await toScreen(page, wx, wy);
  return page.evaluate(([x, y]) => {
    const c = document.querySelector<HTMLCanvasElement>('.canvas-overlay')!;
    const r = c.getBoundingClientRect();
    const k = c.width / r.width;
    const d = c.getContext('2d')!.getImageData(Math.floor((x - r.left) * k) - 4, Math.floor((y - r.top) * k), 9, 1).data;
    for (let i = 0; i < 9; i++) if (d[i * 4 + 3] > 60 && d[i * 4] > 150 && d[i * 4 + 1] < 120 && d[i * 4 + 2] < 120) return true;
    return false;
  }, [p.x, p.y]);
}

test.describe('Artboards and bleed (takeover §artboards)', () => {
  test.beforeEach(async ({ page }) => {
    await freshApp(page);
    await newDocument(page, 400, 300);
  });

  test('Properties: a size preset keeps the orientation, the orientation buttons swap it, each is one undo step; name and position', async ({ page }) => {
    const panel = await artboardProps(page);
    await expect(panel.getByTestId('artboard-preset')).toHaveValue('custom');
    await expect(panel.getByTestId('artboard-landscape')).toHaveAttribute('aria-pressed', 'true');
    await panel.getByTestId('artboard-preset').selectOption('a4');
    expect(await size(page)).toEqual([0, 0, 842, 595]); // A4 at 72 ppi, landscape like the 400 × 300 artboard
    await expect(panel.getByTestId('artboard-preset')).toHaveValue('a4');
    await panel.getByTestId('artboard-portrait').click();
    expect(await size(page)).toEqual([0, 0, 595, 842]);
    await expect(panel.getByTestId('artboard-portrait')).toHaveAttribute('aria-pressed', 'true');
    await expect(panel.getByTestId('artboard-preset')).toHaveValue('a4');
    await command(page, 'edit.undo');
    expect(await size(page)).toEqual([0, 0, 842, 595]);
    await command(page, 'edit.undo');
    expect(await size(page)).toEqual([0, 0, 400, 300]);
    await expect(panel.getByTestId('artboard-preset')).toHaveValue('custom');
    // name and position, typed
    await panel.getByTestId('artboard-name').fill('Cover 封面');
    await panel.getByTestId('artboard-x').fill('120');
    await panel.getByTestId('artboard-x').press('Enter');
    const a = (await doc(page)).artboards[0];
    expect(a.name).toBe('Cover 封面');
    expect(a.x).toBe(120);
  });

  test('bleed: typed in the panel, drawn as a red outline around the artboard, written to the PDF as bleed and trim boxes', async ({ page }) => {
    // 200 %: the artboard and 36 units of bleed on either side lie on the canvas (fit to window leaves
    // only 16 px at the sides of a width-limited artboard)
    await exactView(page, 2);
    const panel = await artboardProps(page);
    expect(await bleedLineAt(page, -18, 150)).toBe(false);
    await panel.getByTestId('bleed-all').fill('18');
    await panel.getByTestId('bleed-all').press('Enter');
    expect((await doc(page)).bleed).toEqual({ top: 18, right: 18, bottom: 18, left: 18 });
    await expect.poll(() => bleedLineAt(page, -18, 150)).toBe(true);
    expect(await bleedLineAt(page, 418, 150)).toBe(true);
    expect(await bleedLineAt(page, -60, 150)).toBe(false);
    // unlinked: only the left side changes
    await panel.getByTestId('bleed-link').uncheck();
    await panel.getByTestId('bleed-left').fill('36');
    await panel.getByTestId('bleed-left').press('Enter');
    expect((await doc(page)).bleed).toEqual({ top: 18, right: 18, bottom: 18, left: 36 });
    // PDF export: the option appears because the document has a bleed
    await page.keyboard.press('Control+Shift+e');
    await page.getByTestId('export-format').selectOption('pdf');
    await expect(page.getByTestId('export-bleed')).toBeChecked();
    const dl = page.waitForEvent('download');
    await page.getByTestId('do-export').click();
    const pdf = Buffer.concat(await (await (await dl).createReadStream())!.toArray()).toString('latin1');
    // 400 × 300 at 72 ppi grown by 36 + 18 horizontally and 18 + 18 vertically
    expect(pdf).toContain('/MediaBox [0 0 454 336]');
    expect(pdf).toContain('/TrimBox [36 18 436 318]');
    // without the bleed
    await page.keyboard.press('Control+Shift+e');
    await page.getByTestId('export-format').selectOption('pdf');
    await page.getByTestId('export-bleed').uncheck();
    const dl2 = page.waitForEvent('download');
    await page.getByTestId('do-export').click();
    const plain = Buffer.concat(await (await (await dl2).createReadStream())!.toArray()).toString('latin1');
    expect(plain).toContain('/MediaBox [0 0 400 300]');
    expect(plain).not.toContain('/TrimBox');
  });

  test('Object ▸ Artboards ▸ Fit to Artwork Bounds and Fit to Selected Art', async ({ page }) => {
    await tool(page, 'rect');
    await dragWorld(page, 60, 50, 160, 120);
    await dragWorld(page, 250, 180, 330, 260);
    await tool(page, 'select');
    await page.keyboard.press('Escape');
    await artboardsMenu(page, 'object.artboard.fitArtwork');
    const d = await doc(page);
    const paths = Object.values(d.nodes).filter((n) => n.type === 'path');
    expect(paths).toHaveLength(2);
    const [x, y, w, h] = await size(page);
    // the artboard holds both rectangles with their strokes and nothing more (12 px allows for the stroke and the pixel rounding)
    const hugs = (b: number[], l: number, t: number, r: number, btm: number) => {
      expect(b[0]).toBeLessThanOrEqual(l);
      expect(b[0]).toBeGreaterThan(l - 12);
      expect(b[1]).toBeLessThanOrEqual(t);
      expect(b[1]).toBeGreaterThan(t - 12);
      expect(b[0] + b[2]).toBeGreaterThanOrEqual(r);
      expect(b[0] + b[2]).toBeLessThan(r + 12);
      expect(b[1] + b[3]).toBeGreaterThanOrEqual(btm);
      expect(b[1] + b[3]).toBeLessThan(btm + 12);
    };
    hugs([x, y, w, h], 61, 51, 329, 259);
    // Fit to Selected Art: only the second rectangle
    await clickWorld(page, 290, 220);
    await artboardsMenu(page, 'object.artboard.fitSelection');
    hugs(await size(page), 251, 181, 329, 259);
    await command(page, 'edit.undo');
    expect((await size(page))[2]).toBeGreaterThan(260);
  });

  test('Artboard tool option bar: the same preset and orientation controls', async ({ page }) => {
    await tool(page, 'artboard');
    const bar = page.getByTestId('optionsbar');
    await expect(bar.getByTestId('artboard-preset')).toHaveCount(0); // no artboard chosen yet
    await clickWorld(page, 200, 150); // choose the artboard
    await bar.getByTestId('artboard-preset').selectOption('letter');
    expect(await size(page)).toEqual([0, 0, 792, 612]);
    await bar.getByTestId('artboard-portrait').click();
    expect(await size(page)).toEqual([0, 0, 612, 792]);
  });
});
