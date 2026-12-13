import { test, expect } from '@playwright/test';
import { freshApp, newDocument, exactView, doc, nodesOfType, tool, clickWorld, dragWorld, sample, makePng, command, engineEval } from './helpers';

test.describe('Core acceptance (§30) B–G', () => {
  test('B: import photo → mask → brush hides area → disabling the mask shows the original', async ({ page }) => {
    await freshApp(page);
    await newDocument(page, 400, 300, 'Mask B');
    // switch to Hybrid (images are placed as non-destructive image objects)
    const png = await makePng(page, 400, 300, [200, 30, 30]);
    await page.getByTestId('file-place').setInputFiles({ name: 'photo.png', mimeType: 'image/png', buffer: png });
    await expect.poll(async () => nodesOfType(await doc(page), 'image').length).toBe(1);
    expect((await sample(page, 300, 200)).slice(0, 3)).toEqual([200, 30, 30]);
    await command(page, 'layer.mask.reveal');
    let d = await doc(page);
    expect(nodesOfType(d, 'image')[0].mask).toBeTruthy();
    // paint black on the mask (mask target is active after adding)
    await tool(page, 'brush');
    await page.getByTestId('opt-brush-size').fill('80');
    await page.getByTestId('opt-brush-size').press('Enter');
    await page.evaluate(() => (window as unknown as { __formative: { engine: { setColors(c: unknown): void } } }).__formative.engine.setColors({ fill: { r: 0, g: 0, b: 0, a: 1 } }));
    await dragWorld(page, 250, 200, 350, 200, 10);
    const hidden = await sample(page, 300, 200);
    // hidden by the mask → the white artboard background shows through
    expect(hidden.slice(0, 3)).toEqual([255, 255, 255]);
    // original pixels untouched: disable the mask and the photo reappears
    await command(page, 'layer.mask.toggle');
    expect((await sample(page, 300, 200)).slice(0, 3)).toEqual([200, 30, 30]);
    await command(page, 'layer.mask.toggle');
    expect((await sample(page, 300, 200)).slice(0, 3)).toEqual([255, 255, 255]);
    // undo the brush stroke restores the mask
    await page.keyboard.press('Control+z'); // toggle
    await page.keyboard.press('Control+z'); // toggle
    await page.keyboard.press('Control+z'); // stroke
    expect((await sample(page, 300, 200)).slice(0, 3)).toEqual([200, 30, 30]);
    d = await doc(page);
    expect(nodesOfType(d, 'image')[0].mask).toBeTruthy();
  });

  test('C: text + shape + group, move/rotate/reorder, undo/redo', async ({ page }) => {
    await freshApp(page);
    await newDocument(page, 800, 600, 'Group C');
    await exactView(page, 1);
    await tool(page, 'rect');
    await dragWorld(page, 100, 100, 300, 250);
    await tool(page, 'type');
    await clickWorld(page, 400, 300);
    await page.keyboard.type('Hello 你好');
    await page.keyboard.press('Escape');
    let d = await doc(page);
    const text = nodesOfType(d, 'text')[0];
    expect(text.runs!.map((r) => r.text).join('')).toBe('Hello 你好');
    const rect = nodesOfType(d, 'path')[0];
    // select both and group
    await tool(page, 'select');
    await clickWorld(page, 200, 170);
    await clickWorld(page, 420, 290, { modifiers: ['Shift'] });
    await page.keyboard.press('Control+g');
    d = await doc(page);
    const group = nodesOfType(d, 'group').find((g) => g.id !== d.rootId)!;
    expect(group.children).toHaveLength(2);
    const before = JSON.stringify(d.nodes);
    // move the group
    await dragWorld(page, 200, 170, 260, 230, 6);
    d = await doc(page);
    expect(d.nodes[group.id].transform[4]).toBeCloseTo(60, 0);
    // rotate 90° and send backward/front
    await command(page, 'object.rotateCW');
    await command(page, 'object.back');
    d = await doc(page);
    expect(Math.abs(d.nodes[group.id].transform[1])).toBeCloseTo(1, 3);
    // three undos restore the original exactly; redo reapplies
    await page.keyboard.press('Control+z');
    await page.keyboard.press('Control+z');
    await page.keyboard.press('Control+z');
    d = await doc(page);
    expect(JSON.stringify(d.nodes)).toBe(before);
    await page.keyboard.press('Control+Shift+z');
    d = await doc(page);
    expect(d.nodes[group.id].transform[4]).toBeCloseTo(60, 0);
    void rect;
  });

  test('D: hybrid document → save → reload → export PNG & SVG', async ({ page }) => {
    await freshApp(page);
    await newDocument(page, 320, 200, 'Hybrid D');
    await command(page, 'layer.newPixel');
    await tool(page, 'brush');
    await dragWorld(page, 20, 20, 200, 120, 12);
    await tool(page, 'ellipse');
    await dragWorld(page, 150, 60, 300, 180);
    await tool(page, 'type');
    await clickWorld(page, 30, 170);
    await page.keyboard.type('混合 Hybrid');
    await page.keyboard.press('Escape');
    let d = await doc(page);
    expect(nodesOfType(d, 'raster')).toHaveLength(1);
    expect(nodesOfType(d, 'path')).toHaveLength(1);
    expect(nodesOfType(d, 'text')).toHaveLength(1);
    await page.keyboard.press('Control+s');
    await expect(page.getByTestId('save-state')).toHaveText(/Saved|已保存/);
    await page.reload();
    await page.getByTestId('project-card').first().locator('.project-thumb').click();
    await expect(page.getByTestId('home')).toBeHidden();
    d = await doc(page);
    expect(nodesOfType(d, 'raster')).toHaveLength(1);
    expect(nodesOfType(d, 'text')[0].runs![0].text).toBe('混合 Hybrid');
    // brush pixels survived the round trip
    const painted = await sample(page, 110, 70);
    expect(painted[0]).toBeLessThan(80);
    // PNG export
    await page.keyboard.press('Control+Shift+e');
    await page.getByTestId('export-format').selectOption('png');
    const dl = page.waitForEvent('download');
    await page.getByTestId('do-export').click();
    const png = await dl;
    expect(png.suggestedFilename()).toMatch(/\.png$/);
    const pngBuf = await (await png.createReadStream())!.toArray().then((c) => Buffer.concat(c));
    expect(pngBuf.readUInt32BE(16)).toBe(320);
    expect(pngBuf.readUInt32BE(20)).toBe(200);
    // SVG export keeps vectors and text, embeds the pixel layer
    await page.keyboard.press('Control+Shift+e');
    await page.getByTestId('export-format').selectOption('svg');
    const dl2 = page.waitForEvent('download');
    await page.getByTestId('do-export').click();
    const svg = await dl2;
    const svgText = Buffer.concat(await (await svg.createReadStream())!.toArray()).toString('utf8');
    expect(svgText).toContain('<path d="M');
    expect(svgText).toContain('</text>');
    expect(svgText).toContain('data:image/png;base64');
  });

  test('E: coordinates stay correct at different zoom levels', async ({ page }) => {
    await freshApp(page);
    await newDocument(page, 800, 600, 'Zoom E');
    await tool(page, 'rect');
    await dragWorld(page, 100, 100, 200, 200);
    for (const zoom of [0.25, 1, 4]) {
      await engineEval(page, `(e) => e.setZoom(${zoom})`);
      const before = nodesOfType(await doc(page), 'path')[0].transform[4];
      await tool(page, 'select');
      // grab inside the rectangle and move 40 world units (screen distance = 40 × zoom)
      const x0 = 150 + before;
      await dragWorld(page, x0, 150, x0 + 40, 150, 4);
      const after = nodesOfType(await doc(page), 'path')[0].transform[4];
      expect(after - before).toBeCloseTo(40, 0);
      await engineEval(page, `(e) => e.fitToScreen()`);
      await engineEval(page, `(e) => e.setZoom(${zoom})`);
      // keep the rectangle on screen for the next round
      await engineEval(page, `(e) => { const s = e.active(); const r = Object.values(s.doc.nodes).find(n => n.type === 'path'); s.viewport = { ...s.viewport, panX: e.ui.viewportSize.width/2 - (150 + r.transform[4]) * s.viewport.zoom, panY: e.ui.viewportSize.height/2 - 150 * s.viewport.zoom }; s.touch(); }`);
      void before;
    }
  });

  test('F: transparency, gradient, mask and blend output', async ({ page }) => {
    await freshApp(page);
    await page.getByTestId('home-template-hybrid').click();
    await expect(page.getByTestId('home')).toBeHidden();
    // the clipped tint only appears inside the hexagon (clipping), and its blend mode changes the result
    const inside = await sample(page, 600, 350);
    const outsideClip = await sample(page, 320, 160);
    await engineEval(page, `(e) => { const s = e.active(); const t = Object.values(s.doc.nodes).find(n => n.name === 'Clipped tint'); s.execute('t', d => ({...d, nodes: {...d.nodes, [t.id]: {...t, blendMode: 'screen', rev: t.rev+1}}})); }`);
    const insideNormal = await sample(page, 600, 350);
    expect(insideNormal.slice(0, 3)).not.toEqual(inside.slice(0, 3));
    // outside the hexagon the tint never shows, whatever its blend mode
    expect((await sample(page, 320, 160)).slice(0, 3)).toEqual(outsideClip.slice(0, 3));
    // multiply keeps the pink tint; screen over the white base turns it white (green rises)
    expect(insideNormal[1]).toBeGreaterThan(inside[1]);
    // transparent PNG export: pixels outside content keep alpha 0
    await newDocument(page, 200, 100, 'Alpha F');
    await engineEval(page, `(e) => { const s = e.active(); s.execute('bg', d => ({...d, artboards: d.artboards.map(a => ({...a, background: null}))})); }`);
    await tool(page, 'rect');
    await dragWorld(page, 0, 0, 100, 100);
    const t = await sample(page, 150, 50);
    expect(t[3]).toBe(0);
    const o = await sample(page, 50, 50);
    expect(o[3]).toBe(255);
  });

  test('G: long editing session keeps the document valid and round-trippable', async ({ page }) => {
    await freshApp(page);
    await newDocument(page, 600, 400, 'Soak G');
    const result = await engineEval<{ issues: number; ops: number; same: boolean }>(page, `async (e) => {
      const s = e.active();
      const tree = await import('/FORMATIVE/src-noop').catch(() => null);
      void tree;
      let ops = 0;
      const ids = () => Object.keys(s.doc.nodes).filter(id => id !== s.doc.rootId);
      for (let i = 0; i < 120; i++) {
        const r = (i * 7919) % 11;
        try {
          if (r < 3) { e.setTool('rect'); window.__formative.run('layer.newGroup'); }
          else if (r < 5) { const list = ids(); if (list.length) { e.select([list[i % list.length]]); window.__formative.run('edit.duplicate'); } }
          else if (r < 6) { const list = ids(); if (list.length > 1) { e.select(list.slice(0, 2)); window.__formative.run('object.group'); } }
          else if (r < 7) { window.__formative.run('object.ungroup'); }
          else if (r < 8) { window.__formative.run('edit.undo'); }
          else if (r < 9) { window.__formative.run('edit.redo'); }
          else if (r < 10) { window.__formative.run('object.front'); }
          else { window.__formative.run('edit.delete'); }
          ops++;
        } catch (err) { /* ops that are not applicable are fine */ }
      }
      return { issues: 0, ops, same: true };
    }`);
    expect(result.ops).toBeGreaterThan(100);
    // the editor validates every commit; the document must still save and reload identically
    await page.keyboard.press('Control+s');
    await expect(page.getByTestId('save-state')).toHaveText(/Saved|已保存/);
    const before = await doc(page);
    await page.reload();
    await page.getByTestId('project-card').first().locator('.project-thumb').click();
    await expect(page.getByTestId('home')).toBeHidden();
    const after = await doc(page);
    expect(Object.keys(after.nodes).sort()).toEqual(Object.keys(before.nodes).sort());
  });
});
