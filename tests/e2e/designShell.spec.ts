import { test, expect, type Page } from '@playwright/test';
import { doc, nodesOfType, freshApp, newDocument, command, engineEval, dragWorld, tool } from './helpers';

/** clear local projects, then open the app link as a visitor does (no ?start=home) */
async function openLink(page: Page): Promise<void> {
  await page.goto('./favicon.svg');
  await page.evaluate(async () => {
    localStorage.clear();
    await new Promise<void>((res) => {
      const r = indexedDB.deleteDatabase('formative');
      r.onsuccess = r.onerror = r.onblocked = () => res();
    });
  });
  await page.goto('./');
  await expect(page.getByTestId('viewport')).toBeVisible();
  await page.waitForFunction(() => !!(window as unknown as { __formative?: unknown }).__formative);
}

/** a PNG: red square on white, with a blue bar (three colours to trace) */
async function threeColourPng(page: Page): Promise<Buffer> {
  const b64 = await page.evaluate(() => {
    const cv = document.createElement('canvas');
    cv.width = 120;
    cv.height = 80;
    const g = cv.getContext('2d')!;
    g.fillStyle = '#fff';
    g.fillRect(0, 0, 120, 80);
    g.fillStyle = 'rgb(220,20,20)';
    g.fillRect(10, 10, 40, 40);
    g.fillStyle = 'rgb(20,40,220)';
    g.fillRect(70, 20, 30, 50);
    return cv.toDataURL('image/png').split(',')[1];
  });
  return Buffer.from(b64, 'base64');
}

test.describe('Design shell (the user-supplied layout)', () => {
  test('the link opens straight into an untitled A3 document with the designed chrome', async ({ page }) => {
    await openLink(page);
    await expect(page.getByTestId('home')).toHaveCount(0);
    const info = await engineEval<{ name: string; units: string; w: number; h: number; n: number }>(
      page,
      '(e) => { const s = e.active(); const ab = s.doc.artboards[0]; return { name: s.doc.name, units: s.doc.units, w: ab.width, h: ab.height, n: e.state.sessions.length }; }',
    );
    expect(info.name).toMatch(/^(未命名|Untitled)-1$/);
    expect(info.units).toBe('mm');
    expect(info.n).toBe(1);
    // A3 (297 × 420 mm) at 72 ppi, in whole pixels, fitted at the design's 59.12 %
    expect(info.w).toBe(842);
    expect(info.h).toBe(1191);
    await expect(page.getByTestId('doc-tab')).toContainText(/(未命名|Untitled)-1/);
    await expect(page.getByTestId('doc-tab-meta')).toHaveText(/^[\d.]+ % \(RGB\/.+\)$/);
    // the control bar, toolbar extras, status bar and Properties of the design
    for (const id of ['ctl-generate-vector', 'ctl-isolate', 'ctl-align-menu', 'ctl-layers', 'toolbar-edit', 'draw-normal', 'draw-behind', 'draw-inside', 'props-units', 'props-artboard', 'props-generate-vector', 'props-scale-corners'])
      await expect(page.getByTestId(id), id).toBeVisible();
    await expect(page.getByTestId('draw-inside')).toBeDisabled();
    // a reload with nothing saved does not stack up untitled documents
    await page.reload();
    await expect(page.getByTestId('viewport')).toBeVisible();
    await page.waitForFunction(() => !!(window as unknown as { __formative?: unknown }).__formative);
    expect(await engineEval<number>(page, '(e) => e.state.sessions.length')).toBe(1);
  });

  test('draw modes: Draw Behind places a new rectangle under the selected one; Draw Inside clips it', async ({ page }) => {
    await freshApp(page, { defaults: true });
    await newDocument(page, 400, 300, 'Modes');
    // draw with the rectangle tool so the real tool path is used
    await tool(page, 'rect');
    await dragWorld(page, 50, 50, 150, 150);
    const first = (await doc(page)).nodes;
    const a = Object.values(first).find((n) => (n as { type: string }).type === 'path') as { id: string; parent: string };
    await page.getByTestId('draw-behind').click();
    await dragWorld(page, 100, 100, 200, 200);
    let d = await doc(page);
    let kids = (d.nodes[a.parent] as unknown as { children: string[] }).children;
    expect(kids.indexOf(a.id)).toBe(kids.length - 1);
    // select the first rectangle and draw inside it
    await engineEval(page, `(e) => e.active().setSelection(['${a.id}'])`);
    await expect(page.getByTestId('draw-inside')).toBeEnabled();
    await page.getByTestId('draw-inside').click();
    await dragWorld(page, 120, 120, 180, 180);
    d = await doc(page);
    kids = (d.nodes[a.parent] as unknown as { children: string[] }).children;
    const inside = kids[kids.indexOf(a.id) + 1];
    expect((d.nodes[inside] as unknown as { clipped?: boolean }).clipped).toBe(true);
    await page.getByTestId('draw-normal').click();
    expect(await engineEval<string>(page, '(e) => e.state.drawMode')).toBe('normal');
  });

  test('Generate Vector traces a placed image into one filled path per colour (white ignored); one undo step', async ({ page }) => {
    await freshApp(page);
    await newDocument(page, 400, 300, 'Trace');
    await page.getByTestId('file-place').setInputFiles({ name: 'logo.png', mimeType: 'image/png', buffer: await threeColourPng(page) });
    await expect.poll(async () => nodesOfType(await doc(page), 'image').length).toBe(1);
    await command(page, 'object.generateVector');
    await expect(page.getByTestId('dialog-generate-vector')).toBeVisible();
    await page.getByTestId('trace-colors').fill('3');
    await page.getByTestId('trace-colors').press('Tab');
    await page.getByTestId('apply-generate-vector').click();
    await expect(page.getByTestId('dialog-generate-vector')).toHaveCount(0);
    await expect.poll(async () => nodesOfType(await doc(page), 'path').length).toBe(2);
    const d = await doc(page);
    const paths = nodesOfType(d, 'path') as unknown as Array<{ name: string; parent: string; fills: Array<{ paint: { color: { r: number; g: number; b: number } } }> }>;
    const colours = paths.map((p) => p.fills[0].paint.color).map((c) => (c.r > c.b ? 'red' : 'blue')).sort();
    expect(colours).toEqual(['blue', 'red']);
    // both in one new group, which is selected; the image stays
    expect(new Set(paths.map((p) => p.parent)).size).toBe(1);
    expect(await engineEval<string[]>(page, '(e) => e.active().selection')).toEqual([paths[0].parent]);
    expect(nodesOfType(d, 'image')).toHaveLength(1);
    await page.keyboard.press('Control+z');
    await expect.poll(async () => nodesOfType(await doc(page), 'path').length).toBe(0);
  });

  test('Generate Vector with nothing selected asks for a picture, places it and opens the trace options', async ({ page }) => {
    await freshApp(page, { defaults: true });
    await newDocument(page, 400, 300, 'Trace 2');
    await expect(page.getByTestId('ctl-generate-vector')).toBeEnabled();
    const chooser = page.waitForEvent('filechooser');
    await page.getByTestId('ctl-generate-vector').click();
    await (await chooser).setFiles({ name: 'mark.png', mimeType: 'image/png', buffer: await threeColourPng(page) });
    await expect(page.getByTestId('dialog-generate-vector')).toBeVisible();
    expect(nodesOfType(await doc(page), 'image')).toHaveLength(1);
    await page.getByTestId('apply-generate-vector').click();
    await expect.poll(async () => nodesOfType(await doc(page), 'path').length).toBeGreaterThanOrEqual(2);
  });
});
