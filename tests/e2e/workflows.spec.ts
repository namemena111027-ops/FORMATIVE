import { test, expect } from '@playwright/test';
import { freshApp, newDocument, doc, nodesOfType, tool, clickWorld, dragWorld, sample, makePng, command, engineEval } from './helpers';

test.describe('Creative workflows (§70)', () => {
  test('70.1 vector logo: pen → anchors → pathfinder → gradient → SVG', async ({ page }) => {
    await freshApp(page);
    await newDocument(page, 600, 600, 'Logo');
    await tool(page, 'ellipse');
    await dragWorld(page, 100, 100, 350, 350);
    await tool(page, 'pen');
    await clickWorld(page, 250, 150);
    await clickWorld(page, 500, 250);
    await dragWorld(page, 400, 480, 300, 520, 5);
    await clickWorld(page, 250, 150);
    await page.keyboard.press('Escape');
    // select both and unite
    await tool(page, 'select');
    await command(page, 'select.allObjects');
    await command(page, 'object.pathfinder.union');
    let d = await doc(page);
    const paths = nodesOfType(d, 'path');
    expect(paths).toHaveLength(1);
    const merged = paths[0];
    expect(merged.geometry!.subpaths.length).toBe(1);
    // the united shape keeps true curves (handles), not a dense polyline
    const pts = merged.geometry!.subpaths[0].points;
    expect(pts.length).toBeLessThan(20);
    expect(pts.some((p) => Math.hypot(p.outX - p.x, p.outY - p.y) > 5)).toBe(true);
    // gradient tool on the selected vector
    await tool(page, 'gradient');
    await dragWorld(page, 120, 300, 480, 300, 5);
    d = await doc(page);
    const fill = (d.nodes[merged.id] as unknown as { fills: Array<{ paint: { type: string } }> }).fills[0];
    expect(fill.paint.type).toBe('linear');
    // edit an anchor after the boolean: still a normal editable path
    await tool(page, 'direct');
    const p = pts[0];
    await dragWorld(page, p.x, p.y, p.x + 10, p.y + 10, 4);
    d = await doc(page);
    expect(nodesOfType(d, 'path')[0].geometry!.subpaths[0].points[0].x).toBeCloseTo(p.x + 10, 0);
    // SVG export contains a gradient and the path
    const svg = await engineEval<string>(page, `async (e) => (await (await import('/FORMATIVE/__nope__').catch(() => ({})), window.__formativeExport ? '' : ''))`).catch(() => '');
    void svg;
    await page.keyboard.press('Control+Shift+e');
    await page.getByTestId('export-format').selectOption('svg');
    const dl = page.waitForEvent('download');
    await page.getByTestId('do-export').click();
    const text = Buffer.concat(await (await (await dl).createReadStream())!.toArray()).toString('utf8');
    expect(text).toContain('<linearGradient');
    expect(text).toMatch(/<path d="M[^"]+C/);
  });

  test('70.2 photo poster: import → crop → mask → text → effect → PNG', async ({ page }) => {
    await freshApp(page);
    await newDocument(page, 600, 800, 'Poster');
    const png = await makePng(page, 600, 800, [40, 90, 160]);
    await page.getByTestId('file-place').setInputFiles({ name: 'bg.png', mimeType: 'image/png', buffer: png });
    await expect.poll(async () => nodesOfType(await doc(page), 'image').length).toBe(1);
    // crop the artboard (non-destructive) with the crop tool
    await tool(page, 'crop');
    // at 50 % a 100-px crop is exactly 50 screen pixels, so whole-pixel mouse
    // input (all browsers) can express it exactly
    await engineEval(page, `(e) => e.setZoom(0.5)`);
    await dragWorld(page, 600, 800, 600, 700, 4); // drag bottom-right corner handle up 100
    await page.keyboard.press('Enter');
    let d = await doc(page);
    expect(d.artboards[0].height).toBe(700);
    // mask from a marquee selection
    await tool(page, 'select');
    await clickWorld(page, 300, 300);
    await tool(page, 'marqueeEllipse');
    await dragWorld(page, 100, 100, 500, 600);
    await command(page, 'layer.mask.selection');
    d = await doc(page);
    expect(nodesOfType(d, 'image')[0].mask).toBeTruthy();
    expect((await sample(page, 300, 350)).slice(0, 3)).toEqual([40, 90, 160]);
    expect((await sample(page, 20, 20)).slice(0, 3)).toEqual([255, 255, 255]); // masked out → white artboard
    await command(page, 'select.deselect');
    // headline text with a live drop shadow
    await tool(page, 'type');
    await clickWorld(page, 60, 650);
    await page.keyboard.type('夏日 Festival');
    await page.keyboard.press('Escape');
    await tool(page, 'select');
    d = await doc(page);
    const text = nodesOfType(d, 'text')[0];
    await engineEval(page, `(e) => e.select(['${text.id}'])`);
    await command(page, 'effect.dropShadow');
    d = await doc(page);
    expect((d.nodes[text.id] as unknown as { effects: unknown[] }).effects).toHaveLength(1);
    await page.keyboard.press('Control+s');
    await expect(page.getByTestId('save-state')).toHaveText(/Saved|已保存/);
    await page.keyboard.press('Control+Shift+e');
    await page.getByTestId('export-format').selectOption('png');
    await page.getByTestId('export-scale').selectOption('2');
    const dl = page.waitForEvent('download');
    await page.getByTestId('do-export').click();
    const buf = Buffer.concat(await (await (await dl).createReadStream())!.toArray());
    expect(buf.readUInt32BE(16)).toBe(1200);
    expect(buf.readUInt32BE(20)).toBe(1400);
  });

  test('70.3 raster illustration: brush, eraser, opacity, undo/redo, save', async ({ page }) => {
    await freshApp(page);
    await newDocument(page, 400, 300, 'Painting');
    await command(page, 'layer.newPixel');
    await tool(page, 'brush');
    await page.evaluate(() => (window as unknown as { __formative: { engine: { setColors(c: unknown): void } } }).__formative.engine.setColors({ fill: { r: 230, g: 57, b: 70, a: 1 } }));
    await dragWorld(page, 40, 150, 360, 150, 16);
    const painted = await sample(page, 200, 150);
    expect(painted[0]).toBeGreaterThan(200);
    expect(painted[1]).toBeLessThan(90);
    await tool(page, 'eraser');
    await dragWorld(page, 200, 100, 200, 200, 8);
    expect((await sample(page, 200, 150)).slice(0, 3)).toEqual([255, 255, 255]);
    // layer opacity
    await page.getByTestId('layer-opacity').fill('50');
    const half = await sample(page, 100, 150);
    expect(half[1]).toBeGreaterThan(120);
    // undo opacity + eraser; redo eraser
    await page.keyboard.press('Control+z');
    await page.keyboard.press('Control+z');
    expect((await sample(page, 200, 150))[0]).toBeGreaterThan(200);
    await page.keyboard.press('Control+Shift+z');
    expect((await sample(page, 200, 150)).slice(0, 3)).toEqual([255, 255, 255]);
    // a whole stroke is one history entry
    const labels = await engineEval<string[]>(page, `(e) => e.active().history.entries().past.map(x => x.label)`);
    expect(labels.filter((l) => l === 'history.paint')).toHaveLength(1);
    await page.keyboard.press('Control+s');
    await expect(page.getByTestId('save-state')).toHaveText(/Saved|已保存/);
  });
});

test.describe('Editing robustness', () => {
  test('IME composition never triggers tool shortcuts; committed text is inserted once', async ({ page }) => {
    await freshApp(page);
    await newDocument(page, 400, 300, 'IME');
    await tool(page, 'type');
    await clickWorld(page, 50, 100);
    const ta = page.getByTestId('text-input');
    await expect(ta).toBeFocused();
    // simulate a Zhuyin/Pinyin composition: keys pressed while composing must not switch tools
    await ta.dispatchEvent('compositionstart', { data: '' });
    await page.keyboard.press('v'); // would be the Selection tool shortcut
    await ta.dispatchEvent('compositionupdate', { data: 'ㄋㄧˇ' });
    expect(await engineEval<string>(page, `(e) => e.state.tool`)).toBe('type');
    await ta.evaluate((el: HTMLTextAreaElement) => {
      el.value = '你';
      el.dispatchEvent(new CompositionEvent('compositionend', { data: '你', bubbles: true }));
      el.dispatchEvent(new InputEvent('input', { data: '你', inputType: 'insertCompositionText', bubbles: true }));
    });
    await page.keyboard.insertText('好');
    await page.keyboard.press('Escape');
    const d = await doc(page);
    expect(nodesOfType(d, 'text')[0].runs!.map((r) => r.text).join('')).toBe('你好');
  });

  test('filter dialog: preview does not modify the document; cancel leaves it untouched; apply is one undo step', async ({ page }) => {
    await freshApp(page);
    await newDocument(page, 200, 200, 'Filters');
    await command(page, 'layer.newPixel');
    await command(page, 'select.allPixels');
    await page.evaluate(() => (window as unknown as { __formative: { engine: { setColors(c: unknown): void } } }).__formative.engine.setColors({ fill: { r: 0, g: 0, b: 0, a: 1 } }));
    await tool(page, 'marqueeRect');
    await dragWorld(page, 0, 0, 100, 200);
    await command(page, 'edit.fillPixels');
    await command(page, 'select.deselect');
    const rev0 = (await doc(page)).rev;
    const edge0 = await sample(page, 100, 100);
    await command(page, 'filter.gaussianBlur');
    await expect(page.getByTestId('dialog-pixel-op')).toBeVisible();
    await page.getByTestId('fparam-radius').fill('8');
    await page.getByTestId('fparam-radius').press('Enter');
    await expect(page.getByTestId('apply-pixel-op')).toBeEnabled();
    expect((await doc(page)).rev).toBe(rev0);
    await page.keyboard.press('Escape');
    expect((await doc(page)).rev).toBe(rev0);
    expect(await sample(page, 100, 100)).toEqual(edge0);
    await command(page, 'filter.gaussianBlur');
    await expect(page.getByTestId('apply-pixel-op')).toBeEnabled();
    await page.getByTestId('apply-pixel-op').click();
    const blurred = await sample(page, 100, 100);
    expect(blurred[0]).not.toBe(edge0[0]);
    await page.keyboard.press('Control+z');
    expect(await sample(page, 100, 100)).toEqual(edge0);
  });

  test('crash recovery: unsaved work is offered after the tab is closed', async ({ page, context }) => {
    await freshApp(page);
    await newDocument(page, 300, 200, 'Recover me');
    await tool(page, 'rect');
    await dragWorld(page, 50, 50, 150, 150);
    // wait for the debounced autosave snapshot
    await engineEval(page, `async (e) => { const p = window.__formative.persistence; await p.autosave(e.active()); }`);
    const page2 = await context.newPage();
    await page.close();
    await page2.goto('./');
    await expect(page2.getByTestId('recovery')).toBeVisible();
    await page2.getByTestId('recover').click();
    await expect(page2.getByTestId('home')).toBeHidden();
    const d = await doc(page2);
    expect(nodesOfType(d, 'path')).toHaveLength(1);
    await expect(page2.getByTestId('save-state')).toHaveText(/Recovered|已復原/);
  });

  test('two tabs on the same project: the second opens read-only', async ({ page, context }) => {
    await freshApp(page);
    await newDocument(page, 300, 200, 'Shared');
    await page.keyboard.press('Control+s');
    await expect(page.getByTestId('save-state')).toHaveText(/Saved|已保存/);
    const page2 = await context.newPage();
    await page2.goto('./');
    await page2.getByTestId('project-card').first().locator('.project-thumb').click();
    await expect(page2.getByTestId('home')).toBeHidden();
    await expect.poll(() => engineEval<boolean>(page2, `(e) => e.active().readOnly`)).toBe(true);
    const ok = await engineEval<boolean>(page2, `(e) => { try { e.active().execute('x', d => d); return true; } catch { return false; } }`);
    expect(ok).toBe(false);
  });

  test('corrupted .formative file is rejected without touching open work', async ({ page }) => {
    await freshApp(page);
    await newDocument(page, 300, 200, 'Safe');
    await tool(page, 'rect');
    await dragWorld(page, 10, 10, 100, 100);
    const before = await doc(page);
    // a zip with the right signature but garbage inside
    const bad = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(200, 7)]);
    await page.getByTestId('file-open').setInputFiles({ name: 'broken.formative', mimeType: 'application/octet-stream', buffer: bad });
    await expect(page.getByTestId('toast-error')).toBeVisible();
    const after = await doc(page);
    expect(after.rev).toBe(before.rev);
    expect(Object.keys(after.nodes)).toEqual(Object.keys(before.nodes));
  });

  test('malicious SVG is sanitized on import', async ({ page }) => {
    await freshApp(page);
    await newDocument(page, 300, 200, 'SVG');
    const evil = `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" onload="window.__pwned=1"><script>window.__pwned=2</script><rect width="50" height="50" fill="red" onclick="window.__pwned=3"/><image href="https://example.com/x.png" width="10" height="10"/></svg>`;
    await page.getByTestId('file-place').setInputFiles({ name: 'evil.svg', mimeType: 'image/svg+xml', buffer: Buffer.from(evil) });
    await expect(page.getByTestId('dialog-report')).toBeVisible();
    expect(await page.evaluate(() => (window as unknown as { __pwned?: number }).__pwned)).toBeUndefined();
    const d = await doc(page);
    expect(nodesOfType(d, 'path')).toHaveLength(1);
    expect(JSON.stringify(d)).not.toContain('pwned');
  });
});
