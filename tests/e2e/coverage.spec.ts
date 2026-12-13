import { test, expect } from '@playwright/test';
import opentype from 'opentype.js';
import { freshApp, newDocument, tool, command, clickWorld, dragWorld, doc, nodesOfType, sample, engineEval, toScreen } from './helpers';

/**
 * End-to-end coverage for features that were integrated but not yet tested:
 * curvature tool, Shape Builder, rasterize, font import + embedding, storage
 * quota failure, project management, .formative export/open, nested tools,
 * workspaces, rulers/guides/rotation, context menus and the phone layout.
 */

/** The font-building part of opentype.js (the app's own type declarations only cover parsing). */
interface OtPath { moveTo(x: number, y: number): void; lineTo(x: number, y: number): void; close(): void }
interface OtBuilder {
  Path: new () => OtPath;
  Glyph: new (o: { name: string; unicode: number; advanceWidth: number; path: OtPath }) => unknown;
  Font: new (o: { familyName: string; styleName: string; unitsPerEm: number; ascender: number; descender: number; glyphs: unknown[] }) => { toArrayBuffer(): ArrayBuffer };
}
const ot = opentype as unknown as OtBuilder;

/** A real OpenType font built in the test: 'A' is a solid 600×700 square. */
function squareFont(): Buffer {
  const notdef = new ot.Glyph({ name: '.notdef', unicode: 0, advanceWidth: 650, path: new ot.Path() });
  const p = new ot.Path();
  p.moveTo(50, 0);
  p.lineTo(650, 0);
  p.lineTo(650, 700);
  p.lineTo(50, 700);
  p.close();
  const a = new ot.Glyph({ name: 'A', unicode: 65, advanceWidth: 700, path: p });
  const space = new ot.Glyph({ name: 'space', unicode: 32, advanceWidth: 300, path: new ot.Path() });
  const font = new ot.Font({ familyName: 'FormativeTestSquare', styleName: 'Regular', unitsPerEm: 1000, ascender: 800, descender: -200, glyphs: [notdef, a, space] });
  return Buffer.from(font.toArrayBuffer());
}

test.describe('Vector tools', () => {
  test('curvature tool: clicks become a smooth path through the clicked points', async ({ page }) => {
    await freshApp(page);
    await newDocument(page, 400, 300, 'Curvature');
    await page.getByTestId('tool-pen').click({ button: 'right' });
    await page.getByTestId('tool-curvature').click();
    for (const [x, y] of [[50, 200], [150, 80], [250, 200], [350, 80]]) await clickWorld(page, x, y);
    await page.keyboard.press('Escape');
    const p = nodesOfType(await doc(page), 'path')[0];
    expect(p).toBeTruthy();
    const pts = p.geometry!.subpaths[0].points;
    expect(pts.map((q) => [Math.round(q.x), Math.round(q.y)])).toEqual([[50, 200], [150, 80], [250, 200], [350, 80]]);
    // interior anchors are smooth: handles on opposite sides, collinear with the anchor
    for (const q of pts.slice(1, -1)) {
      const cross = (q.inX - q.x) * (q.outY - q.y) - (q.inY - q.y) * (q.outX - q.x);
      expect(Math.abs(cross)).toBeLessThan(1e-3 * Math.hypot(q.inX - q.x, q.inY - q.y) * Math.hypot(q.outX - q.x, q.outY - q.y) + 1e-6);
      expect(Math.hypot(q.outX - q.x, q.outY - q.y)).toBeGreaterThan(5);
    }
  });

  test('Shape Builder: drag across regions merges them; Alt-click deletes a region', async ({ page }) => {
    await freshApp(page);
    await newDocument(page, 400, 300, 'Builder');
    await tool(page, 'rect');
    await dragWorld(page, 50, 50, 200, 200);
    await dragWorld(page, 150, 100, 300, 250);
    await page.keyboard.press('Control+a');
    await tool(page, 'shapeBuilder');
    // three regions: A-only, overlap, B-only. Drag from A-only to the overlap → merged
    await dragWorld(page, 80, 80, 175, 150, 10);
    let paths = nodesOfType(await doc(page), 'path');
    // merged (A-only ∪ overlap) + B-only
    expect(paths).toHaveLength(2);
    // Alt-click the B-only region removes it
    await page.keyboard.press('Control+a');
    await tool(page, 'shapeBuilder');
    await clickWorld(page, 270, 230, { modifiers: ['Alt'] });
    paths = nodesOfType(await doc(page), 'path');
    expect(paths).toHaveLength(1);
    expect((await sample(page, 270, 230)).slice(0, 3)).toEqual([255, 255, 255]);
    expect((await sample(page, 80, 80))[3]).toBe(255);
  });
});

test.describe('Blend and Repeat (VEC-22, expanded)', () => {
  test('Blend dialog creates intermediate steps; Repeat dialog makes a radial array', async ({ page }) => {
    await freshApp(page);
    await newDocument(page, 600, 400, 'Generate');
    await tool(page, 'rect');
    await dragWorld(page, 20, 20, 80, 80);
    await dragWorld(page, 300, 20, 330, 50);
    await page.keyboard.press('Control+a');
    await command(page, 'object.blend');
    await expect(page.getByTestId('dialog-blend')).toBeVisible();
    await page.getByTestId('blend-steps').fill('4');
    await page.getByTestId('blend-steps').press('Tab');
    await page.getByTestId('blend-live').uncheck();
    await page.getByTestId('apply-blend').click();
    let d = await doc(page);
    expect(nodesOfType(d, 'path')).toHaveLength(6);
    const group = nodesOfType(d, 'group').find((g) => g.name === 'Blend')!;
    expect(group.children).toHaveLength(6);
    // repeat: one small square radially, 6 copies
    await page.keyboard.press('Control+z');
    await tool(page, 'select');
    await engineEval(page, `(e) => e.select([])`);
    await clickWorld(page, 315, 35);
    await command(page, 'object.repeat');
    await page.getByTestId('repeat-mode').selectOption('radial');
    await page.getByTestId('repeat-count').fill('6');
    await page.getByTestId('repeat-count').press('Tab');
    await page.getByTestId('repeat-live').uncheck();
    await page.getByTestId('apply-repeat').click();
    d = await doc(page);
    expect(nodesOfType(d, 'path')).toHaveLength(7); // the big square + 6 in the ring
    expect(nodesOfType(d, 'group').find((g) => g.name === 'Radial Repeat')!.children).toHaveLength(6);
  });
});

test.describe('Live Repeat and Blend (VEC-24)', () => {
  const recolor = (id: string, rgb: [number, number, number]) =>
    `(e) => { const s = e.active(); const n = s.doc.nodes['${id}']; s.execute('c', (d) => ({ ...d, nodes: { ...d.nodes, [n.id]: { ...n, fills: [{ ...n.fills[0], paint: { type: 'solid', color: { r: ${rgb[0]}, g: ${rgb[1]}, b: ${rgb[2]}, a: 1 } } }], strokes: [], rev: n.rev + 1 } } })); }`;
  const rgb = async (page: Parameters<typeof sample>[0], x: number, y: number) => (await sample(page, x, y)).slice(0, 3);

  test('live grid repeat follows edits of the source and of its parameters, survives reload, then expands', async ({ page }) => {
    await freshApp(page);
    await newDocument(page, 600, 400, 'Live repeat');
    await tool(page, 'rect');
    await dragWorld(page, 20, 20, 60, 60);
    const src = nodesOfType(await doc(page), 'path')[0].id;
    await engineEval(page, recolor(src, [220, 30, 30]));
    await engineEval(page, `(e) => e.select(['${src}'])`);
    await command(page, 'object.repeat');
    await page.getByTestId('repeat-cols').fill('4');
    await page.getByTestId('repeat-rows').fill('1');
    await page.getByTestId('repeat-gapx').fill('20');
    await page.getByTestId('repeat-gapx').press('Tab');
    await expect(page.getByTestId('repeat-live')).toBeChecked();
    await page.getByTestId('apply-repeat').click();
    let d = await doc(page);
    expect(nodesOfType(d, 'path')).toHaveLength(1); // only the source is stored
    const g = nodesOfType(d, 'group').find((n) => n.name === 'Repeat')!;
    for (const x of [40, 100, 160, 220]) expect(await rgb(page, x, 40)).toEqual([220, 30, 30]);
    // edit the source: every copy follows
    await engineEval(page, recolor(src, [30, 30, 220]));
    for (const x of [40, 100, 160, 220]) expect(await rgb(page, x, 40)).toEqual([30, 30, 220]);
    // edit the parameters in the Properties panel
    await engineEval(page, `(e) => e.select(['${g.id}'])`);
    await expect(page.getByTestId('live-props')).toBeVisible();
    // double-clicking the original enters the group and selects it
    await tool(page, 'select');
    const o = await toScreen(page, 40, 40);
    await page.mouse.dblclick(o.x, o.y);
    expect(await engineEval<string[]>(page, `(e) => e.active().selection`)).toEqual([src]);
    await engineEval(page, `(e) => e.select(['${g.id}'])`);
    await page.getByTestId('live-cols').fill('2');
    await page.getByTestId('live-cols').press('Enter');
    expect(await rgb(page, 100, 40)).toEqual([30, 30, 220]);
    expect(await rgb(page, 160, 40)).toEqual([255, 255, 255]);
    // save → reload → reopen: still live
    await page.keyboard.press('Control+s');
    await expect(page.getByTestId('save-state')).toHaveText(/Saved|已保存/);
    await page.reload();
    await page.getByTestId('project-card').first().locator('.project-thumb').click();
    await expect(page.getByTestId('home')).toBeHidden();
    d = await doc(page);
    expect((d.nodes[g.id] as unknown as { live: unknown }).live).toEqual({ kind: 'repeatGrid', cols: 2, rows: 1, gapX: 20, gapY: 10 });
    expect(await rgb(page, 100, 40)).toEqual([30, 30, 220]);
    // expand: ordinary objects, same pixels
    await engineEval(page, `(e) => e.select(['${g.id}'])`);
    await page.getByTestId('live-expand').click();
    d = await doc(page);
    expect(nodesOfType(d, 'path')).toHaveLength(2);
    expect((d.nodes[g.id] as unknown as { live: unknown }).live).toBeNull();
    expect(await rgb(page, 100, 40)).toEqual([30, 30, 220]);
  });

  test('live blend: moving and recolouring an end path updates the steps', async ({ page }) => {
    await freshApp(page);
    await newDocument(page, 600, 400, 'Live blend');
    await tool(page, 'rect');
    await dragWorld(page, 20, 20, 60, 60);
    await dragWorld(page, 220, 20, 260, 60);
    const [a, b] = nodesOfType(await doc(page), 'path').map((n) => n.id);
    await engineEval(page, recolor(a, [200, 0, 0]));
    await engineEval(page, recolor(b, [0, 0, 200]));
    await engineEval(page, `(e) => e.select(['${a}', '${b}'])`);
    await command(page, 'object.blend');
    await page.getByTestId('blend-steps').fill('1');
    await page.getByTestId('blend-steps').press('Tab');
    await page.getByTestId('apply-blend').click();
    expect(nodesOfType(await doc(page), 'path')).toHaveLength(2);
    expect(await rgb(page, 140, 40)).toEqual([100, 0, 100]); // the single step, halfway in place and colour
    await engineEval(page, recolor(b, [0, 200, 0]));
    expect(await rgb(page, 140, 40)).toEqual([100, 100, 0]);
    // move the end square down 100: the step moves halfway
    await engineEval(page, `(e) => { const s = e.active(); const n = s.doc.nodes['${b}']; s.execute('m', (d) => ({ ...d, nodes: { ...d.nodes, [n.id]: { ...n, transform: [1, 0, 0, 1, 0, 100], rev: n.rev + 1 } } })); }`);
    expect(await rgb(page, 140, 40)).toEqual([255, 255, 255]);
    expect(await rgb(page, 140, 90)).toEqual([100, 100, 0]);
  });
});

test.describe('Live Paint (VEC-25)', () => {
  test('make a Live Paint group, paint regions with the bucket (K), Alt-click clears, the colour follows a moved path, reload', async ({ page }) => {
    await freshApp(page);
    await newDocument(page, 600, 400, 'Live paint');
    await tool(page, 'rect');
    await dragWorld(page, 40, 40, 160, 160);
    await dragWorld(page, 100, 100, 220, 220);
    const [a, b] = nodesOfType(await doc(page), 'path').map((n) => n.id);
    const recolor = (id: string, c: [number, number, number]) => engineEval(page, `(e) => { const s = e.active(); const n = s.doc.nodes['${id}']; s.execute('c', (d) => ({ ...d, nodes: { ...d.nodes, [n.id]: { ...n, fills: [{ ...n.fills[0], paint: { type: 'solid', color: { r: ${c[0]}, g: ${c[1]}, b: ${c[2]}, a: 1 } } }], strokes: [], rev: n.rev + 1 } } })); }`);
    await recolor(a, [200, 0, 0]);
    await recolor(b, [0, 0, 200]);
    await engineEval(page, `(e) => e.select(['${a}', '${b}'])`);
    await command(page, 'object.livePaint.make');
    const g = nodesOfType(await doc(page), 'group').find((n) => n.name === 'Live Paint')!.id;
    const rgb = async (x: number, y: number) => (await sample(page, x, y)).slice(0, 3);
    expect(await rgb(70, 70)).toEqual([200, 0, 0]);
    expect(await rgb(130, 130)).toEqual([0, 0, 200]); // overlap: front-most colour
    // bucket: current fill green, click the overlap
    await engineEval(page, `(e) => e.setColors({ fill: { r: 0, g: 160, b: 0, a: 1 } })`);
    await page.mouse.move(5, 5);
    await page.keyboard.press('k');
    expect(await engineEval<string>(page, `(e) => e.state.tool`)).toBe('livePaint');
    await clickWorld(page, 130, 130);
    expect(await rgb(130, 130)).toEqual([0, 160, 0]);
    expect(await rgb(70, 70)).toEqual([200, 0, 0]);
    expect(await rgb(190, 190)).toEqual([0, 0, 200]);
    // Alt-click clears A's own region (shows the artboard)
    await clickWorld(page, 70, 70, { modifiers: ['Alt'] });
    expect(await rgb(70, 70)).toEqual([255, 255, 255]);
    // move B right by 20: the green follows the (smaller) overlap
    await engineEval(page, `(e) => { const s = e.active(); const n = s.doc.nodes['${b}']; s.execute('m', (d) => ({ ...d, nodes: { ...d.nodes, [n.id]: { ...n, transform: [1, 0, 0, 1, 20, 0], rev: n.rev + 1 } } })); }`);
    expect(await rgb(140, 130)).toEqual([0, 160, 0]);
    // the panel reports painted regions
    await engineEval(page, `(e) => e.select(['${g}'])`);
    await expect(page.getByTestId('live-paint-count')).toContainText(/2/);
    // save → reload → same colours, still live
    await page.keyboard.press('Control+s');
    await expect(page.getByTestId('save-state')).toHaveText(/Saved|已保存/);
    await page.reload();
    await page.getByTestId('project-card').first().locator('.project-thumb').click();
    await expect(page.getByTestId('home')).toBeHidden();
    expect(((await doc(page)).nodes[g] as unknown as { live: { kind: string } }).live.kind).toBe('livePaint');
    expect(await rgb(140, 130)).toEqual([0, 160, 0]);
    expect(await rgb(70, 70)).toEqual([255, 255, 255]);
  });
});

test.describe('Raster and type', () => {
  test('rasterize turns a text object into a pixel layer that looks the same', async ({ page }) => {
    await freshApp(page);
    await newDocument(page, 300, 120, 'Rasterize');
    await tool(page, 'type');
    await clickWorld(page, 20, 80);
    await page.keyboard.type('Pixel');
    await page.keyboard.press('Escape');
    const before = await Promise.all([[30, 70], [60, 65], [90, 75], [140, 70]].map(([x, y]) => sample(page, x, y)));
    const t = nodesOfType(await doc(page), 'text')[0];
    await engineEval(page, `(e) => e.select(['${t.id}'])`);
    await command(page, 'layer.rasterize');
    const d = await doc(page);
    expect(nodesOfType(d, 'text')).toHaveLength(0);
    expect(nodesOfType(d, 'raster')).toHaveLength(1);
    const after = await Promise.all([[30, 70], [60, 65], [90, 75], [140, 70]].map(([x, y]) => sample(page, x, y)));
    for (let i = 0; i < before.length; i++) for (let c = 0; c < 3; c++) expect(Math.abs(after[i][c] - before[i][c])).toBeLessThanOrEqual(2);
  });

  test('importing a font embeds it in the document; text uses it before and after save/reload', async ({ page }) => {
    await freshApp(page);
    await newDocument(page, 300, 150, 'Fonts');
    await page.getByTestId('file-font').setInputFiles({ name: 'FormativeTestSquare.otf', mimeType: 'font/otf', buffer: squareFont() });
    await expect.poll(async () => Object.values((await engineEval<{ assets: Record<string, { kind: string; fontFamily?: string }> }>(page, `(e) => e.active().doc`)).assets).some((a) => a.kind === 'font' && a.fontFamily === 'FormativeTestSquare')).toBe(true);
    await tool(page, 'type');
    await clickWorld(page, 20, 110);
    await page.keyboard.type('A');
    await page.keyboard.press('Escape');
    const t = nodesOfType(await doc(page), 'text')[0];
    await engineEval(page, `(e) => { const s = e.active(); const n = s.doc.nodes['${t.id}']; s.execute('font', (d) => ({ ...d, nodes: { ...d.nodes, [n.id]: { ...n, runs: n.runs.map((r) => ({ ...r, style: { ...r.style, fontFamily: 'FormativeTestSquare', fontSize: 100, color: { r: 0, g: 0, b: 0, a: 1 } } })) } } })); }`);
    await page.waitForTimeout(200);
    // The test font's 'A' is a solid 60×70 px square at this size; a fallback
    // font's 'A' covers far less of its box. Count fully black samples.
    const blackSamples = () => page.evaluate(() => {
      const f = (window as unknown as { __formative: { sample(x: number, y: number): number[] } }).__formative;
      let n = 0;
      for (let y = 0; y < 150; y += 2) for (let x = 0; x < 300; x += 2) if (f.sample(x, y)[0] < 10) n++;
      return n;
    });
    if (process.env.EXT_DEBUG_DIR) {
      await page.screenshot({ path: `${process.env.EXT_DEBUG_DIR}/font.png` });
      console.log(JSON.stringify(await engineEval(page, `(e) => e.active().doc.nodes['${t.id}'].runs`)), JSON.stringify(await page.evaluate(() => [...document.fonts].map((f) => `${f.family} ${f.status}`))));
    }
    const before = await blackSamples();
    // ≈ (60/2) × (70/2) = 1050 samples for the square glyph
    expect(before).toBeGreaterThan(900);
    expect(before).toBeLessThan(1200);
    await page.keyboard.press('Control+s');
    await expect(page.getByTestId('save-state')).toHaveText(/Saved|已保存/);
    await page.reload();
    await page.getByTestId('project-card').first().locator('.project-thumb').click();
    await expect(page.getByTestId('home')).toBeHidden();
    await page.waitForTimeout(300);
    const d = await engineEval<{ assets: Record<string, { kind: string; fontFamily?: string }> }>(page, `(e) => e.active().doc`);
    expect(Object.values(d.assets).filter((a) => a.kind === 'font').map((a) => a.fontFamily)).toEqual(['FormativeTestSquare']);
    await expect.poll(blackSamples).toBe(before);
  });
});

test.describe('Distort / Perspective (RAS-18)', () => {
  test('drag a corner, Esc resets, perspective mode is symmetric, Enter applies as one undo step', async ({ page }) => {
    await freshApp(page);
    await newDocument(page, 400, 300, 'Distort');
    await command(page, 'layer.newPixel');
    await command(page, 'select.allPixels');
    await page.evaluate(() => (window as unknown as { __formative: { engine: { setColors(c: unknown): void } } }).__formative.engine.setColors({ fill: { r: 200, g: 30, b: 30, a: 1 } }));
    await command(page, 'edit.fillPixels');
    await command(page, 'select.deselect');
    const layer = nodesOfType(await doc(page), 'raster')[0];
    await command(page, 'image.distort');
    expect(await engineEval<string>(page, `(e) => e.state.tool`)).toBe('distort');
    // drag the top-right corner (400, 0) inwards; Esc resets without changing the document
    const rev = (await doc(page)).rev;
    await dragWorld(page, 400, 0, 300, 60, 6);
    await page.keyboard.press('Escape');
    expect((await doc(page)).rev).toBe(rev);
    // perspective: moving TR left by 100 moves TL right by 100 (keystone)
    await page.getByTestId('opt-distort-mode').selectOption('perspective');
    await dragWorld(page, 400, 0, 300, 0, 6);
    await page.keyboard.press('Enter');
    const d = await doc(page);
    const n = d.nodes[layer.id] as unknown as { width: number; height: number; transform: number[] };
    expect(n.width).toBe(400);
    expect(n.height).toBe(300);
    // top edge now spans x 100..300: outside it at the top is transparent → white artboard, centre still red
    expect((await sample(page, 50, 5)).slice(0, 3)).toEqual([255, 255, 255]);
    expect((await sample(page, 200, 5)).slice(0, 3)).toEqual([200, 30, 30]);
    expect((await sample(page, 10, 295)).slice(0, 3)).toEqual([200, 30, 30]);
    const labels = await engineEval<string[]>(page, `(e) => e.active().history.entries().past.map((x) => x.label)`);
    expect(labels.at(-1)).toBe('history.distort');
    await page.keyboard.press('Control+z');
    expect((await sample(page, 50, 5)).slice(0, 3)).toEqual([200, 30, 30]);
  });
});

test.describe('Mesh Warp (FLT-06)', () => {
  test('dragging the centre grid point bends the layer; Enter applies; undo restores', async ({ page }) => {
    await freshApp(page);
    await newDocument(page, 300, 300, 'Warp');
    await command(page, 'layer.newPixel');
    // a vertical black bar at x 140..160 on a transparent layer
    await engineEval(page, `(e) => e.setTool('marqueeRect')`);
    await dragWorld(page, 140, 0, 160, 300);
    await page.evaluate(() => (window as unknown as { __formative: { engine: { setColors(c: unknown): void } } }).__formative.engine.setColors({ fill: { r: 0, g: 0, b: 0, a: 1 } }));
    await command(page, 'edit.fillPixels');
    await command(page, 'select.deselect');
    await command(page, 'image.warp');
    await page.getByTestId('opt-warp-grid').selectOption('2');
    expect(await engineEval<string>(page, `(e) => e.state.tool`)).toBe('warp');
    await dragWorld(page, 150, 150, 210, 150, 6);
    await page.keyboard.press('Enter');
    // the bar bends right at mid-height and stays at the top and bottom edges
    expect((await sample(page, 210, 150)).slice(0, 3)).toEqual([0, 0, 0]);
    expect((await sample(page, 150, 150)).slice(0, 3)).toEqual([255, 255, 255]);
    expect((await sample(page, 150, 2)).slice(0, 3)).toEqual([0, 0, 0]);
    expect((await sample(page, 150, 297)).slice(0, 3)).toEqual([0, 0, 0]);
    await page.keyboard.press('Control+z');
    expect((await sample(page, 150, 150)).slice(0, 3)).toEqual([0, 0, 0]);
  });
});

test.describe('Quick Selection (RAS-14, colour-based)', () => {
  test('painting grows the selection over similar colours only; Alt subtracts; one undo step per stroke', async ({ page }) => {
    await freshApp(page);
    await newDocument(page, 300, 200, 'Quick');
    await command(page, 'layer.newPixel');
    const fill = async (x: number, w: number, c: { r: number; g: number; b: number }) => {
      await engineEval(page, `(e) => { const s = e.active(); e.setTool('marqueeRect'); }`);
      await dragWorld(page, x, 0, x + w, 200);
      await page.evaluate((col) => (window as unknown as { __formative: { engine: { setColors(c: unknown): void } } }).__formative.engine.setColors({ fill: { ...col, a: 1 } }), c);
      await command(page, 'edit.fillPixels');
      await command(page, 'select.deselect');
    };
    await fill(0, 150, { r: 210, g: 40, b: 40 });
    await fill(150, 150, { r: 40, g: 70, b: 210 });
    await page.getByTestId('tool-vectorWand').click({ button: 'right' });
    await page.getByTestId('tool-quickSelect').click();
    await engineEval(page, `(e) => e.setOptions((o) => ({ quick: { ...o.quick, size: 20 } }))`);
    const selAt = (x: number, y: number) => engineEval<number>(page, `(e) => { const m = e.active().rasterSelection; return m ? m.sample(${x}, ${y}) : 0; }`);
    const past = await engineEval<number>(page, `(e) => e.active().history.entries().past.length`);
    await dragWorld(page, 40, 100, 100, 100, 6);
    expect(await selAt(70, 100)).toBe(255);
    expect(await selAt(10, 10)).toBe(255); // grew beyond the brush through the same red
    expect(await selAt(200, 100)).toBe(0); // never into the blue
    expect(await engineEval<number>(page, `(e) => e.active().history.entries().past.length`)).toBe(past + 1);
    // Alt-drag subtracts around (70,100)
    await dragWorld(page, 60, 100, 80, 100, 3, { modifiers: ['Alt'] });
    expect(await selAt(70, 100)).toBe(0);
  });
});

test.describe('Panels (UI-04) and Liquify (RAS-07)', () => {
  test('panels collapse and expand, the dock resizes, both survive a reload, and Reset Panels restores them', async ({ page }) => {
    await freshApp(page);
    await newDocument(page, 300, 200, 'Panels');
    const dock = page.getByTestId('dock');
    const panel = page.getByTestId('panel-effects');
    const toggle = panel.locator('.panel-toggle');
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    // keyboard works too
    await toggle.focus();
    await page.keyboard.press('Enter');
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await toggle.click();
    const w0 = (await dock.boundingBox())!.width;
    const handle = page.locator('.dock-resize');
    const hb = (await handle.boundingBox())!;
    await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
    await page.mouse.down();
    await page.mouse.move(hb.x + hb.width / 2 - 80, hb.y + hb.height / 2, { steps: 5 });
    await page.mouse.up();
    const w1 = (await dock.boundingBox())!.width;
    expect(w1).toBeGreaterThan(w0 + 60);
    await page.waitForTimeout(400); // preferences are written after a short debounce
    await page.reload();
    await page.getByTestId('home-new').click();
    await page.getByTestId('create-document').click();
    await expect(page.getByTestId('panel-effects').locator('.panel-toggle')).toHaveAttribute('aria-expanded', 'false');
    expect(Math.round((await page.getByTestId('dock').boundingBox())!.width)).toBe(Math.round(w1));
    await command(page, 'window.resetPanels');
    await expect(page.getByTestId('panel-effects').locator('.panel-toggle')).toHaveAttribute('aria-expanded', 'true');
    // the default width: the owner's design has a 265 px dock
    expect(Math.round((await page.getByTestId('dock').boundingBox())!.width)).toBe(265);
  });

  test('liquify pushes pixels along the stroke; the stroke is one undo step', async ({ page }) => {
    await freshApp(page);
    await newDocument(page, 300, 300, 'Liquify');
    await command(page, 'layer.newPixel');
    await engineEval(page, `(e) => e.setTool('marqueeRect')`);
    await dragWorld(page, 140, 0, 160, 300);
    await page.evaluate(() => (window as unknown as { __formative: { engine: { setColors(c: unknown): void } } }).__formative.engine.setColors({ fill: { r: 0, g: 0, b: 0, a: 1 } }));
    await command(page, 'edit.fillPixels');
    await command(page, 'select.deselect');
    await engineEval(page, `(e) => { e.setTool('liquify'); e.setOptions((o) => ({ liquify: { ...o.liquify, size: 80, pressure: 1, mode: 'push' } })); }`);
    const past = await engineEval<number>(page, `(e) => e.active().history.entries().past.length`);
    await dragWorld(page, 150, 150, 200, 150, 10);
    expect(await engineEval<number>(page, `(e) => e.active().history.entries().past.length`)).toBe(past + 1);
    // the bar was pushed right at the stroke, and is untouched far from it
    // (measured: the bar now sits at about x 180–190 on the stroke's row)
    expect((await sample(page, 184, 150)).slice(0, 3)).toEqual([0, 0, 0]);
    expect((await sample(page, 150, 150)).slice(0, 3)).toEqual([255, 255, 255]);
    expect((await sample(page, 150, 10)).slice(0, 3)).toEqual([0, 0, 0]);
    expect((await sample(page, 175, 10)).slice(0, 3)).toEqual([255, 255, 255]);
    await page.keyboard.press('Control+z');
    expect((await sample(page, 184, 150)).slice(0, 3)).toEqual([255, 255, 255]);
    expect((await sample(page, 150, 150)).slice(0, 3)).toEqual([0, 0, 0]);
  });
});

test.describe('Symbols (VEC-23)', () => {
  test('create a symbol (F8), place another instance, redefine updates both, break link, save and reopen', async ({ page }) => {
    await freshApp(page);
    await newDocument(page, 400, 300, 'Symbols');
    await tool(page, 'rect');
    await dragWorld(page, 20, 20, 80, 80);
    await engineEval(page, `(e) => { const s = e.active(); const id = s.doc.nodes[s.doc.rootId].children[0]; s.execute('c', (d) => ({ ...d, nodes: { ...d.nodes, [id]: { ...d.nodes[id], fills: [{ ...d.nodes[id].fills[0], paint: { type: 'solid', color: { r: 220, g: 30, b: 30, a: 1 } } }], strokes: [] } } })); e.select([id]); }`);
    await page.mouse.move(5, 5);
    await page.keyboard.press('F8');
    let d = await doc(page);
    expect(nodesOfType(d, 'symbol')).toHaveLength(1);
    expect(nodesOfType(d, 'path')).toHaveLength(0);
    // the Symbols panel lists it; place a second instance (artboard centre)
    await engineEval(page, `(e) => e.store.set((s) => ({ panels: { ...s.panels, symbols: { collapsed: false, visible: true } } }))`);
    await page.getByTestId('symbol-place-0').click();
    d = await doc(page);
    expect(nodesOfType(d, 'symbol')).toHaveLength(2);
    expect((await sample(page, 50, 50)).slice(0, 3)).toEqual([220, 30, 30]);
    expect((await sample(page, 200, 150)).slice(0, 3)).toEqual([220, 30, 30]);
    // redefine from a new blue ellipse: both instances change
    await engineEval(page, `(e) => e.select([])`);
    await tool(page, 'ellipse');
    await dragWorld(page, 300, 220, 360, 280);
    await engineEval(page, `(e) => { const s = e.active(); const id = Object.values(s.doc.nodes).find((n) => n.type === 'path').id; s.execute('c', (d) => ({ ...d, nodes: { ...d.nodes, [id]: { ...d.nodes[id], fills: [{ ...d.nodes[id].fills[0], paint: { type: 'solid', color: { r: 30, g: 30, b: 220, a: 1 } } }], strokes: [] } } })); e.select([id]); }`);
    await page.getByTestId('symbol-redefine-0').click();
    d = await doc(page);
    expect(nodesOfType(d, 'symbol')).toHaveLength(3);
    expect((await sample(page, 50, 50)).slice(0, 3)).toEqual([30, 30, 220]);
    expect((await sample(page, 200, 150)).slice(0, 3)).toEqual([30, 30, 220]);
    // break the link of the first instance
    const first = nodesOfType(d, 'symbol')[0].id;
    await engineEval(page, `(e) => e.select(['${first}'])`);
    await page.getByTestId('symbol-break').click();
    d = await doc(page);
    expect(nodesOfType(d, 'symbol')).toHaveLength(2);
    expect((await sample(page, 50, 50)).slice(0, 3)).toEqual([30, 30, 220]);
    // save → reload → the symbol, its instances and the broken-out copy are all back
    const before = await doc(page);
    await page.keyboard.press('Control+s');
    await expect(page.getByTestId('save-state')).toHaveText(/Saved|已保存/);
    await page.reload();
    await page.getByTestId('project-card').first().locator('.project-thumb').click();
    await expect(page.getByTestId('home')).toBeHidden();
    const after = await doc(page);
    expect(after.nodes).toEqual(before.nodes);
    expect(await engineEval<number>(page, `(e) => Object.keys(e.active().doc.symbols).length`)).toBe(1);
    expect((await sample(page, 200, 150)).slice(0, 3)).toEqual([30, 30, 220]);
  });
});

test.describe('Storage and projects', () => {
  test('a full disk (QuotaExceededError) is reported, offers a download and keeps the previous version', async ({ page }) => {
    await page.addInitScript(() => {
      const orig = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (this: IDBObjectStore, ...args: Parameters<typeof orig>) {
        if ((window as unknown as { __failQuota?: boolean }).__failQuota) throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
        return orig.apply(this, args);
      };
    });
    await freshApp(page);
    await newDocument(page, 300, 200, 'Quota');
    await tool(page, 'rect');
    await dragWorld(page, 20, 20, 100, 100);
    await page.keyboard.press('Control+s');
    await expect(page.getByTestId('save-state')).toHaveText(/Saved|已保存/);
    // a second change that cannot be stored
    await dragWorld(page, 150, 50, 250, 150);
    await page.evaluate(() => ((window as unknown as { __failQuota?: boolean }).__failQuota = true));
    await page.keyboard.press('Control+s');
    await expect(page.locator('[data-testid^="toast-"]').filter({ hasText: /storage|儲存空間|quota|空間/i }).first()).toBeVisible();
    await expect(page.getByTestId('save-state')).not.toHaveText(/^(Saved|已保存)$/);
    // the offered download contains the current (unsaved) work
    const dl = page.waitForEvent('download');
    await page.locator('[data-testid^="toast-"] button').filter({ hasText: /download|下載/i }).first().click();
    const file = await dl;
    expect(file.suggestedFilename()).toMatch(/\.formative$/);
    // the previously saved version is intact
    await page.evaluate(() => ((window as unknown as { __failQuota?: boolean }).__failQuota = false));
    await page.reload();
    await page.getByTestId('project-card').first().locator('.project-thumb').click();
    await expect(page.getByTestId('home')).toBeHidden();
    expect(nodesOfType(await doc(page), 'path')).toHaveLength(1);
  });

  test('project list: rename, duplicate, download, delete', async ({ page }) => {
    await freshApp(page);
    await newDocument(page, 200, 200, 'Original');
    await page.keyboard.press('Control+s');
    await expect(page.getByTestId('save-state')).toHaveText(/Saved|已保存/);
    await page.reload();
    const card = () => page.getByTestId('project-card');
    await expect(card()).toHaveCount(1);
    await card().first().getByRole('button', { name: /Rename|重新命名/ }).click();
    const input = page.locator('.dialog input[type="text"], .dialog input:not([type])').first();
    await input.fill('Renamed');
    await input.press('Enter');
    await expect(card().first()).toContainText('Renamed');
    await card().first().getByRole('button', { name: /Duplicate|複製/ }).click();
    await expect(card()).toHaveCount(2);
    const dl = page.waitForEvent('download');
    await card().first().getByRole('button', { name: /Download|下載/ }).click();
    expect((await dl).suggestedFilename()).toMatch(/\.formative$/);
    await card().first().getByRole('button', { name: /Delete|刪除/ }).click();
    await page.locator('.dialog button.danger, .dialog .btn.danger').first().click();
    await expect(card()).toHaveCount(1);
  });

  test('export as .formative and open the file again gives the same document', async ({ page }) => {
    await freshApp(page);
    await page.getByTestId('home-template-logo').click();
    await expect(page.getByTestId('home')).toBeHidden();
    const before = await doc(page);
    await page.keyboard.press('Control+Shift+e');
    await page.getByTestId('export-format').selectOption('formative');
    const dl = page.waitForEvent('download');
    await page.getByTestId('do-export').click();
    const file = await dl;
    expect(file.suggestedFilename()).toMatch(/\.formative$/);
    const bytes = Buffer.concat(await (await file.createReadStream())!.toArray());
    await page.getByTestId('file-open').setInputFiles({ name: 'logo.formative', mimeType: 'application/octet-stream', buffer: bytes });
    await expect(page.getByTestId('doc-tab')).toHaveCount(2);
    const after = await doc(page);
    expect(Object.keys(after.nodes).length).toBe(Object.keys(before.nodes).length);
    for (const [id, n] of Object.entries(before.nodes)) expect(after.nodes[id]).toEqual(n);
  });
});

test.describe('Workspace chrome', () => {
  test('nested tools open from the toolbar (right-click) and tooltips show name, shortcut and description', async ({ page }) => {
    await freshApp(page);
    await newDocument(page, 200, 200, 'Tools');
    await page.getByTestId('tool-rect').click({ button: 'right' });
    await expect(page.locator('.tool-flyout [role="menuitem"]')).toHaveCount(5);
    await page.getByTestId('tool-star').click();
    expect(await engineEval<string>(page, `(e) => e.state.tool`)).toBe('star');
    await expect(page.getByTestId('tool-star')).toHaveAttribute('title', /\n/);
    // keyboard shortcut selects the brush
    await page.mouse.move(5, 5);
    await page.keyboard.press('b');
    expect(await engineEval<string>(page, `(e) => e.state.tool`)).toBe('brush');
  });

  test('workspaces change the visible tools/panels but never the document', async ({ page }) => {
    await freshApp(page);
    await page.getByTestId('home-template-hybrid').click();
    await expect(page.getByTestId('home')).toBeHidden();
    const before = await doc(page);
    const toolsIn = async (w: string) => {
      await page.getByTestId('workspace-select').selectOption(w);
      return page.locator('[data-testid="toolbar"] .tool').evaluateAll((els) => els.map((el) => el.getAttribute('data-testid')));
    };
    // which tools are shown differs (not only how many: two workspaces can have the same number of slots)
    const vector = await toolsIn('vector');
    const photo = await toolsIn('photo');
    expect(vector.length).toBeGreaterThan(0);
    expect(photo.length).toBeGreaterThan(0);
    expect(vector).toContain('tool-pen');
    expect(vector).not.toContain('tool-brush');
    expect(photo).toContain('tool-brush');
    expect(vector).not.toEqual(photo);
    await toolsIn('essentials');
    expect(await doc(page)).toEqual(before);
  });

  test('rulers create guides by dragging; Alt+wheel rotates the view; guides are saved', async ({ page }) => {
    await freshApp(page);
    await newDocument(page, 400, 300, 'Rulers');
    // rulers start hidden (View ▸ Rulers shows them)
    await command(page, 'view.rulers');
    const ruler = page.locator('.ruler-x');
    await expect(ruler).toBeVisible();
    const rb = (await ruler.boundingBox())!;
    const target = await toScreen(page, 200, 120);
    await page.mouse.move(rb.x + rb.width / 2, rb.y + rb.height / 2);
    await page.mouse.down();
    await page.mouse.move(target.x, target.y, { steps: 5 });
    await page.mouse.up();
    const guides = await engineEval<Array<{ axis: string; position: number }>>(page, `(e) => e.active().doc.guides`);
    expect(guides).toHaveLength(1);
    expect(guides[0].axis).toBe('y');
    expect(Math.abs(guides[0].position - 120)).toBeLessThan(1.5);
    const vp = page.getByTestId('viewport');
    const vb = (await vp.boundingBox())!;
    await page.mouse.move(vb.x + vb.width / 2, vb.y + vb.height / 2);
    await page.keyboard.down('Alt');
    await page.mouse.wheel(0, 200);
    await page.keyboard.up('Alt');
    expect(Math.abs(await engineEval<number>(page, `(e) => e.active().viewport.rotation`))).toBeGreaterThan(0.1);
  });

  test('context menu offers commands for the object type under the cursor', async ({ page }) => {
    await freshApp(page);
    await newDocument(page, 400, 300, 'Context');
    await tool(page, 'type');
    await clickWorld(page, 40, 100);
    await page.keyboard.type('Menu');
    await page.keyboard.press('Escape');
    await tool(page, 'select');
    const p = await toScreen(page, 60, 90);
    await page.mouse.click(p.x, p.y);
    await page.mouse.click(p.x, p.y, { button: 'right' });
    const menu = page.getByTestId('context-menu');
    await expect(menu).toBeVisible();
    await expect(menu.getByTestId('ctx-type.outlines')).toBeVisible();
    await expect(menu.getByTestId('ctx-layer.rasterize')).toBeVisible();
    await page.keyboard.press('Escape');
    // empty canvas: a different set
    const q = await toScreen(page, 350, 250);
    await page.mouse.click(q.x, q.y);
    await page.mouse.click(q.x, q.y, { button: 'right' });
    await expect(page.getByTestId('context-menu').getByTestId('ctx-layer.newPixel')).toBeVisible();
    await expect(page.getByTestId('context-menu').getByTestId('ctx-type.outlines')).toHaveCount(0);
  });
});

test.describe('Phone layout', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  test('no horizontal overflow; projects, new document, canvas and drawing work', async ({ page, browserName }) => {
    test.skip(browserName === 'firefox', 'Firefox does not support isMobile emulation');
    await freshApp(page);
    const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(await overflow()).toBeLessThanOrEqual(0);
    await newDocument(page, 300, 300, 'Phone');
    expect(await overflow()).toBeLessThanOrEqual(0);
    await expect(page.getByTestId('viewport')).toBeVisible();
    const vb = (await page.getByTestId('viewport').boundingBox())!;
    expect(vb.width).toBeGreaterThan(200);
    expect(vb.height).toBeGreaterThan(200);
    await tool(page, 'rect');
    const a = await toScreen(page, 60, 60), b = await toScreen(page, 200, 200);
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    await page.mouse.move(b.x, b.y, { steps: 5 });
    await page.mouse.up();
    expect(nodesOfType(await doc(page), 'path')).toHaveLength(1);
  });
});
