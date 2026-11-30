import { test, expect, type Page } from '@playwright/test';
import { freshApp, newDocument, tool, command, clickWorld, dragWorld, doc, nodesOfType, engineEval, makePng } from './helpers';
import { diffStats, parsePng } from '../helpers/images';

/**
 * §77 final integration document: one hybrid document with two artboards,
 * vectors, a complex Bézier path, a boolean result, several text objects in
 * Traditional Chinese with different weights, a placed image with a pixel
 * mask, a vector mask, opacity, a blend mode, an adjustment layer, a live
 * filter effect and nested groups — then the 16 steps of §77 in order.
 */
async function exportBytes(page: Page, format: 'png' | 'svg'): Promise<Buffer> {
  await page.keyboard.press('Control+Shift+e');
  await page.getByTestId('export-format').selectOption(format);
  const dl = page.waitForEvent('download');
  await page.getByTestId('do-export').click();
  return Buffer.concat(await (await (await dl).createReadStream())!.toArray());
}
const select = (page: Page, ids: string[]) => engineEval(page, `(e) => e.select(${JSON.stringify(ids)})`);
const patch = (page: Page, id: string, json: string) => engineEval(page, `(e) => { const s = e.active(); s.execute('test', (d) => ({ ...d, nodes: { ...d.nodes, '${id}': { ...d.nodes['${id}'], ...${json} } } })); }`);

test('§77 final integration document survives the full edit → save → reload → export cycle', async ({ page }) => {
  test.setTimeout(180_000);
  await freshApp(page);
  await newDocument(page, 600, 400, '最終整合');

  // ── build the document ─────────────────────────────────────────────────
  await command(page, 'object.artboard.new');
  expect((await doc(page)).artboards.length).toBe(2);
  await engineEval(page, `(e) => { const s = e.active(); s.artboardId = s.doc.artboards[0].id; e.fitToScreen(); }`);

  // boolean: rectangle ∪ ellipse
  await tool(page, 'rect');
  await dragWorld(page, 30, 30, 170, 150);
  await tool(page, 'ellipse');
  await dragWorld(page, 110, 70, 250, 190);
  await command(page, 'select.allObjects');
  await command(page, 'object.pathfinder.union');
  const boolId = nodesOfType(await doc(page), 'path')[0].id;
  // complex Bézier path with the pen (curves via drags)
  await engineEval(page, `(e) => e.select([])`);
  await tool(page, 'pen');
  await clickWorld(page, 300, 60);
  await dragWorld(page, 380, 40, 420, 90, 4);
  await dragWorld(page, 450, 160, 420, 200, 4);
  await dragWorld(page, 330, 190, 300, 150, 4);
  await clickWorld(page, 300, 60);
  await page.keyboard.press('Escape');
  const penId = nodesOfType(await doc(page), 'path').find((p) => p.id !== boolId)!.id;
  expect((await doc(page)).nodes[penId].geometry!.subpaths[0].points.length).toBeGreaterThanOrEqual(4);

  // texts: Traditional Chinese, two weights
  await tool(page, 'type');
  await clickWorld(page, 30, 260);
  await page.keyboard.type('繁體中文標題');
  await page.keyboard.press('Escape');
  await tool(page, 'type');
  await clickWorld(page, 30, 330);
  await page.keyboard.type('Bold 粗體');
  await page.keyboard.press('Escape');
  const [titleId, boldId] = nodesOfType(await doc(page), 'text').map((t) => t.id);
  await engineEval(page, `(e) => { const s = e.active(); const n = s.doc.nodes['${boldId}']; s.execute('w', (d) => ({ ...d, nodes: { ...d.nodes, [n.id]: { ...n, runs: n.runs.map((r) => ({ ...r, style: { ...r.style, fontWeight: 700, color: { r: 20, g: 20, b: 20, a: 1 } } })) } } })); }`);
  await engineEval(page, `(e) => { const s = e.active(); const n = s.doc.nodes['${titleId}']; s.execute('c', (d) => ({ ...d, nodes: { ...d.nodes, [n.id]: { ...n, runs: n.runs.map((r) => ({ ...r, style: { ...r.style, color: { r: 30, g: 30, b: 120, a: 1 } } })) } } })); }`);

  // placed photo with a pixel mask (from an elliptical selection)
  await engineEval(page, `(e) => e.select([])`);
  await page.getByTestId('file-place').setInputFiles({ name: 'photo.png', mimeType: 'image/png', buffer: await makePng(page, 200, 140, [40, 130, 90]) });
  await expect.poll(async () => nodesOfType(await doc(page), 'image').length).toBe(1);
  const imgId = nodesOfType(await doc(page), 'image')[0].id;
  await patch(page, imgId, `{ transform: [1, 0, 0, 1, 360, 230] }`);
  await select(page, [imgId]);
  await tool(page, 'marqueeEllipse');
  await dragWorld(page, 370, 240, 550, 360);
  await command(page, 'layer.mask.selection');
  await command(page, 'select.deselect');
  expect((await doc(page)).nodes[imgId].mask).toBeTruthy();

  // vector mask: a star clipping the boolean shape's copy
  await select(page, [boolId]);
  await command(page, 'edit.duplicate');
  const dupId = nodesOfType(await doc(page), 'path').find((p) => p.id !== boolId && p.id !== penId)!.id;
  await engineEval(page, `(e) => e.select([])`);
  await tool(page, 'star');
  await dragWorld(page, 60, 60, 160, 160);
  const starId = nodesOfType(await doc(page), 'path').find((p) => ![boolId, penId, dupId].includes(p.id))!.id;
  await select(page, [dupId, starId]);
  await command(page, 'object.clipPath');
  const clipped = Object.values((await doc(page)).nodes).find((n) => (n as unknown as { vectorMask: unknown }).vectorMask);
  expect(clipped).toBeTruthy();

  // opacity, blend mode, live filter effect, adjustment layer
  await patch(page, boldId, `{ opacity: 0.7 }`);
  await select(page, [penId]);
  await page.getByTestId('layer-blend').selectOption('multiply');
  await select(page, [boolId]);
  await command(page, 'effect.gaussianBlur');
  await command(page, 'layer.adjustment.hueSaturation');
  // nested groups: (pen + title) inside (… + bold)
  await select(page, [penId, titleId]);
  await page.keyboard.press('Control+g');
  const innerId = nodesOfType(await doc(page), 'group').find((g) => g.children?.includes(penId))!.id;
  await select(page, [innerId, boldId]);
  await page.keyboard.press('Control+g');
  let d = await doc(page);
  const outer = nodesOfType(d, 'group').find((g) => g.children?.includes(innerId))!;
  expect(outer.children).toContain(boldId);

  // inventory check
  d = await doc(page);
  const types = Object.values(d.nodes).map((n) => n.type);
  expect(types.filter((t) => t === 'text')).toHaveLength(2);
  expect(types.filter((t) => t === 'image')).toHaveLength(1);
  expect(types.filter((t) => t === 'adjustment')).toHaveLength(1);
  expect(nodesOfType(d, 'group').length).toBeGreaterThanOrEqual(3); // root + inner + outer (+ clip group)

  // ── the 16 steps ───────────────────────────────────────────────────────
  // 1. move an object
  await tool(page, 'select');
  const t0 = (await doc(page)).nodes[imgId].transform.slice();
  await select(page, [imgId]);
  await page.keyboard.press('Shift+ArrowRight');
  expect((await doc(page)).nodes[imgId].transform[4]).toBeCloseTo(t0[4] + 10);
  // 2. edit an anchor (direct selection)
  await engineEval(page, `(e) => e.select([])`);
  const penPts = (await doc(page)).nodes[penId].geometry!.subpaths[0].points;
  await tool(page, 'direct');
  await dragWorld(page, penPts[0].x, penPts[0].y, penPts[0].x - 15, penPts[0].y + 5, 4);
  expect((await doc(page)).nodes[penId].geometry!.subpaths[0].points[0].x).toBeLessThan(penPts[0].x - 10);
  // 3. modify text
  await engineEval(page, `(e) => { const s = e.active(); const n = s.doc.nodes['${titleId}']; s.execute('edit text', (d) => ({ ...d, nodes: { ...d.nodes, [n.id]: { ...n, runs: [{ ...n.runs[0], text: '繁體中文標題・已修改' }] } } })); }`);
  // 4. modify the mask
  await select(page, [imgId]);
  await command(page, 'layer.mask.invert');
  expect((await doc(page)).nodes[imgId].mask).toMatchObject({ inverted: true });
  // 5. adjust the filter (effect parameter, non-destructive)
  await select(page, [boolId]);
  await page.getByTestId('fx-radius').first().fill('6');
  await page.getByTestId('fx-radius').first().press('Enter');
  expect(((await doc(page)).nodes[boolId] as unknown as { effects: Array<{ radius: number }> }).effects[0].radius).toBe(6);
  // 6. reorder layers
  const rootId = (await doc(page)).rootId;
  const before = (await doc(page)).nodes[rootId].children!.slice();
  await select(page, [imgId]);
  await command(page, 'object.back');
  const after = (await doc(page)).nodes[rootId].children!;
  expect(after[0]).toBe(imgId);
  expect(after).not.toEqual(before);
  // 7. undo / 8. redo
  await page.keyboard.press('Control+z');
  expect((await doc(page)).nodes[rootId].children).toEqual(before);
  await page.keyboard.press('Control+Shift+z');
  expect((await doc(page)).nodes[rootId].children).toEqual(after);

  const pngBefore = parsePng(await exportBytes(page, 'png'));
  const docBefore = await doc(page);
  // 9. save / 10. refresh / 11. reload
  await page.keyboard.press('Control+s');
  await expect(page.getByTestId('save-state')).toHaveText(/Saved|已保存/);
  await page.reload();
  await page.getByTestId('project-card').first().locator('.project-thumb').click();
  await expect(page.getByTestId('home')).toBeHidden();
  await page.waitForTimeout(500);
  // 12. verify data
  const docAfter = await doc(page);
  expect(Object.keys(docAfter.nodes).sort()).toEqual(Object.keys(docBefore.nodes).sort());
  for (const [id, n] of Object.entries(docBefore.nodes)) expect(docAfter.nodes[id], id).toEqual(n);
  expect(docAfter.artboards).toEqual(docBefore.artboards);
  expect(docAfter.nodes[titleId].runs![0].text).toBe('繁體中文標題・已修改');
  // 13. export PNG and 15. compare
  const pngAfter = parsePng(await exportBytes(page, 'png'));
  const st = diffStats(pngBefore, pngAfter);
  expect(st.max).toBeLessThanOrEqual(2);
  // 14. export SVG
  const svg = (await exportBytes(page, 'svg')).toString('utf8');
  expect(svg).toMatch(/<path d="M[^"]+C/); // curves
  expect(svg).toContain('繁體中文標題・已修改');
  expect(svg).toContain('mix-blend-mode:multiply');
  expect(svg).toContain('<mask');
  expect(svg).toContain('<clipPath');
  expect(svg).toContain('feGaussianBlur');
  // 16. performance
  const ms = await engineEval<number>(page, `(e) => { const xs = Array.from({ length: 5 }, () => window.__formative.renderTime()); return xs.sort((a, b) => a - b)[2]; }`);
  test.info().annotations.push({ type: 'render', description: `median full render ${ms.toFixed(1)} ms` });
  console.log(`§77 document: median render ${ms.toFixed(1)} ms`);
  expect(ms).toBeLessThan(500);
});
