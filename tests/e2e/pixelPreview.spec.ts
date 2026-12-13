import { test, expect, type Page } from '@playwright/test';
import { freshApp, newDocument, exactView, tool, dragWorld, toScreen, engineEval, sample, mod } from './helpers';

/**
 * View ▸ Pixel Preview (takeover §2.3) with the menu and Ctrl/⌘+Alt+Y: at
 * 800% an antialiased edge pixel of an ellipse is one flat block on screen,
 * the colour of that pixel in a real 1× PNG export; without Pixel Preview the edge is
 * sharp inside the same block. It is a view setting: no undo step, the
 * document does not change.
 */

/** the main canvas pixel under a world point */
async function screen(page: Page, wx: number, wy: number): Promise<number[]> {
  const p = await toScreen(page, wx, wy);
  return page.evaluate(([x, y]) => {
    const c = document.querySelector<HTMLCanvasElement>('.canvas-main')!;
    const r = c.getBoundingClientRect();
    const k = c.width / r.width;
    return Array.from(c.getContext('2d')!.getImageData(Math.floor((x - r.left) * k), Math.floor((y - r.top) * k), 1, 1).data);
  }, [p.x, p.y]);
}
const near = (a: number[], b: number[], tol: number) => a.slice(0, 3).every((v, i) => Math.abs(v - b[i]) <= tol);
const spread = (a: number[], b: number[]) => Math.max(...a.slice(0, 3).map((v, i) => Math.abs(v - b[i])));

test('Pixel Preview: an edge pixel is one flat block in the colour of the 1× export; menu and Ctrl/⌘+Alt+Y; no undo step', async ({ page, browserName }) => {
  await freshApp(page);
  await newDocument(page, 400, 300, 'Pixel preview');
  // whole-pixel mapping, so the ellipse is drawn at the whole-number coordinates this check was written for
  // (with fractional coordinates WebKit antialiases the edge differently on the export canvas: CI, f79dc54)
  await exactView(page, 2);
  await tool(page, 'ellipse');
  await dragWorld(page, 20, 20, 140, 100);
  await tool(page, 'select');
  // a blue fill and no stroke, so the edge is the antialiased boundary of the fill
  await engineEval(page, `(e) => { const s = e.active(); const id = s.selection[0]; s.execute('k', (d) => ({ ...d, nodes: { ...d.nodes, [id]: { ...d.nodes[id], fills: [{ id: 'f', enabled: true, opacity: 1, paint: { type: 'solid', color: { r: 0, g: 60, b: 230, a: 1 } } }], strokes: [], rev: d.nodes[id].rev + 1 } } })); }`);
  await page.keyboard.press('Escape');

  // an edge pixel on row 35 whose export colour is between the inside and the outside
  const row = 35;
  let edge = -1;
  const white = [255, 255, 255];
  const inside = await sample(page, 80, 60);
  for (let x = 18; x < 60 && edge < 0; x++) {
    const c = await sample(page, x, row);
    if (spread(c, white) > 40 && spread(c, inside) > 40) edge = x;
  }
  expect(edge).toBeGreaterThan(0);
  // the pixel in a real File ▸ Quick Export as PNG (1×), decoded in the browser
  const dl = page.waitForEvent('download');
  await page.getByTestId('menu-file').click();
  await page.getByTestId('cmd-file.quickPng').click();
  const png = await (await dl).createReadStream().then(async (st) => {
    const parts: Buffer[] = [];
    for await (const c of st) parts.push(c as Buffer);
    return Buffer.concat(parts);
  });
  const exported = await page.evaluate(async ([b64, x, y]) => {
    const bytes = Uint8Array.from(atob(b64 as string), (ch) => ch.charCodeAt(0));
    const bmp = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    const c = new OffscreenCanvas(bmp.width, bmp.height);
    const g = c.getContext('2d')!;
    g.drawImage(bmp, 0, 0);
    return Array.from(g.getImageData(x as number, y as number, 1, 1).data);
  }, [png.toString('base64'), edge, row] as const);

  // 800% with the edge pixel in the middle of the view
  await engineEval(page, `(e) => { e.setZoom(8); const s = e.active(); s.viewport = { ...s.viewport, panX: e.ui.viewportSize.width / 2 - ${edge + 0.5} * 8, panY: e.ui.viewportSize.height / 2 - ${row + 0.5} * 8 }; s.touch(); }`);
  const steps0 = await engineEval<number>(page, '(e) => e.active().history.entries().past.length');
  const doc0 = await engineEval<string>(page, '(e) => JSON.stringify(e.active().doc.nodes)');

  // normal view: the edge runs through the block, so its two sides differ
  await expect.poll(async () => spread(await screen(page, edge + 0.1, row + 0.5), await screen(page, edge + 0.9, row + 0.5))).toBeGreaterThan(30);

  // View ▸ Pixel Preview: the whole block is the exported pixel
  await page.getByTestId('menu-view').click();
  await page.getByTestId('cmd-view.pixelPreview').click();
  // In WebKit the decoded Quick Export pixel differs from the preview by a few levels
  // (CI, commit abdbf36: block 167,187,246 — the same as in Chromium — export 159,182,246),
  // so there the block is compared with the export within 10; it must still be one flat
  // block (nearest-neighbour enlargement) of an antialiased edge colour
  const tol = browserName === 'webkit' ? 10 : 3;
  const flat = (cs: number[][]) => cs.every((c) => near(c, cs[0], 3));
  await expect.poll(async () => near(await screen(page, edge + 0.1, row + 0.5), exported, tol), { message: `screen ${await screen(page, edge + 0.1, row + 0.5)} vs export ${exported}` }).toBe(true);
  const block = [await screen(page, edge + 0.1, row + 0.5)];
  for (const [dx, dy] of [[0.9, 0.5], [0.1, 0.1], [0.9, 0.9], [0.5, 0.5]]) block.push(await screen(page, edge + dx, row + dy));
  console.log(`pixel preview ${browserName}: block ${JSON.stringify(block)}, export ${exported}`);
  expect(flat(block), `block ${JSON.stringify(block)}`).toBe(true);
  expect(near(block[0], exported, tol), `block ${block[0]} vs export ${exported}`).toBe(true);
  expect(spread(block[0], white) > 20 && spread(block[0], inside) > 20, `an edge colour: ${block[0]}`).toBe(true);
  await page.getByTestId('menu-view').click();
  await expect(page.getByTestId('cmd-view.pixelPreview')).toHaveAttribute('aria-checked', 'true');
  await page.keyboard.press('Escape');

  // Ctrl/⌘+Alt+Y turns it off again; nothing was added to the history, the document is unchanged
  await page.keyboard.press(`${mod}+Alt+y`);
  await expect.poll(async () => spread(await screen(page, edge + 0.1, row + 0.5), await screen(page, edge + 0.9, row + 0.5))).toBeGreaterThan(30);
  expect(await engineEval<boolean>(page, '(e) => e.active().pixelPreview')).toBe(false);
  await page.keyboard.press(`${mod}+Alt+y`);
  expect(await engineEval<boolean>(page, '(e) => e.active().pixelPreview')).toBe(true);
  expect(await engineEval<number>(page, '(e) => e.active().history.entries().past.length')).toBe(steps0);
  expect(await engineEval<string>(page, '(e) => JSON.stringify(e.active().doc.nodes)')).toBe(doc0);
});
