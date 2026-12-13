import { test, expect, type Page } from '@playwright/test';
import { initializeCanvas, readPsd, type Layer } from 'ag-psd';
import { freshApp, newDocument, tool, dragWorld, clickWorld, engineEval, command, mod } from './helpers';
import { diffStats, parsePng, type Img } from '../helpers/images';

/**
 * File ▸ Export ▸ PSD: a layered 8-bit RGB file. It is read back by ag-psd
 * (an independent PSD implementation, dev dependency only) and by FORMATIVE's
 * own PSD import, and both must show the same layers and the same picture as
 * the document.
 */
// Node has no canvas: ag-psd only needs plain pixel buffers here (useImageData)
initializeCanvas(
  () => {
    throw new Error('no canvas in Node');
  },
  (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) }) as unknown as ImageData,
);

async function exportAs(page: Page, format: 'png' | 'psd'): Promise<{ name: string; bytes: Buffer }> {
  await page.keyboard.press(`${mod}+Shift+e`);
  await page.getByTestId('export-format').selectOption(format);
  const dl = page.waitForEvent('download');
  await page.getByTestId('do-export').click();
  const file = await dl;
  const bytes = Buffer.concat(await (await file.createReadStream())!.toArray());
  // a compatibility report keeps the dialog open
  if (await page.getByTestId('dialog-export').count()) await page.keyboard.press('Escape');
  await expect(page.getByTestId('dialog-export')).toHaveCount(0);
  return { name: file.suggestedFilename(), bytes };
}

/** patch the top-level node named `name` */
const patch = (page: Page, name: string, p: Record<string, unknown>) =>
  engineEval(page, `(e) => { const s = e.active(); const n = Object.values(s.doc.nodes).find((x) => x.name === ${JSON.stringify(name)}); s.execute('test', (d) => ({ ...d, nodes: { ...d.nodes, [n.id]: { ...d.nodes[n.id], ...${JSON.stringify(p)} } } })); }`);
const renameSelected = (page: Page, name: string) =>
  engineEval(page, `(e) => { const s = e.active(); const id = s.selection[0] ?? s.activeLayer; s.execute('test', (d) => ({ ...d, nodes: { ...d.nodes, [id]: { ...d.nodes[id], name: ${JSON.stringify(name)} } } })); }`);

test.describe('PSD export', () => {
  test('layers, groups, masks and properties survive; ag-psd and FORMATIVE read the same picture', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await freshApp(page);
    await newDocument(page, 300, 200, 'PSD Out');

    // a pixel layer: a red block, then a layer mask from the left half of it
    await command(page, 'layer.newPixel');
    await renameSelected(page, 'Paint 繪圖');
    await tool(page, 'marqueeRect');
    await dragWorld(page, 20, 20, 120, 100);
    await engineEval(page, `(e) => e.setColors({ fill: { r: 230, g: 30, b: 30, a: 1 } })`);
    await command(page, 'edit.fillPixels');
    await dragWorld(page, 20, 20, 70, 100);
    await command(page, 'layer.mask.selection');
    await engineEval(page, `(e) => { e.active().rasterSelection = null; }`);

    // a locked, half-opaque Multiply rectangle with a clipped rectangle above it
    await engineEval(page, `(e) => e.setColors({ fill: { r: 40, g: 90, b: 220, a: 1 } })`);
    await tool(page, 'rect');
    await dragWorld(page, 100, 60, 220, 160);
    await renameSelected(page, 'Box');
    await engineEval(page, `(e) => e.setColors({ fill: { r: 250, g: 200, b: 0, a: 1 } })`);
    await dragWorld(page, 160, 40, 260, 120);
    await renameSelected(page, 'Clip');
    await patch(page, 'Clip', { clipped: true });
    await patch(page, 'Box', { blendMode: 'multiply', opacity: 0.5, locked: true });

    // a Pass Through group of two shapes
    await engineEval(page, `(e) => e.setColors({ fill: { r: 20, g: 160, b: 90, a: 1 } })`);
    await tool(page, 'ellipse');
    await dragWorld(page, 30, 120, 90, 180);
    await tool(page, 'rect');
    await dragWorld(page, 60, 140, 140, 190);
    await engineEval(page, `(e) => { const s = e.active(); const ids = Object.values(s.doc.nodes).filter((n) => n.type === 'path' && n.name !== 'Box' && n.name !== 'Clip').map((n) => n.id); e.select(ids); }`);
    await page.keyboard.press(`${mod}+g`);
    await renameSelected(page, 'Group 群組');
    await patch(page, 'Group 群組', { passThrough: true });

    // type, and a hidden rectangle
    await tool(page, 'type');
    await clickWorld(page, 200, 180);
    await page.keyboard.type('PSD');
    await page.keyboard.press('Escape');
    await renameSelected(page, 'Title');
    await tool(page, 'rect');
    await dragWorld(page, 240, 10, 290, 50);
    await renameSelected(page, 'Hidden');
    await patch(page, 'Hidden', { visible: false });
    await engineEval(page, '(e) => e.select([])');

    const order = await engineEval<string[]>(page, `(e) => { const d = e.active().doc; return d.nodes[d.rootId].children.map((id) => d.nodes[id].name); }`);
    expect(order).toEqual(['Paint 繪圖', 'Box', 'Clip', 'Group 群組', 'Title', 'Hidden']);

    const png = parsePng((await exportAs(page, 'png')).bytes);
    const psdFile = await exportAs(page, 'psd');
    // the app names it "PSD Out.psd"; WebKit replaces spaces in download names with underscores
    expect(psdFile.name).toMatch(/^PSD[ _]Out\.psd$/);
    expect(psdFile.bytes.subarray(0, 4).toString('latin1')).toBe('8BPS');

    // ── read by ag-psd ──
    const psd = readPsd(psdFile.bytes, { useImageData: true, skipThumbnail: true });
    expect([psd.width, psd.height]).toEqual([300, 200]);
    const top = psd.children!;
    expect(top.map((l) => l.name)).toEqual(['Background', ...order]);
    const byName = (n: string, list: Layer[] = top) => list.find((l) => l.name === n)!;
    const paint = byName('Paint 繪圖');
    expect([paint.left, paint.top, paint.right, paint.bottom]).toEqual([20, 20, 120, 100]);
    const pd = paint.imageData!.data;
    expect(Array.from(pd.slice(0, 4))).toEqual([230, 30, 30, 255]);
    // the mask stayed a layer mask: white over the left half, black elsewhere
    expect(paint.mask?.imageData).toBeTruthy();
    const mk = paint.mask!;
    const maskAt = (x: number, y: number) => mk.imageData!.data[((y - mk.top!) * (mk.right! - mk.left!) + (x - mk.left!)) * 4];
    expect(maskAt(40, 50)).toBe(255);
    expect(maskAt(100, 50)).toBe(0);
    const box = byName('Box');
    expect(box.blendMode).toBe('multiply');
    expect(box.opacity).toBeCloseTo(128 / 255, 2);
    expect(box.protected?.all).toBe(true);
    expect(byName('Clip').clipping).toBe(true);
    const group = byName('Group 群組');
    expect(group.children?.map((l) => l.name)).toHaveLength(2);
    expect(group.blendMode).toBe('pass through');
    expect(byName('Hidden').hidden).toBe(true);
    expect(byName('Title').imageData).toBeTruthy();
    // the merged image is the document as the PNG export shows it
    const comp: Img = { width: psd.imageData!.width, height: psd.imageData!.height, channels: 4, data: new Uint8Array(psd.imageData!.data.buffer) };
    const d1 = diffStats(png, comp);
    expect(d1.max).toBeLessThanOrEqual(2);

    // ── reopened by FORMATIVE ──
    await page.getByTestId('file-open').setInputFiles({ name: 'PSD Out.psd', mimeType: 'image/vnd.adobe.photoshop', buffer: psdFile.bytes });
    await expect.poll(() => engineEval<string>(page, '(e) => e.active().doc.name')).toBe('PSD Out');
    if (await page.getByTestId('dialog-report').count()) await page.keyboard.press('Escape');
    const info = await engineEval<Array<{ name: string; type: string; blend: string; opacity: number; visible: boolean; locked: boolean; clipped: boolean; pass: boolean; mask: boolean; kids: number }>>(page, `(e) => {
      const d = e.active().doc;
      return d.nodes[d.rootId].children.map((id) => { const n = d.nodes[id]; return { name: n.name, type: n.type, blend: n.blendMode, opacity: Math.round(n.opacity * 255), visible: n.visible, locked: n.locked, clipped: n.clipped, pass: !!n.passThrough, mask: !!n.mask, kids: n.type === 'group' ? n.children.length : 0 }; });
    }`);
    expect(info.map((n) => n.name)).toEqual(['Background', ...order]);
    const get = (n: string) => info.find((x) => x.name === n)!;
    expect(get('Paint 繪圖').mask).toBe(true);
    expect(get('Box')).toMatchObject({ blend: 'multiply', opacity: 128, locked: true });
    expect(get('Clip').clipped).toBe(true);
    expect(get('Group 群組')).toMatchObject({ type: 'group', pass: true, kids: 2 });
    expect(get('Hidden').visible).toBe(false);
    const png2 = parsePng((await exportAs(page, 'png')).bytes);
    const d2 = diffStats(png, png2);
    expect(d2.max).toBeLessThanOrEqual(3);
    expect(errors).toEqual([]);
  });
});
